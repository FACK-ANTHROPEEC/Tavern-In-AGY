import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { findLocalChromeBinary } from './local-chrome.js';

const chrome = findLocalChromeBinary();

it.skipIf(!chrome)('routes helper sends through the mounted host and surfaces Companion failures', async () => {
  const bundle = await build({
    configFile: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    logLevel: 'error',
    build: {
      write: false,
      lib: { entry: path.resolve('tests/helper-runtime.fixture.tsx'), name: 'Fixture', formats: ['iife'] },
    },
  });
  const result = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!('output' in result)) throw new Error('Missing fixture bundle');
  const js = result.output[0].code;
  const html = [
    '<!doctype html><meta charset="utf-8"><div id="root"></div>',
    '<script>window.onerror=m=>fetch("/result",{method:"POST",body:String(m)})</script>',
    '<script src="/app.js"></script>',
  ].join('');
  const server = http.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const browser = spawn(chrome!, [
    '--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'http://127.0.0.1:' + address.port,
  ], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout>;
  try {
    const outcome = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Helper fixture timed out')), 30_000);
      browser.on('error', reject);
      browser.on('exit', code => reject(new Error('Chrome exited: ' + code)));
      server.on('request', async (req, res) => {
        if (req.url === '/result' && req.method === 'POST') {
          let body = '';
          for await (const chunk of req) body += chunk;
          res.end();
          resolve(body);
        } else if (req.url === '/app.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(js);
        } else if (req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        } else {
          res.writeHead(404).end();
        }
      });
    });
    expect(outcome).toBe('ok');
  } finally {
    clearTimeout(timer!);
    browser.kill();
    server.close();
    server.closeAllConnections();
  }
}, 60_000);
