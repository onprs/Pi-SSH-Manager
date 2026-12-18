import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseCliArgs } from "../src/args.ts";
import { createSshMcpServer, resolvePackageVersion } from "../src/server.ts";

const execFileAsync = promisify(execFile);

describe("ssh-manager-mcp CLI 参数解析", () => {
  it("解析命令行参数与环境变量并校验非法选项", () => {
    const fromEnv = parseCliArgs([], {
      SSH_MANAGER_READONLY: "1",
      SSH_MANAGER_DATA_DIR: "/tmp/custom-data",
      SSH_MANAGER_HOME_DIR: "/tmp/custom-home",
    });
    assert.equal(fromEnv.options.readonly, true);
    assert.equal(fromEnv.options.dataDir, "/tmp/custom-data");
    assert.equal(fromEnv.options.homeDir, "/tmp/custom-home");

    const fromFlags = parseCliArgs(["--readonly", "--data-dir=/tmp/a", "--home-dir", "/tmp/b"]);
    assert.equal(fromFlags.options.readonly, true);
    assert.equal(fromFlags.options.dataDir, "/tmp/a");
    assert.equal(fromFlags.options.homeDir, "/tmp/b");

    assert.equal(parseCliArgs(["--help"]).help, true);
    assert.equal(parseCliArgs(["-v"]).version, true);

    assert.throws(() => parseCliArgs(["--unknown"]), /Unknown option/);
    assert.throws(() => parseCliArgs(["--data-dir"]), /Missing value/);
    assert.throws(() => parseCliArgs(["--data-dir="]), /Missing value/);
  });
});

