# ssh-manager-mcp

Standalone Model Context Protocol (MCP) server for querying and managing local OpenSSH host configurations safely across AI coding agents (Claude Code, Codex, Cursor, Windsurf, Claude Desktop, and other MCP clients).

## Features

- **Host Discovery & Connection Lookup**: Search existing `~/.ssh/config` (including recursive `Include` files) and managed hosts, resolving `hostname`, `port`, `user`, identity file availability, `sshArguments`, and parser warnings.
- **Managed Host CRUD**: Add, incrementally update, or remove managed host entries in `~/.ssh/ssh-manager/` with automatic backups before updating `~/.ssh/config`.
- **External Config Import**: Import hosts, referenced identity keys, public keys, and `known_hosts` entries from external OpenSSH configs or `.ssh` directories without modifying the source files.
- **Read-Only Mode**: Start with `--readonly` to expose only `ssh_list_hosts` and `ssh_get_host`.
- **Safety Guardrails**: Performs static parsing only—never opens SSH connections, never reads private key contents, hides sensitive directives (`ProxyCommand`, `RemoteCommand`, `LocalForward`, etc.), aborts on symlink write targets, and uses cross-process file locking.
- **Cross-Platform**: Supports Linux, macOS, and Windows.

## Requirements

- Node.js `>= 20.0.0`
- OpenSSH client (`ssh`) installed if executing returned connection commands

## Installation & Client Configuration

### Claude Code

```bash
claude mcp add ssh-manager -- npx -y ssh-manager-mcp
```

Read-only mode:

```bash
claude mcp add ssh-manager -- npx -y ssh-manager-mcp --readonly
```

### Codex CLI

```bash
codex mcp add ssh-manager -- npx -y ssh-manager-mcp
```

Or add to `~/.codex/config.toml`:

```toml
[mcp_servers.ssh-manager]
command = "npx"
args = ["-y", "ssh-manager-mcp"]
```

### Cursor / Windsurf / Claude Desktop

```json
{
  "mcpServers": {
    "ssh-manager": {
      "command": "npx",
      "args": ["-y", "ssh-manager-mcp"]
    }
  }
}
```

On Windows, if a desktop client cannot resolve `npx` directly, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "ssh-manager-mcp"]`, or install globally via `npm install -g ssh-manager-mcp` and set `"command": "ssh-manager-mcp"`.

## CLI Options & Environment Variables

| Flag | Environment Variable | Description |
| --- | --- | --- |
| `--readonly` | `SSH_MANAGER_READONLY=1` | Expose only `ssh_list_hosts` and `ssh_get_host` |
| `--data-dir <path>` | `SSH_MANAGER_DATA_DIR=<path>` | Override managed storage directory (default: `~/.ssh/ssh-manager`) |
| `--home-dir <path>` | `SSH_MANAGER_HOME_DIR=<path>` | Override user home directory |
| `-v, --version` | — | Print version and exit |
| `-h, --help` | — | Print help and exit |

## Available Tools

| Tool | Annotations | Description |
| --- | --- | --- |
| `ssh_list_hosts` | `readOnlyHint: true` | List or search hosts (`query`, `offset`, `limit`) |
| `ssh_get_host` | `readOnlyHint: true` | Resolve host details, `sshArguments`, key checks, and warnings (`host`) |
| `ssh_upsert_host` | `readOnlyHint: false`, `idempotentHint: true` | Add or incrementally update a managed host (`host`, `hostname`, `port`, `user`, `identityFiles`, `description`, `options`) |
| `ssh_delete_host` | `readOnlyHint: false`, `destructiveHint: true` | Delete a managed host record while keeping identity files on disk (`host`) |
| `ssh_import_config` | `readOnlyHint: false` | Import hosts, keys, and `known_hosts` from an external config or directory (`source`, `overwrite`) |

### Configuration Notes

- Creating a new host requires `host` and `hostname`; `port` defaults to `22`.
- Updating an existing managed host preserves omitted fields. Pass `""` to clear `user` or `description`, `[]` to clear `identityFiles`, and `options` to replace extra OpenSSH options on that host.
- Pass an absolute path or `~/` path for `source` in `ssh_import_config`, as desktop MCP hosts may start servers with an arbitrary working directory.

## Data Directory & Security

- Managed hosts, generated OpenSSH config, imported keys, `known_hosts`, and automatic backups are stored under `~/.ssh/ssh-manager/` and included into `~/.ssh/config` inside a `# >>> ssh-manager >>>` block.
- Writes abort if `~/.ssh/config` or managed target files are symlinks.
- Static parsing ignores `Match exec` conditions and hides command-bearing directives from tool output.

## License

[MIT](./LICENSE)
