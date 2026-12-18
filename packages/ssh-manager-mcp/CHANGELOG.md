# Changelog

## [0.1.0] - 2026-12-18

### Added

- Added standalone MCP server (`ssh-manager-mcp`) for OpenSSH host querying and configuration management over stdio.
- Added five MCP tools (`ssh_list_hosts`, `ssh_get_host`, `ssh_upsert_host`, `ssh_delete_host`, `ssh_import_config`) with read-only/destructive hints and structured results.
- Added `--readonly`, `--data-dir`, and `--home-dir` CLI options along with `SSH_MANAGER_READONLY`, `SSH_MANAGER_DATA_DIR`, and `SSH_MANAGER_HOME_DIR` environment variables.
- Added multi-client concurrency protection when multiple MCP clients read or update the same SSH configuration.
