export const DEFAULT_MCP_MAX_BYTES = 18 * 1024;
export const DEFAULT_MCP_MAX_LINES = 1000;

export interface TruncationBudget {
  maxBytes?: number;
  maxLines?: number;
}

export function exceedsOutputBudget(serialized: string, budget: TruncationBudget = {}): boolean {
  const maxBytes = budget.maxBytes ?? DEFAULT_MCP_MAX_BYTES;
  const maxLines = budget.maxLines ?? DEFAULT_MCP_MAX_LINES;
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) return true;
  let lines = 1;
  for (let index = 0; index < serialized.length; index += 1) {
    if (serialized.charCodeAt(index) === 10) {
      lines += 1;
      if (lines > maxLines) return true;
    }
  }
  return false;
}
