# Pi SSH Manager

本仓库提供两套基于同一安全配置管理能力的 SSH 主机查询与 OpenSSH 配置管理工具：

- **`pi-ssh-manager`**：面向 [Pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`）的原生扩展，注册 `ssh_manager` 工具与 `/ssh` 交互式斜杠命令。
- **`ssh-manager-mcp`**：面向 Claude Code、Codex、Cursor、Windsurf、Claude Desktop 等通用 MCP 客户端的独立 Stdio MCP Server，提供 5 个语义化工具与 `--readonly` 只读模式。

## 功能特性

- **主机列表与连接查询**：统一检索已有 OpenSSH 配置与受管主机记录，支持关键词搜索、分页及完整连接参数输出。
- **主机添加、更新与删除**：新增或增量修改主机别名、地址、端口、用户名、密钥路径、备注与其他 OpenSSH 选项；删除受管主机时保留既有密钥文件。
- **OpenSSH 配置导入**：支持从外部 OpenSSH 配置文件或目录导入主机，同时复制引用的密钥、相应公钥与 `known_hosts` 指纹记录，保留本机与来源原有记录。
- **自动备份与安全防护**：通过 `Include` 接入 `~/.ssh/config`，修改前自动备份；查询结果不读取密钥内容，导入与解析过程不执行配置内声明的外部命令，遇到符号链接写入目标或无法完整解析的条件规则时自动中止并提示。
- **跨平台支持**：支持 Windows、Linux 与 macOS。

---

## 安装与使用

### 方式一：独立 MCP Server（`ssh-manager-mcp`，用于 Pi 之外的 Agent）

环境要求：Node.js `>= 20.0.0`。

#### Claude Code
```bash
claude mcp add ssh-manager -- npx -y ssh-manager-mcp
```

#### Codex CLI
```bash
codex mcp add ssh-manager -- npx -y ssh-manager-mcp
```

#### Cursor / Claude Desktop / 通用 MCP JSON 配置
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

#### 常用启动参数

- `--readonly`：仅注册 `ssh_list_hosts` 与 `ssh_get_host`，屏蔽写入与导入操作。
- `--data-dir <路径>`：指定受管数据目录（默认 `~/.ssh/ssh-manager/`；如需与 Pi 扩展共享主机列表，可设为 `~/.ssh/pi-ssh-manager`）。

完整说明见 [packages/ssh-manager-mcp/README.md](./packages/ssh-manager-mcp/README.md)。

### 方式二：Pi 扩展（`pi-ssh-manager`）

环境要求：Node.js `>= 22.19.0`，且已安装 `@earendil-works/pi-coding-agent`（`pi` 命令可用）。

```bash
pi install npm:pi-ssh-manager
```

或通过 GitHub 仓库安装：

```bash
pi install https://github.com/onprs/Pi-SSH-Manager.git
```

安装后在 Pi 中输入 `/ssh` 打开交互式管理菜单，或直接让 Pi 调用 `ssh_manager` 工具。详细用法见 [packages/pi-ssh-manager/README.md](./packages/pi-ssh-manager/README.md)。

---

## 数据目录与安全说明

- `pi-ssh-manager` 默认数据目录为 `~/.ssh/pi-ssh-manager/`，`ssh-manager-mcp` 默认数据目录为 `~/.ssh/ssh-manager/`；两者均通过各自标记区块的 `Include` 接入 `~/.ssh/config`，修改后可直接在终端使用 `ssh <主机别名>`。
- 修改受管文件或 `~/.ssh/config` 前会在对应目录的 `backups/` 下自动保留备份。
- 若 `~/.ssh/config` 或受管目标文件为符号链接，写入操作将中止以保护现有链接配置。
- 本工具仅作静态配置解析与管理，不主动建立 SSH 连接，不读取私钥文件内容，也不执行配置文件中的 `ProxyCommand`、`RemoteCommand` 或 `Match exec` 等指令。

> 如需交由 AI 编码助手代为安装与配置，可直接让智能体读取根目录下的 [AGENTS.md](./AGENTS.md)。

## 开源协议

[MIT](./LICENSE)
