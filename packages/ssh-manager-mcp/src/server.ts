import { readFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  DEFAULT_SSH_HEADER_EN,
  SshManager,
  type SshHostPatch,
  type SshManagerOptions,
} from "../../core/src/index.ts";
import { exceedsOutputBudget, type TruncationBudget } from "./truncate.ts";

export interface SshMcpServerOptions extends Omit<SshManagerOptions, "locale" | "directoryName" | "markerName"> {
  readonly?: boolean;
  version?: string;
  outputBudget?: TruncationBudget;
}

const OPTION_VALUE_SCHEMA = z.union([
  z.string().max(2048),
  z.array(z.string().max(2048)).min(1).max(16),
]);

const HOST_SUMMARY_SCHEMA = z.object({
  alias: z.string(),
  managed: z.boolean(),
  hostname: z.string().optional(),
  port: z.number().int().optional(),
  user: z.string().optional(),
  description: z.string().optional(),
});

const LIST_OUTPUT_SCHEMA = z.object({
  configPath: z.string(),
  managedDirectory: z.string(),
  hostCount: z.number().int(),
  managedHostCount: z.number().int(),
  matchingHostCount: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  hasMore: z.boolean(),
  hosts: z.array(HOST_SUMMARY_SCHEMA),
  warnings: z.array(z.string()),
  warningCount: z.number().int(),
  warningsTruncated: z.boolean(),
  warningCategories: z.array(z.string()),
  outputTruncated: z.boolean().optional(),
  truncationMessage: z.string().optional(),
});

const CONFIG_SOURCE_SCHEMA = z.object({
  path: z.string(),
  line: z.number().int(),
});

const GET_OUTPUT_SCHEMA = z.object({
  sshAlias: z.string(),
  managed: z.boolean(),
  description: z.string().optional(),
  configPath: z.string(),
  hostname: z.string(),
  port: z.number().int(),
  user: z.string().optional(),
  sshArguments: z.array(z.string()),
  command: z.string(),
  commandArgumentSafe: z.boolean(),
  identityFiles: z.array(
    z.object({
      path: z.string(),
      exists: z.boolean().nullable(),
    }),
  ),
  host: z.object({
    alias: z.string(),
    options: z.record(z.string(), OPTION_VALUE_SCHEMA),
    matchedBlocks: z.array(CONFIG_SOURCE_SCHEMA),
    hiddenOptions: z.array(z.string()),
    unsupportedOptions: z.array(z.string()),
    warnings: z.array(z.string()),
    warningCategories: z.array(z.string()),
  }),
  outputTruncated: z.boolean().optional(),
  truncationMessage: z.string().optional(),
});

const UPSERT_OUTPUT_SCHEMA = z.object({
  action: z.literal("upsert"),
  sshAlias: z.string(),
  created: z.boolean(),
  hostCount: z.number().int(),
  configPath: z.string(),
  backupPath: z.string().optional(),
});

const DELETE_OUTPUT_SCHEMA = z.object({
  action: z.literal("delete"),
  sshAlias: z.string(),
  hostCount: z.number().int(),
  backupPath: z.string().optional(),
});

const IMPORT_OUTPUT_SCHEMA = z.object({
  action: z.literal("import"),
  source: z.string(),
  imported: z.array(z.string()),
  skipped: z.array(z.string()),
  hostCount: z.number().int(),
  copiedKeyCount: z.number().int(),
  copiedFileCount: z.number().int().optional(),
  knownHostCount: z.number().int().optional(),
  configPath: z.string().optional(),
  backupPath: z.string().optional(),
});

const SERVER_INSTRUCTIONS = [
  "ssh-manager-mcp queries and manages local OpenSSH host configurations without opening SSH connections, reading private key contents, or executing commands embedded in SSH config files.",
  "Always call ssh_list_hosts to search aliases and ssh_get_host before running ssh.",
  "Before executing ssh, inspect hiddenOptions, unsupportedOptions, warnings, and commandArgumentSafe returned by ssh_get_host, and pass sshArguments as an argument array instead of interpolating host aliases into a shell string.",
  "Only call ssh_upsert_host, ssh_delete_host, or ssh_import_config when the user explicitly asks to modify their SSH configuration.",
].join(" ");

