import path from "node:path";
import { SshManagerError, localize, type SshManagerLocale } from "./errors.ts";

export interface SshHostRecord {
  alias: string;
  hostname: string;
  port: number;
  user?: string;
  identityFiles: string[];
  description?: string;
  options: Record<string, string | string[]>;
}

export interface SshHostPatch {
  host: string;
  hostname?: string;
  port?: number;
  user?: string;
  identityFiles?: string[];
  description?: string;
  options?: Record<string, string | string[]>;
}

export interface SshStore {
  version: 1;
  hosts: SshHostRecord[];
}

export interface SshPaths {
  home: string;
  sshDirectory: string;
  nativeConfig: string;
  lockFile: string;
  directory: string;
  state: string;
  config: string;
  keys: string;
  knownHosts: string;
  backups: string;
}

export interface SshPathsOptions {
  directoryName?: string;
  dataDir?: string;
}

export interface RenderSshConfigOptions {
  headerComment?: string;
  locale?: SshManagerLocale;
}

export const DEFAULT_SSH_HEADER_ZH = "# 由 pi-ssh-manager 管理；请通过 Pi 的 ssh_manager 工具或 /ssh 修改。";
export const DEFAULT_SSH_HEADER_EN = "# Managed by ssh-manager; edit via ssh-manager-mcp or your managed configuration.";

export function getSshPaths(home: string, options: SshPathsOptions = {}): SshPaths {
  home = path.resolve(home);
  const sshDirectory = path.join(home, ".ssh");
  const directoryName = options.directoryName ?? "pi-ssh-manager";
  const directory = options.dataDir ? path.resolve(options.dataDir) : path.join(sshDirectory, directoryName);
  return {
    home,
    sshDirectory,
    nativeConfig: path.join(sshDirectory, "config"),
    lockFile: path.join(sshDirectory, ".ssh-manager.lock"),
    directory,
    state: path.join(directory, "hosts.json"),
    config: path.join(directory, "config"),
    keys: path.join(directory, "keys"),
    knownHosts: path.join(directory, "known_hosts"),
    backups: path.join(directory, "backups"),
  };
}

export function validateAlias(alias: string, locale: SshManagerLocale = "zh"): string {
  if (typeof alias !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(alias)) {
    throw new SshManagerError(
      "INVALID_HOST",
      localize(
        locale,
        "主机别名须为 1～255 个字母、数字、点、下划线或短横线，且以字母或数字开头。",
        "Host alias must be 1-255 characters of letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
      ),
    );
  }
  return alias;
}

function text(value: unknown, name: string, maximum = 2048, locale: SshManagerLocale = "zh"): string {
  if (typeof value !== "string" || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) {
    throw new SshManagerError(
      "INVALID_VALUE",
      localize(
        locale,
        `${name} 必须是长度不超过 ${maximum} 的单行文本。`,
        `${name} must be a single-line string of at most ${maximum} characters.`,
      ),
    );
  }
  return value;
}

export function normalizeOptions(value: unknown, locale: SshManagerLocale = "zh"): Record<string, string | string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SshManagerError(
      "INVALID_OPTIONS",
      localize(locale, "options 必须是 SSH 选项对象。", "options must be an object mapping OpenSSH directives."),
    );
  }
  const entries = Object.entries(value);
  if (entries.length > 96) {
    throw new SshManagerError(
      "INVALID_OPTIONS",
      localize(locale, "SSH 选项不能超过 96 项。", "At most 96 SSH options are allowed per host."),
    );
  }
  const reserved = new Set(["host", "match", "include", "hostname", "port", "user", "identityfile"]);
  const result: Record<string, string | string[]> = Object.create(null);
  for (const [key, raw] of entries) {
    const name = key.toLowerCase();
    if (!/^[a-z][a-z0-9]+$/.test(name) || reserved.has(name) || Object.hasOwn(result, name)) {
      throw new SshManagerError(
        "INVALID_OPTION",
        localize(
          locale,
          `选项名称无效或重复：${key}；连接字段请使用对应参数。`,
          `Invalid or duplicate option name "${key}"; use dedicated host connection fields instead.`,
        ),
      );
    }
    const values = Array.isArray(raw) ? raw : [raw];
    if (values.length === 0 || values.length > 16) {
      throw new SshManagerError(
        "INVALID_OPTION",
        localize(locale, `${key} 须包含 1～16 个值。`, `${key} must contain 1-16 values.`),
      );
    }
    const normalized = values.map((item) => {
      const value = text(item, key, 2048, locale);
      if (!value.trim() || value.trimStart().startsWith("#")) {
        throw new SshManagerError(
          "INVALID_OPTION",
          localize(locale, `${key} 的值为空。`, `Option "${key}" cannot have an empty or comment value.`),
        );
      }
      return value;
    });
    result[name] = Array.isArray(raw) ? normalized : normalized[0];
  }
  return result;
}

