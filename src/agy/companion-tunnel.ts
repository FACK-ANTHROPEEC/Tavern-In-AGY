import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CompanionTunnelState } from '../core/types.js';

const TRY_CLOUDFLARE_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const TUNNEL_START_TIMEOUT_MS = 35_000;
const MIN_BINARY_BYTES = 1_000_000;

export interface TunnelSnapshot {
  state: CompanionTunnelState;
  url: string | null;
  binaryReady: boolean;
  error?: string;
}

interface DownloadAssetSpec {
  url: string;
  isTarGz: boolean;
  binaryName: string;
}

export function resolveCloudflaredDownloadSpec(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): DownloadAssetSpec | null {
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
  if (platform === 'win32') {
    const file = arch === 'arm64' ? 'cloudflared-windows-arm64.exe' : 'cloudflared-windows-amd64.exe';
    return { url: `${base}/${file}`, isTarGz: false, binaryName: 'cloudflared.exe' };
  }
  if (platform === 'linux') {
    const file = arch === 'arm64' ? 'cloudflared-linux-arm64' : 'cloudflared-linux-amd64';
    return { url: `${base}/${file}`, isTarGz: false, binaryName: 'cloudflared' };
  }
  if (platform === 'darwin') {
    const file = arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
    return { url: `${base}/${file}`, isTarGz: true, binaryName: 'cloudflared' };
  }
  return null;
}

export function extractTryCloudflareUrl(text: string): string | null {
  const match = text.match(TRY_CLOUDFLARE_URL_RE);
  return match ? match[0].toLowerCase() : null;
}