describe("ssh-manager-mcp 工具协议、只读模式与安全边界", () => {
  it("注册 5 个带准确注解的工具并完成完整 CRUD、导入、英文告警、错误语义与截断校验", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-mcp-server-"));
    try {
      const home = path.join(temporary, "home");
      const source = path.join(temporary, "source");
      await mkdir(path.join(home, ".ssh"), { recursive: true });
      await mkdir(source, { recursive: true });

      await writeFile(
        path.join(home, ".ssh", "config"),
        [
          "Host legacy-box",
          "  HostName legacy.example",
          "  ProxyCommand helper --secret super-secret-token",
          "",
        ].join("\n"),
        "utf8",
      );
      await writeFile(
        path.join(source, "config"),
        [
          "Host imported-box",
          "  HostName imported.example",
          "  User ops",
          "  IdentityFile ~/.ssh/import_key",
          "",
        ].join("\n"),
        "utf8",
      );
      await writeFile(path.join(source, "import_key"), "PRIVATE_KEY_SECRET\n", "utf8");
      await writeFile(path.join(source, "import_key.pub"), "PUBLIC_KEY_MATERIAL\n", "utf8");

      const { server } = createSshMcpServer({ homeDir: home });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

      try {
        const instructions = client.getInstructions();
        assert.ok(instructions?.includes("ssh_get_host"));
        assert.ok(instructions?.includes("sshArguments"));

        const listedTools = await client.listTools();
        const byName = new Map(listedTools.tools.map((tool) => [tool.name, tool]));
        assert.deepEqual([...byName.keys()].sort(), [
          "ssh_delete_host",
          "ssh_get_host",
          "ssh_import_config",
          "ssh_list_hosts",
          "ssh_upsert_host",
        ]);
        assert.equal(byName.get("ssh_list_hosts")?.annotations?.readOnlyHint, true);
        assert.equal(byName.get("ssh_get_host")?.annotations?.readOnlyHint, true);
        assert.equal(byName.get("ssh_upsert_host")?.annotations?.readOnlyHint, false);
        assert.equal(byName.get("ssh_upsert_host")?.annotations?.destructiveHint, false);
        assert.equal(byName.get("ssh_delete_host")?.annotations?.destructiveHint, true);
        assert.equal(byName.get("ssh_import_config")?.annotations?.readOnlyHint, false);

        const initialList = await client.callTool({ name: "ssh_list_hosts", arguments: {} });
        const listStructured = initialList.structuredContent as any;
        assert.equal(listStructured.hostCount, 1);
        assert.equal(listStructured.managedDirectory, path.join(home, ".ssh", "ssh-manager"));

        const imported = await client.callTool({
          name: "ssh_import_config",
          arguments: { source },
        });
        assert.equal(imported.isError, undefined);
        assert.deepEqual((imported.structuredContent as any).imported, ["imported-box"]);

        const nativeConfigText = await readFile(path.join(home, ".ssh", "config"), "utf8");
        assert.ok(nativeConfigText.includes("# >>> ssh-manager >>>"));
        assert.ok(!nativeConfigText.includes("pi-ssh-manager"));

        const managedConfigText = await readFile(path.join(home, ".ssh", "ssh-manager", "config"), "utf8");
        assert.ok(managedConfigText.includes("Managed by ssh-manager"));

        const legacy = await client.callTool({
          name: "ssh_get_host",
          arguments: { host: "legacy-box" },
        });
        const legacyStructured = legacy.structuredContent as any;
        assert.deepEqual(legacyStructured.host.hiddenOptions, ["proxycommand"]);
        assert.ok(!JSON.stringify(legacy).includes("super-secret-token"));
        assert.ok(!JSON.stringify(legacy).includes("PRIVATE_KEY_SECRET"));

        const upserted = await client.callTool({
          name: "ssh_upsert_host",
          arguments: {
            host: "app-prod",
            hostname: "app.example.com",
            port: 2222,
            user: "deploy",
            description: "Production app",
          },
        });
        assert.equal((upserted.structuredContent as any).created, true);

        const deleted = await client.callTool({
          name: "ssh_delete_host",
          arguments: { host: "app-prod" },
        });
        assert.equal((deleted.structuredContent as any).action, "delete");

        const notFound = await client.callTool({
          name: "ssh_get_host",
          arguments: { host: "missing-alias" },
        });
        assert.equal(notFound.isError, true);
        const notFoundText = (notFound.content as Array<{ text: string }>)[0].text;
        assert.ok(notFoundText.includes("[HOST_NOT_FOUND]"));
        assert.ok(notFoundText.includes("Host alias not found"));

        const invalidDelete = await client.callTool({
          name: "ssh_delete_host",
          arguments: { host: "legacy-box" },
        });
        assert.equal(invalidDelete.isError, true);
        assert.ok((invalidDelete.content as Array<{ text: string }>)[0].text.includes("[HOST_NOT_MANAGED]"));

        // 超大列表触发裁剪时，仍应通过 MCP SDK outputSchema 校验。
        for (let i = 0; i < 40; i += 1) {
          await client.callTool({
            name: "ssh_upsert_host",
            arguments: {
              host: `large-${String(i).padStart(2, "0")}`,
              hostname: `large-${i}.example`,
              description: "d".repeat(600),
            },
          });
        }
        const truncated = await client.callTool({ name: "ssh_list_hosts", arguments: { limit: 50 } });
        assert.equal(truncated.isError, undefined);
        const truncatedContent = truncated.structuredContent as any;
        assert.equal(truncatedContent.outputTruncated, true);
        assert.ok(Array.isArray(truncatedContent.hosts));
      } finally {
        await client.close();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("在 --readonly 模式下仅暴露只读工具并支持自定义 dataDir", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-mcp-readonly-"));
    try {
      const home = path.join(temporary, "home");
      const customDataDir = path.join(temporary, "custom-store");
      await mkdir(path.join(home, ".ssh"), { recursive: true });
      await writeFile(path.join(home, ".ssh", "config"), "Host ro-box\n  HostName ro.example\n", "utf8");

      const { server } = createSshMcpServer({
        homeDir: home,
        dataDir: customDataDir,
        readonly: true,
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "ro-client", version: "1.0.0" });
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

      try {
        const tools = await client.listTools();
        assert.deepEqual(
          tools.tools.map((tool) => tool.name).sort(),
          ["ssh_get_host", "ssh_list_hosts"],
        );
        const listed = await client.callTool({ name: "ssh_list_hosts", arguments: {} });
        assert.equal((listed.structuredContent as any).managedDirectory, customDataDir);
      } finally {
        await client.close();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("在 ssh_get_host 超出输出预算时裁剪详情并保持通过 outputSchema 校验", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-mcp-get-trunc-"));
    try {
      const home = path.join(temporary, "home");
      await mkdir(path.join(home, ".ssh"), { recursive: true });
      const { server, manager } = createSshMcpServer({
        homeDir: home,
        outputBudget: { maxBytes: 900, maxLines: 100 },
      });
      await manager.upsert({
        host: "huge-host",
        hostname: "huge.example",
        description: "desc-".repeat(200),
      });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "trunc-client", version: "1.0.0" });
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

      try {
        const res = await client.callTool({ name: "ssh_get_host", arguments: { host: "huge-host" } });
        assert.equal(res.isError, undefined);
        const structured = res.structuredContent as any;
        assert.equal(structured.outputTruncated, true);
        assert.equal(structured.sshAlias, "huge-host");
      } finally {
        await client.close();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("通过真实 Stdio 子进程端到端握手并执行工具调用", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-mcp-stdio-"));
    try {
      const home = path.join(temporary, "home");
      const dataDir = path.join(temporary, "data");
      await mkdir(path.join(home, ".ssh"), { recursive: true });
      await writeFile(path.join(home, ".ssh", "config"), "Host stdio-box\n  HostName stdio.example\n", "utf8");

      const compiledCli = path.resolve(import.meta.dirname, "../dist/ssh-manager-mcp/src/cli.js");
      const sourceCli = path.resolve(import.meta.dirname, "../src/cli.ts");
      const useCompiled = existsSync(compiledCli);
      const cliArgs = useCompiled ? [compiledCli] : ["--experimental-strip-types", sourceCli];

      const versionRun = await execFileAsync(process.execPath, [...cliArgs, "--version"]);
      assert.equal(versionRun.stdout.trim(), resolvePackageVersion());
      assert.equal(versionRun.stderr, "");

      const helpRun = await execFileAsync(process.execPath, [...cliArgs, "--help"]);
      assert.ok(helpRun.stdout.includes("--readonly"));
      assert.equal(helpRun.stderr, "");

      await assert.rejects(() => execFileAsync(process.execPath, [...cliArgs, "--bad-flag"]), (error: any) => {
        assert.equal(error.code, 1);
        assert.ok(String(error.stderr).includes("Unknown option: --bad-flag"));
        assert.equal(error.stdout, "");
        return true;
      });

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [...cliArgs, "--home-dir", home, "--data-dir", dataDir],
        stderr: "pipe",
      });

      const client = new Client({ name: "stdio-test-client", version: "1.0.0" });
      await client.connect(transport);
      try {
        assert.equal(client.getServerVersion()?.version, resolvePackageVersion());
        const host = await client.callTool({ name: "ssh_get_host", arguments: { host: "stdio-box" } });
        assert.equal((host.structuredContent as any).hostname, "stdio.example");
      } finally {
        await client.close();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
