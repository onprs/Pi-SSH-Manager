import type { SshMcpServerOptions } from "./server.ts";

export interface ParsedCliArgs {
  help: boolean;
  version: boolean;
  options: SshMcpServerOptions;
}

function isTruthyEnv(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

function readValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const arg = argv[index];
  const equals = arg.indexOf("=");
  if (equals >= 0) {
    const value = arg.slice(equals + 1);
    if (!value) throw new Error(`Missing value for ${flag}`);
    return { value, nextIndex: index };
  }
  const next = argv[index + 1];
  if (!next || next.startsWith("-")) throw new Error(`Missing value for ${flag}`);
  return { value: next, nextIndex: index + 1 };
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ParsedCliArgs {
  const options: SshMcpServerOptions = {
    readonly: isTruthyEnv(env.SSH_MANAGER_READONLY),
    dataDir: env.SSH_MANAGER_DATA_DIR || undefined,
    homeDir: env.SSH_MANAGER_HOME_DIR || undefined,
  };
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      version = true;
      continue;
    }
    if (arg === "--readonly") {
      options.readonly = true;
      continue;
    }
    if (arg === "--data-dir" || arg.startsWith("--data-dir=")) {
      const parsed = readValue(argv, i, "--data-dir");
      options.dataDir = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--home-dir" || arg.startsWith("--home-dir=")) {
      const parsed = readValue(argv, i, "--home-dir");
      options.homeDir = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { help, version, options };
}

export function formatCliUsage(): string {
  return [
    "ssh-manager-mcp - Standalone MCP server for OpenSSH host configurations",
    "",
    "Usage:",
    "  ssh-manager-mcp [options]",
    "",
    "Options:",
    "  --readonly           Expose only read-only query tools (ssh_list_hosts, ssh_get_host)",
    "  --data-dir <path>    Override managed data directory (default: ~/.ssh/ssh-manager)",
    "  --home-dir <path>    Override user home directory",
    "  -v, --version        Print version and exit",
    "  -h, --help           Print this help message and exit",
    "",
    "Environment:",
    "  SSH_MANAGER_READONLY=1        Same as --readonly",
    "  SSH_MANAGER_DATA_DIR=<path>   Same as --data-dir",
    "  SSH_MANAGER_HOME_DIR=<path>   Same as --home-dir",
  ].join("\n");
}
