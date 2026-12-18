import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { SshManagerError, localize, type SshManagerLocale } from "./errors.ts";

interface LockPayload {
  pid: number;
  nonce: string;
  createdAt: number;
}

export interface FileLockOptions {
  lockPath?: string;
  ensureDirectory?: boolean;
  timeoutMs?: number;
  staleMs?: number;
  signal?: AbortSignal;
  locale?: SshManagerLocale;
}

const inProcessQueues = new Map<string, Promise<void>>();
let registrationQueue: Promise<void> = Promise.resolve();

const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const EMPTY_LOCK_GRACE_MS = 5_000;

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function getQueueKey(targetPath: string): Promise<string> {
  const resolvedPath = path.resolve(targetPath);
  try {
    return await realpath(resolvedPath);
  } catch (error) {
    if (isMissingPathError(error)) return resolvedPath;
    throw error;
  }
}

async function withInProcessQueue<T>(targetPath: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const registration = registrationQueue.then(async () => {
    const key = await getQueueKey(targetPath);
    const currentQueue = inProcessQueues.get(key) ?? Promise.resolve();
    let releaseNext!: () => void;
    const nextQueue = new Promise<void>((resolveQueue) => {
      releaseNext = resolveQueue;
    });
    const chainedQueue = currentQueue.then(() => nextQueue);
    inProcessQueues.set(key, chainedQueue);
    return { key, currentQueue, chainedQueue, releaseNext };
  });
  registrationQueue = registration.then(() => undefined, () => undefined);
  const { key, currentQueue, chainedQueue, releaseNext } = await registration;
  await currentQueue;
  try {
    signal?.throwIfAborted();
    return await fn();
  } finally {
    releaseNext();
    if (inProcessQueues.get(key) === chainedQueue) {
      inProcessQueues.delete(key);
    }
  }
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolveSleep, rejectSleep) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveSleep();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      rejectSleep(signal?.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readLockPayload(lockPath: string): Promise<{ payload?: LockPayload; mtimeMs?: number }> {
  try {
    const info = await lstat(lockPath);
    if (info.isSymbolicLink() || !info.isFile()) return { mtimeMs: info.mtimeMs };
    const raw = await readFile(lockPath, "utf8");
    if (!raw.trim()) return { mtimeMs: info.mtimeMs };
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (typeof parsed.pid === "number" && typeof parsed.nonce === "string" && typeof parsed.createdAt === "number") {
      return { payload: parsed as LockPayload, mtimeMs: info.mtimeMs };
    }
    return { mtimeMs: info.mtimeMs };
  } catch (error) {
    if (isMissingPathError(error)) return {};
    return {};
  }
}

async function tryBreakStaleLock(lockPath: string, staleMs: number): Promise<boolean> {
  let info;
  try {
    info = await lstat(lockPath);
  } catch (error) {
    return isMissingPathError(error);
  }
  if (info.isSymbolicLink()) return false;

  const { payload, mtimeMs } = await readLockPayload(lockPath);
  const now = Date.now();
  if (!payload) {
    // 若锁文件刚刚创建尚未写入完成，留出宽限时间避免误删活跃锁。
    if (mtimeMs !== undefined && now - mtimeMs > EMPTY_LOCK_GRACE_MS) {
      await rm(lockPath, { force: true }).catch(() => undefined);
      return true;
    }
    return false;
  }

  const deadOwner = !isProcessAlive(payload.pid);
  const expired = now - payload.createdAt > staleMs;
  if (!deadOwner && !expired) return false;

  // 若持有进程已退出或锁严重过期，复核一次 nonce 后再清理。
  const recheck = await readLockPayload(lockPath);
  if (recheck.payload?.nonce !== payload.nonce) return false;
  await rm(lockPath, { force: true }).catch(() => undefined);
  return true;
}

async function prepareLockDirectory(lockPath: string, ensureDirectory: boolean, locale: SshManagerLocale): Promise<boolean> {
  const dir = path.dirname(lockPath);
  try {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      if (ensureDirectory) {
        throw new SshManagerError(
          "INVALID_DIRECTORY",
          localize(locale, `配置目录须为真实目录：${dir}`, `Configuration directory must be a real directory: ${dir}`),
        );
      }
      return false;
    }
    return true;
  } catch (error) {
    if (!isMissingPathError(error) || !ensureDirectory) {
      if (error instanceof SshManagerError) throw error;
      return false;
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const created = await lstat(dir);
    if (!created.isDirectory() || created.isSymbolicLink()) {
      throw new SshManagerError(
        "INVALID_DIRECTORY",
        localize(locale, `配置目录须为真实目录：${dir}`, `Configuration directory must be a real directory: ${dir}`),
      );
    }
    return true;
  }
}

async function acquireLockFile(lockPath: string, options: FileLockOptions): Promise<() => Promise<void>> {
  const locale = options.locale ?? "zh";
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_LOCK_MS;
  const deadline = Date.now() + timeoutMs;
  const nonce = randomUUID();
  const payload: LockPayload = { pid: process.pid, nonce, createdAt: Date.now() };
  let attempt = 0;

  while (true) {
    options.signal?.throwIfAborted();
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return async () => {
        const current = await readLockPayload(lockPath);
        if (!current.payload || current.payload.nonce === nonce) {
          await rm(lockPath, { force: true }).catch(() => undefined);
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw error;

      const broken = await tryBreakStaleLock(lockPath, staleMs);
      if (broken) continue;

      if (Date.now() >= deadline) {
        throw new SshManagerError(
          "LOCK_TIMEOUT",
          localize(
            locale,
            `等待配置文件锁超时（${timeoutMs}ms）：${lockPath}`,
            `Timed out waiting for config file lock (${timeoutMs}ms): ${lockPath}`,
          ),
        );
      }

      const delay = Math.min(80, 15 + attempt * 10) + Math.floor(Math.random() * 15);
      attempt += 1;
      await sleep(delay, options.signal);
    }
  }
}

/**
 * 串行化针对同一配置目标的进程内与跨进程操作。
 * 当锁目录尚未存在（例如对空主目录只读查询）时，仅使用进程内队列以保持零磁盘副作用。
 */
export async function withFileMutationLock<T>(
  targetPath: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  return withInProcessQueue(
    targetPath,
    async () => {
      const locale = options.locale ?? "zh";
      if (!options.lockPath || !(await prepareLockDirectory(options.lockPath, Boolean(options.ensureDirectory), locale))) {
        return fn();
      }
      const release = await acquireLockFile(options.lockPath, options);
      try {
        return await fn();
      } finally {
        await release();
      }
    },
    options.signal,
  );
}