export function findCloudflaredBinary(dataDir: string): string | null {
  const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const localPath = path.join(dataDir, 'bin', binName);
  try {
    if (fs.existsSync(localPath) && fs.statSync(localPath).size >= MIN_BINARY_BYTES) {
      return localPath;
    }
  } catch {
    // ignore
  }

  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const raw = execFileSync(cmd, ['cloudflared'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const first = raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {
    // not in PATH
  }
  return null;
}

async function downloadFileTo(url: string, destPath: string): Promise<void> {
  // Prefer native curl(.exe) because it handles redirects, retries, and Windows proxy/TUN reliably.
  const curlCmd = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const curlOk = await new Promise<boolean>((resolve) => {
    execFile(
      curlCmd,
      ['-fsSL', '--retry', '2', '--connect-timeout', '20', '-o', destPath, url],
      { timeout: 180_000, windowsHide: true },
      (err) => resolve(!err),
    );
  });
  if (curlOk && fs.existsSync(destPath) && fs.statSync(destPath).size >= MIN_BINARY_BYTES) {
    return;
  }

  // Fallback to Node fetch
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`下载 cloudflared 失败 (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < MIN_BINARY_BYTES) {
    throw new Error('下载的 cloudflared 文件不完整');
  }
  fs.writeFileSync(destPath, buf);
}

export async function ensureCloudflaredBinary(dataDir: string): Promise<string> {
  const existing = findCloudflaredBinary(dataDir);
  if (existing) return existing;

  const spec = resolveCloudflaredDownloadSpec();
  if (!spec) {
    throw new Error(`当前系统 (${process.platform}/${process.arch}) 暂不支持自动下载 cloudflared，请手动安装。`);
  }

  const binDir = path.join(dataDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const targetPath = path.join(binDir, spec.binaryName);
  const tmpPath = `${targetPath}.dl.${process.pid}.${Date.now()}${spec.isTarGz ? '.tgz' : ''}`;

  try {
    await downloadFileTo(spec.url, tmpPath);
    if (spec.isTarGz) {
      await new Promise<void>((resolve, reject) => {
        execFile('tar', ['-xzf', tmpPath, '-C', binDir], { timeout: 30_000 }, (err) =>
          err ? reject(err) : resolve(),
        );
      });
      fs.rmSync(tmpPath, { force: true });
    } else {
      fs.renameSync(tmpPath, targetPath);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(targetPath, 0o755);
    }
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size < MIN_BINARY_BYTES) {
      throw new Error('cloudflared 校验失败，请检查网络或代理后重试');
    }
    return targetPath;
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

export class CloudflareQuickTunnelManager {
  private readonly dataDir: string;
  private readonly onChange?: () => void;
  private child: ChildProcess | null = null;
  private activePort: number | null = null;
  private state: CompanionTunnelState = 'off';
  private tunnelUrl: string | null = null;
  private lastError: string | undefined;
  private startSeq = 0;
  private cachedBinaryPath: string | null = null;

  constructor(dataDir: string, onChange?: () => void) {
    this.dataDir = dataDir;
    this.onChange = onChange;
  }

  public getSnapshot(checkBinary = false): TunnelSnapshot {
    if (checkBinary && !this.cachedBinaryPath) {
      this.cachedBinaryPath = findCloudflaredBinary(this.dataDir);
    }
    return {
      state: this.state,
      url: this.tunnelUrl,
      binaryReady: Boolean(this.cachedBinaryPath),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  public async start(localPort: number, waitQuickMs = 3500): Promise<TunnelSnapshot> {
    if (
      this.activePort === localPort &&
      (this.state === 'running' || this.state === 'starting' || this.state === 'downloading')
    ) {
      return this.getSnapshot(true);
    }

    await this.stop();
    const seq = ++this.startSeq;
    this.activePort = localPort;
    this.tunnelUrl = null;
    this.lastError = undefined;

    let readyResolve: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });

    const run = async () => {
      try {
        let bin = findCloudflaredBinary(this.dataDir);
        if (!bin) {
          this.state = 'downloading';
          this.onChange?.();
          bin = await ensureCloudflaredBinary(this.dataDir);
          if (seq !== this.startSeq) return;
        }
        this.cachedBinaryPath = bin;
        this.state = 'starting';
        this.onChange?.();

        const targetUrl = `http://127.0.0.1:${localPort}`;
        const child = spawn(
          bin,
          ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', targetUrl],
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        if (seq !== this.startSeq) {
          this.killChild(child);
          return;
        }
        this.child = child;

        const recentLogs: string[] = [];
        const timeout = setTimeout(() => {
          if (seq === this.startSeq && this.state === 'starting') {
            this.lastError =
              '建立 Cloudflare HTTPS 隧道超时，请检查网络连接（或确认代理可访问 trycloudflare.com）。';
            this.state = 'error';
            this.killChild(child);
            this.child = null;
            this.onChange?.();
            readyResolve?.();
          }
        }, TUNNEL_START_TIMEOUT_MS);
        timeout.unref();

        const handleChunk = (buf: Buffer) => {
          if (seq !== this.startSeq) return;
          const text = buf.toString('utf8');
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) {
              recentLogs.push(trimmed);
              if (recentLogs.length > 8) recentLogs.shift();
            }
          }
          if (!this.tunnelUrl) {
            const found = extractTryCloudflareUrl(text);
            if (found) {
              clearTimeout(timeout);
              this.tunnelUrl = found;
              this.state = 'running';
              this.lastError = undefined;
              this.onChange?.();
              readyResolve?.();
            }
          }
        };

        child.stdout?.on('data', handleChunk);
        child.stderr?.on('data', handleChunk);

        child.on('error', (err) => {
          clearTimeout(timeout);
          if (seq !== this.startSeq) return;
          this.child = null;
          this.tunnelUrl = null;
          this.state = 'error';
          this.lastError = `启动 cloudflared 失败: ${err.message}`;
          this.onChange?.();
          readyResolve?.();
        });

        child.on('exit', (code, signal) => {
          clearTimeout(timeout);
          if (seq !== this.startSeq) return;
          this.child = null;
          if (this.state === 'off') return;
          this.tunnelUrl = null;
          this.state = 'error';
          const tail = recentLogs[recentLogs.length - 1] ?? '';
          this.lastError =
            tail
              ? `Cloudflare 隧道已退出 (${code ?? signal ?? 'unknown'}): ${tail.slice(0, 160)}`
              : `Cloudflare 隧道已意外退出 (${code ?? signal ?? 'unknown'})`;
          this.onChange?.();
          readyResolve?.();
        });
      } catch (err) {
        if (seq !== this.startSeq) return;
        this.tunnelUrl = null;
        this.state = 'error';
        this.lastError = err instanceof Error ? err.message : String(err);
        this.onChange?.();
        readyResolve?.();
      }
    };

    void run();

    if (waitQuickMs > 0) {
      await Promise.race([
        readyPromise,
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, waitQuickMs);
          t.unref();
        }),
      ]);
    }
    return this.getSnapshot(true);
  }

  private killChild(proc: ChildProcess): void {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFile('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true }, () => undefined);
      } catch {
        // ignore
      }
    }
  }

  public async stop(): Promise<void> {
    this.startSeq++;
    const proc = this.child;
    this.child = null;
    this.activePort = null;
    this.tunnelUrl = null;
    this.state = 'off';
    this.lastError = undefined;
    if (proc) {
      this.killChild(proc);
    }
  }
}
