# 智能体安装与配置指南

本文件用于指导 AI 编码助手（Claude Code、Codex、Cursor、Windsurf、Pi 等）在用户设备上安装、配置并验证本仓库提供的 SSH 配置管理工具。

## 1. 识别宿主并选择安装包

仓库包含两个独立的对外发布包，按目标宿主二选一安装：

| 目标宿主 | 应安装包 | 说明 |
| --- | --- | --- |
| **Claude Code / Codex / Cursor / Windsurf / Claude Desktop / OpenCode 等通用 MCP 客户端** | `ssh-manager-mcp` | 独立 Stdio MCP Server，不依赖 Pi，提供 5 个语义化工具及 `--readonly` 只读模式 |
| **Pi（`@earendil-works/pi-coding-agent`）** | `pi-ssh-manager` | 原生 Pi 扩展，提供 `ssh_manager` 工具与 `/ssh` 交互式斜杠命令 |

- 若用户的宿主是 Pi，安装 `pi-ssh-manager` 即可，同时挂载 `ssh-manager-mcp` 会导致工具功能重复。
- 若用户同时使用 Pi 与其他外部 Agent，两者默认分别管理 `~/.ssh/pi-ssh-manager/` 与 `~/.ssh/ssh-manager/`，各自在 `~/.ssh/config` 中维护独立区块，互不覆盖；若需要两边读写同一份受管主机记录，可在启动 `ssh-manager-mcp` 时附加 `--data-dir ~/.ssh/pi-ssh-manager`（或设置环境变量 `SSH_MANAGER_DATA_DIR`）。

---

## 2. 环境要求核对

在执行安装前，先检查用户当前运行环境：

- **`ssh-manager-mcp`（npm 已发布包）**：Node.js `>= 20.0.0`
- **源码构建与运行测试 / `pi-ssh-manager`**：Node.js `>= 22.19.0`
- **连接远程主机（可选）**：本机已安装 OpenSSH 客户端（`ssh`）

执行 `node -v` 验证版本；使用 Pi 扩展时还需确认 `pi --version` 可用。

---

## 3. 安装 `ssh-manager-mcp`（Pi 之外的 Agent）

安装前先询问或确认用户偏好：
1. 是否以只读模式运行（仅允许查询 `ssh_list_hosts` / `ssh_get_host`，屏蔽写入与导入工具；若用户只查主机信息，优先启用 `--readonly`）。
2. 目标设备是**直接从 npm 安装**（公开用户环境默认推荐），还是**从当前已克隆的仓库源码构建安装**（本地开发或尚未发版时使用）。

### 路径 A：直接从 npm 安装（推荐，无需保留源码目录）

#### 1) Claude Code
```bash
# 读写完整模式
claude mcp add ssh-manager -- npx -y ssh-manager-mcp

# 只读安全模式（仅查询）
claude mcp add ssh-manager -- npx -y ssh-manager-mcp --readonly
```

#### 2) Codex CLI
```bash
codex mcp add ssh-manager -- npx -y ssh-manager-mcp
```
或直接编辑 `~/.codex/config.toml`：
```toml
[mcp_servers.ssh-manager]
command = "npx"
args = ["-y", "ssh-manager-mcp"]
```
如需只读模式，将 `args` 设为 `["-y", "ssh-manager-mcp", "--readonly"]`。

#### 3) Cursor / Windsurf / Claude Desktop / 通用 MCP JSON 配置
写入对应客户端的 `mcpServers` 配置（例如 `~/.cursor/mcp.json` 或 Claude Desktop 的 `claude_desktop_config.json`）：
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
> **Windows 兼容性提示**：部分桌面端客户端无法直接查找 `npx.cmd`。如遇启动失败，改用以下任意一种写法：
> - `"command": "cmd", "args": ["/c", "npx", "-y", "ssh-manager-mcp"]`
> - 或先执行 `npm install -g ssh-manager-mcp`，再配置 `"command": "ssh-manager-mcp", "args": []`

### 路径 B：从当前克隆仓库本地构建安装

仅当用户已克隆本仓库且希望直接运行本地构建产物时使用（要求 Node.js `>= 22.19.0`）：

1. 在仓库根目录安装依赖并构建：
   ```bash
   npm ci
   npm run build
   ```
2. 确认产物可正常运行（应输出版本号且无报错）：
   ```bash
   node ./packages/ssh-manager-mcp/dist/ssh-manager-mcp/src/cli.js --version
   ```
3. 获取编译入口的**绝对路径**（例如 `<repo-abs-path>/packages/ssh-manager-mcp/dist/ssh-manager-mcp/src/cli.js`），写入目标客户端配置：
   ```json
   {
     "mcpServers": {
       "ssh-manager": {
         "command": "node",
         "args": [
           "<repo-abs-path>/packages/ssh-manager-mcp/dist/ssh-manager-mcp/src/cli.js"
         ]
       }
     }
   }
   ```
   如需只读模式或自定义数据目录，在 `args` 末尾追加 `"--readonly"` 或 `"--data-dir"`, `"<目标路径>"`。

### 可选 CLI 参数与环境变量

- `--readonly` / `SSH_MANAGER_READONLY=1`：仅注册 `ssh_list_hosts` 与 `ssh_get_host`
- `--data-dir <path>` / `SSH_MANAGER_DATA_DIR=<path>`：指定受管数据目录（默认 `~/.ssh/ssh-manager`）
- `--home-dir <path>` / `SSH_MANAGER_HOME_DIR=<path>`：覆盖主目录路径（默认读取系统 `HOME`/`USERPROFILE`）

---

## 4. 安装 `pi-ssh-manager`（Pi 用户）

### 公开安装（推荐）
```bash
pi install npm:pi-ssh-manager
```
或直接从 GitHub 仓库安装：
```bash
pi install https://github.com/onprs/Pi-SSH-Manager.git
```

### 从本地已克隆仓库安装或试用
```bash
# 在当前克隆仓库根目录执行
pi install .
# 或单次会话临时加载
pi -e .
```

---

## 5. 安装注意事项与安装后验证

### 关键约束
- **保持 Stdio 通道纯净**：配置 MCP 的 `command`/`args` 时，不得在命令前拼接会向 `stdout` 输出内容的 shell 命令（如环境初始化提示语、`echo` 等），否则会破坏 JSON-RPC 通信。
- **使用绝对路径**：桌面客户端启动 MCP 子进程时工作目录通常不是项目目录，本地构建路径及 `--data-dir` 务必使用绝对路径。
- **不得擅自改动用户配置**：安装过程中不得修改用户的 `~/.ssh/config`、不得导入或新建测试主机记录。

### 验证方法
1. **MCP 客户端验证**：重启或重载客户端后，检查 `ssh-manager` 工具列表是否就绪（完整模式 5 个工具，只读模式 2 个工具），调用一次 `ssh_list_hosts` 确认能返回本机主机摘要且无连接超时。
2. **CLI 冒烟验证**（任选，本地构建时执行）：
   ```bash
   node ./packages/ssh-manager-mcp/dist/ssh-manager-mcp/src/cli.js --help
   ```
3. **Pi 客户端验证**：启动 `pi`（或执行 `/reload`），运行 `/ssh list` 检查命令可用。