export function normalizeHost(
  patch: SshHostPatch,
  previous?: SshHostRecord,
  locale: SshManagerLocale = "zh",
): SshHostRecord {
  const alias = validateAlias(patch.host, locale);
  const hostname = text(patch.hostname ?? previous?.hostname, "hostname", 255, locale);
  if (!hostname || /[\s#"'\\]/.test(hostname) || hostname.startsWith("-")) {
    throw new SshManagerError(
      "INVALID_HOSTNAME",
      localize(
        locale,
        "hostname 必须是有效的单个主机名或 IP 地址。",
        "hostname must be a valid single hostname or IP address.",
      ),
    );
  }
  const port = patch.port ?? previous?.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SshManagerError(
      "INVALID_PORT",
      localize(locale, "端口须为 1～65535 的整数。", "port must be an integer between 1 and 65535."),
    );
  }
  const user = text(patch.user ?? previous?.user ?? "", "user", 255, locale);
  if (/[\s#"'\\]/.test(user) || user.startsWith("-")) {
    throw new SshManagerError("INVALID_USER", localize(locale, "SSH 用户名无效。", "Invalid SSH username."));
  }
  const identityFiles = patch.identityFiles ?? previous?.identityFiles ?? [];
  if (!Array.isArray(identityFiles) || identityFiles.length > 8) {
    throw new SshManagerError(
      "INVALID_IDENTITY",
      localize(
        locale,
        "identityFiles 须为最多 8 项的路径数组。",
        "identityFiles must be an array of at most 8 paths.",
      ),
    );
  }
  const identities = [
    ...new Set(
      identityFiles.map((item) => {
        const value = text(item, "identityFiles", 2048, locale);
        if (!value.trim()) {
          throw new SshManagerError(
            "INVALID_IDENTITY",
            localize(locale, "密钥路径不能为空。", "Identity file path cannot be empty."),
          );
        }
        return value;
      }),
    ),
  ];
  const description = text(patch.description ?? previous?.description ?? "", "description", 1000, locale);
  return {
    alias,
    hostname,
    port,
    ...(user ? { user } : {}),
    identityFiles: identities,
    ...(description ? { description } : {}),
    options: normalizeOptions(patch.options ?? previous?.options ?? {}, locale),
  };
}

export function quoteSshPath(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function renderSshConfig(hosts: SshHostRecord[], options: RenderSshConfigOptions = {}): string {
  const locale = options.locale ?? "zh";
  const header = options.headerComment ?? (locale === "en" ? DEFAULT_SSH_HEADER_EN : DEFAULT_SSH_HEADER_ZH);
  const lines = [header, ""];
  for (const host of [...hosts].sort((a, b) => a.alias.localeCompare(b.alias, "en"))) {
    if (host.description) lines.push(`# ${host.description}`);
    lines.push(`Host ${host.alias}`, `    HostName ${host.hostname}`, `    Port ${host.port}`);
    if (host.user) lines.push(`    User ${host.user}`);
    for (const identity of host.identityFiles) lines.push(`    IdentityFile ${quoteSshPath(identity)}`);
    for (const [key, value] of Object.entries(host.options).sort(([a], [b]) => a.localeCompare(b, "en"))) {
      for (const item of Array.isArray(value) ? value : [value]) lines.push(`    ${key} ${item}`);
    }
    lines.push("");
  }
  // Include 与父文件共享 Host 匹配状态，结束时恢复全局作用域。
  lines.push("Host *", "");
  return lines.join("\n");
}
