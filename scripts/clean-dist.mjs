import { rmSync } from "node:fs";
import path from "node:path";

// 清理当前包目录下的 dist 构建产物，确保每次构建结果干净。
rmSync(path.resolve(process.cwd(), "dist"), { recursive: true, force: true });
