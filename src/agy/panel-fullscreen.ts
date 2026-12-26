import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

let session: ChildProcessWithoutNullStreams | undefined;

// Only a fixed, bundled helper runs. No paths or arguments come from the UI.
export async function toggleFullscreen(serverDir: string): Promise<boolean> {
  if (process.platform !== 'win32') throw new Error('仅支持 Windows 桌面端');
  if (session) {
    session.stdin.end();
    return false;
  }
  const relative = 'sidecars/tavern-fullscreen.ps1';
  const script = ['../..', '../../plugin'].map(base => path.resolve(serverDir, base, relative))
    .find(file => fs.existsSync(file));
  if (!script) throw new Error('缺少全屏组件，请重新安装插件');
  const exe = path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { windowsHide: true });
  session = child;
  child.stdin.on('error', () => {}); // Esc can close the pipe during a toggle.
  child.stderr.resume();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.stdin.end();
      reject(new Error('全屏请求超时'));
    }, 15000);
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      clearTimeout(timeout);
      if (line === 'READY') resolve(true);
      else if (line.startsWith('ERROR ')) reject(new Error(line.slice(6)));
    });
    child.once('error', reject);
    child.once('close', () => {
      clearTimeout(timeout);
      if (session === child) session = undefined;
      reject(new Error('无法进入全屏，请检查 Windows PowerShell 和面板布局'));
    });
  });
}
