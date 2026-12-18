import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { SshManager } from "../src/index.ts";
import { withFileMutationLock } from "../src/lock.ts";

async function runWorker(script: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker exited with code ${code}: ${stderr}`));
    });
  });
}

describe("核心并发文件锁与双语适配", () => {
  it("多子进程并发 upsert 同一配置目录时不丢失主机且正常清理锁文件", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-manager-lock-"));
    try {
      const home = path.join(temporary, "home");
      const managerEntry = new URL("../src/manager.ts", import.meta.url).href;
      const workerCode = `
        import { SshManager } from ${JSON.stringify(managerEntry)};
        const [homeDir, prefix] = process.argv.slice(1);
        const manager = new SshManager({ homeDir, directoryName: "ssh-manager", markerName: "ssh-manager", locale: "en" });
        for (let i = 0; i < 4; i += 1) {
          await manager.upsert({ host: \`\${prefix}-\${i}\`, hostname: \`\${prefix}-\${i}.example\` });
        }
      `;
      await Promise.all([
        runWorker(workerCode, [home, "proc-a"]),
        runWorker(workerCode, [home, "proc-b"]),
        runWorker(workerCode, [home, "proc-c"]),
      ]);

      const manager = new SshManager({
        homeDir: home,
        directoryName: "ssh-manager",
        markerName: "ssh-manager",
        locale: "en",
      });
      const result = await manager.list("", 0, 50);
      assert.equal(result.managedHostCount, 12);
      await assert.rejects(() => access(manager.paths.lockFile), { code: "ENOENT" });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("在空目录只读时不创建副作用文件，且能回收已退出进程的僵死锁并防止符号链接锁", async (t: TestContext) => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-manager-stale-"));
    try {
      const emptyHome = path.join(temporary, "empty-home");
      await mkdir(emptyHome, { recursive: true });
      const emptyManager = new SshManager({ homeDir: emptyHome, directoryName: "ssh-manager", locale: "en" });
      const list = await emptyManager.list();
      assert.equal(list.hostCount, 0);
      await assert.rejects(() => access(emptyManager.paths.sshDirectory), { code: "ENOENT" });

      const staleHome = path.join(temporary, "stale-home");
      const sshDir = path.join(staleHome, ".ssh");
      await mkdir(sshDir, { recursive: true });
      const lockPath = path.join(sshDir, ".ssh-manager.lock");
      await writeFile(
        lockPath,
        JSON.stringify({ pid: 99999999, nonce: "dead-nonce", createdAt: Date.now() - 60_000 }),
        "utf8",
      );
      const staleManager = new SshManager({ homeDir: staleHome, directoryName: "ssh-manager", locale: "en" });
      const saved = await staleManager.upsert({ host: "recovered", hostname: "recovered.example" });
      assert.equal(saved.created, true);

      // 刚创建但尚未写入内容的空锁若已超时宽限时间，应能被安全清理恢复。
      await writeFile(lockPath, "", "utf8");
      const oldTime = new Date(Date.now() - 10_000);
      await utimes(lockPath, oldTime, oldTime);
      let entered = false;
      await withFileMutationLock(
        staleManager.paths.nativeConfig,
        async () => {
          entered = true;
        },
        { lockPath, locale: "en" },
      );
      assert.equal(entered, true);

      // 若锁文件本身指向符号链接，应拒绝破坏符号链接目标并超时报错。
      const linkTarget = path.join(temporary, "target.txt");
      await writeFile(linkTarget, "keep", "utf8");
      try {
        await symlink(linkTarget, lockPath);
      } catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException)?.code === "EPERM") {
          t.skip("当前 Windows 环境未启用符号链接创建权限");
          return;
        }
        throw error;
      }
      await assert.rejects(
        () =>
          withFileMutationLock(staleManager.paths.nativeConfig, async () => undefined, {
            lockPath,
            timeoutMs: 80,
            locale: "en",
          }),
        /LOCK_TIMEOUT/,
      );
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("支持同一 ~/.ssh/config 下 pi-ssh-manager 与 ssh-manager 独立标记块共存", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "ssh-manager-coexist-"));
    try {
      const home = path.join(temporary, "home");
      const piManager = new SshManager({ homeDir: home, directoryName: "pi-ssh-manager", markerName: "pi-ssh-manager" });
      const mcpManager = new SshManager({
        homeDir: home,
        directoryName: "ssh-manager",
        markerName: "ssh-manager",
        locale: "en",
      });

      await piManager.upsert({ host: "pi-box", hostname: "pi.example" });
      await mcpManager.upsert({ host: "mcp-box", hostname: "mcp.example" });

      const mcpList = await mcpManager.list();
      assert.equal(mcpList.hostCount, 2);
      assert.equal(mcpList.managedHostCount, 1);
      assert.equal((await mcpManager.get("pi-box")).managed, false);
      assert.equal((await mcpManager.get("mcp-box")).managed, true);
      await assert.rejects(() => mcpManager.delete("pi-box"), /HOST_NOT_MANAGED/);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
