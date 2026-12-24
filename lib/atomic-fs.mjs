import { mkdirSync, renameSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const sleepArray = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  Atomics.wait(sleepArray, 0, 0, ms);
}

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY']);

export function renameWithRetry(from, to, { maxRetries = 12, retryDelayMs = 100 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRY_CODES.has(error?.code) || attempt === maxRetries) throw error;
      sleepSync(retryDelayMs * (attempt + 1 > 4 ? 2 : 1));
    }
  }
  throw lastError;
}

export function atomicWriteFile(target, data, options) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data, options);
    renameWithRetry(tmp, target);
  } finally {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore temp cleanup failures
    }
  }
}

export function atomicWriteJson(target, value, options) {
  atomicWriteFile(target, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', ...options });
}
