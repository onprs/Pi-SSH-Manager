#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatCliUsage, parseCliArgs, type ParsedCliArgs } from "./args.ts";
import { createSshMcpServer, resolvePackageVersion } from "./server.ts";

async function main(): Promise<void> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${formatCliUsage()}\n`);
    process.exitCode = 1;
    return;
  }

  if (parsed.help) {
    process.stdout.write(`${formatCliUsage()}\n`);
    return;
  }
  if (parsed.version) {
    process.stdout.write(`${resolvePackageVersion()}\n`);
    return;
  }

  const { server } = createSshMcpServer(parsed.options);
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    try {
      await server.close();
    } catch (error) {
      process.stderr.write(`Failed to close MCP server: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  await server.connect(transport);
}

main().catch((error) => {
  process.stderr.write(`Fatal MCP server error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