export function resolvePackageVersion(): string {
  let current = import.meta.dirname;
  for (let depth = 0; depth < 5; depth += 1) {
    try {
      const candidate = path.join(current, "package.json");
      const raw = readFileSync(candidate, "utf8");
      const parsed = JSON.parse(raw) as { name?: string; version?: string };
      if (parsed.name === "ssh-manager-mcp" && typeof parsed.version === "string") {
        return parsed.version;
      }
    } catch {
      // 逐级向上定位包根路径以兼容源码与编译产物目录层级差异。
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return "0.1.0";
}

function toJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function formatToolResult<T extends Record<string, unknown>>(data: T): CallToolResult {
  const structuredContent = toJsonValue(data);
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
}

function formatToolError(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

function fitListOutput(
  data: Awaited<ReturnType<SshManager["list"]>>,
  budget?: TruncationBudget,
) {
  const payload: z.infer<typeof LIST_OUTPUT_SCHEMA> = toJsonValue(data);
  if (!exceedsOutputBudget(JSON.stringify(payload, null, 2), budget)) return payload;

  // 若单页条目过长，先裁剪描述字段再逐步缩短当前页主机数组，确保始终符合 outputSchema。
  const stripped = {
    ...payload,
    hosts: payload.hosts.map(({ description: _ignored, ...rest }) => rest),
    outputTruncated: true,
    truncationMessage: "Output exceeded size limit; host descriptions omitted. Narrow query or reduce limit.",
  };
  if (!exceedsOutputBudget(JSON.stringify(stripped, null, 2), budget)) return stripped;

  let count = stripped.hosts.length;
  while (count > 0) {
    count = Math.floor(count / 2);
    const candidate = {
      ...stripped,
      hosts: stripped.hosts.slice(0, count),
      hasMore: payload.hasMore || count < payload.hosts.length,
      truncationMessage: "Output exceeded size limit; hosts list truncated. Narrow query or reduce limit.",
    };
    if (!exceedsOutputBudget(JSON.stringify(candidate, null, 2), budget)) return candidate;
  }

  return {
    ...stripped,
    hosts: [],
    warnings: [],
    warningsTruncated: payload.warningsTruncated || payload.warnings.length > 0,
    hasMore: payload.hasMore || payload.hosts.length > 0,
    truncationMessage: "Output exceeded size limit; use a narrower query or smaller limit.",
  };
}

function fitGetOutput(
  data: Awaited<ReturnType<SshManager["get"]>>,
  budget?: TruncationBudget,
) {
  const payload: z.infer<typeof GET_OUTPUT_SCHEMA> = toJsonValue(data);
  if (!exceedsOutputBudget(JSON.stringify(payload, null, 2), budget)) return payload;

  const trimmed = {
    ...payload,
    description: payload.description ? `${payload.description.slice(0, 128)}…` : undefined,
    host: {
      ...payload.host,
      matchedBlocks: payload.host.matchedBlocks.slice(0, 8),
      warnings: payload.host.warnings.slice(0, 12).map((warning) => warning.slice(0, 256)),
    },
    outputTruncated: true,
    truncationMessage: "Output exceeded size limit; matchedBlocks or warnings truncated.",
  };
  if (!exceedsOutputBudget(JSON.stringify(trimmed, null, 2), budget)) return trimmed;

  return {
    ...trimmed,
    host: {
      ...trimmed.host,
      options: {},
      matchedBlocks: [],
    },
    truncationMessage: "Output exceeded size limit; full option map omitted.",
  };
}

export function createSshMcpServer(options: SshMcpServerOptions = {}) {
  const manager = new SshManager({
    homeDir: options.homeDir,
    dataDir: options.dataDir,
    directoryName: "ssh-manager",
    markerName: "ssh-manager",
    headerComment: options.headerComment ?? DEFAULT_SSH_HEADER_EN,
    locale: "en",
  });

  const server = new McpServer(
    {
      name: "ssh-manager-mcp",
      version: options.version ?? resolvePackageVersion(),
    },
    {
      capabilities: {
        tools: {},
      },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.registerTool(
    "ssh_list_hosts",
    {
      title: "List SSH Hosts",
      description:
        "List and search configured OpenSSH hosts (~/.ssh/config and Includes) alongside managed ssh-manager entries. Read-only; never reads private key contents or executes config commands.",
      inputSchema: {
        query: z.string().max(255).optional().describe("Search term matching host alias, and for managed hosts also hostname, user, and description."),
        offset: z.number().int().min(0).optional().describe("Pagination offset (default 0)."),
        limit: z.number().int().min(1).max(100).optional().describe("Page size between 1 and 100 (default 50)."),
      },
      outputSchema: LIST_OUTPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      try {
        const result = await manager.list(args.query, args.offset, args.limit, extra.signal);
        return formatToolResult(fitListOutput(result, options.outputBudget));
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.registerTool(
    "ssh_get_host",
    {
      title: "Get SSH Host Details",
      description:
        "Resolve connection parameters, identity file existence, safe sshArguments array, and security warnings for a concrete SSH host alias. Inspect hiddenOptions, unsupportedOptions, warnings, and commandArgumentSafe before connecting, and pass sshArguments as an argument array rather than concatenating aliases into a shell. Does not evaluate Match exec or read private key contents.",
      inputSchema: {
        host: z.string().min(1).max(255).describe("Exact SSH host alias to inspect."),
      },
      outputSchema: GET_OUTPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      try {
        const result = await manager.get(args.host.trim(), extra.signal);
        return formatToolResult(fitGetOutput(result, options.outputBudget));
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  if (!options.readonly) {
    server.registerTool(
      "ssh_upsert_host",
      {
        title: "Add or Update Managed SSH Host",
        description:
          "Create or incrementally update a managed SSH host in the ssh-manager config and integrate it into ~/.ssh/config with automatic backup. Only call when explicitly requested by the user. Omitted fields preserve existing values; pass empty string to clear user/description, empty array to clear identityFiles; passing options replaces all extra directives on that host.",
        inputSchema: {
          host: z.string().min(1).max(255).describe("Host alias (1-255 alphanumeric/._- characters, starting with alphanumeric)."),
          hostname: z.string().min(1).max(255).optional().describe("Target hostname or IP address (required when creating a new host)."),
          port: z.number().int().min(1).max(65535).optional().describe("SSH port (defaults to 22 for new hosts)."),
          user: z.string().max(255).optional().describe("SSH username; pass empty string to clear explicit user."),
          identityFiles: z
            .array(z.string().min(1).max(2048))
            .max(8)
            .optional()
            .describe("Absolute or ~/ paths to identity files (or 'none'); pass empty array to clear."),
          description: z.string().max(1000).optional().describe("Optional host note; pass empty string to clear."),
          options: z
            .record(z.string(), OPTION_VALUE_SCHEMA)
            .optional()
            .describe("Additional OpenSSH directives (array for repeated directives). Replaces existing extra options when supplied."),
        },
        outputSchema: UPSERT_OUTPUT_SCHEMA,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (args, extra) => {
        try {
          const result = await manager.upsert({ ...args, host: args.host.trim() } as SshHostPatch, extra.signal);
          return formatToolResult(result);
        } catch (error) {
          return formatToolError(error);
        }
      },
    );

    server.registerTool(
      "ssh_delete_host",
      {
        title: "Delete Managed SSH Host",
        description:
          "Delete a host record managed by ssh-manager (with automatic backup). Leaves unmanaged ~/.ssh/config hosts untouched and preserves identity key files on disk.",
        inputSchema: {
          host: z.string().min(1).max(255).describe("Managed host alias to remove."),
        },
        outputSchema: DELETE_OUTPUT_SCHEMA,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (args, extra) => {
        try {
          const result = await manager.delete(args.host.trim(), extra.signal);
          return formatToolResult(result);
        } catch (error) {
          return formatToolError(error);
        }
      },
    );

    server.registerTool(
      "ssh_import_config",
      {
        title: "Import External OpenSSH Config",
        description:
          "Import hosts, referenced identity keys, public keys, and known_hosts entries from an external OpenSSH config file or directory into the ssh-manager data directory. Prefer an absolute path or ~/ path for source because the MCP server working directory may differ from the client project directory. Aborts without partial writes if unsupported or dynamic directives are encountered.",
        inputSchema: {
          source: z.string().min(1).max(2048).describe("Path to an external OpenSSH config file or .ssh directory (prefer absolute or ~/ paths)."),
          overwrite: z.boolean().optional().describe("Whether to overwrite existing managed hosts with the same alias (default false)."),
        },
        outputSchema: IMPORT_OUTPUT_SCHEMA,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (args, extra) => {
        try {
          const result = await manager.import(args.source, args.overwrite, extra.signal);
          return formatToolResult(result);
        } catch (error) {
          return formatToolError(error);
        }
      },
    );
  }

  return { server, manager };
}
