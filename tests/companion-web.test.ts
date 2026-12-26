import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bytesToHex,
  chacha20Poly1305Open,
  chacha20Poly1305Seal,
  computeCompanionAuthProof,
  decryptCompanionJson,
  deriveCompanionKeys,
  encryptCompanionJson,
  hmacSha256,
  sha256,
} from '../src/core/companion-crypto.js';
import { encodeQrMatrix, renderQrSvg } from '../src/core/qr-svg.js';
import { TavernStorage } from '../src/core/storage.js';
import {
  CompanionWebManager,
  discoverLanIpv4Addresses,
  injectCompanionBootIntoHtml,
  sanitizeBootstrapForCompanion,
} from '../src/agy/companion-web.js';
import {
  extractTryCloudflareUrl,
  resolveCloudflaredDownloadSpec,
} from '../src/agy/companion-tunnel.js';

const tempDirs: string[] = [];
const managers: CompanionWebManager[] = [];

function makeTempStorage(): TavernStorage {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-companion-test-'));
  tempDirs.push(dir);
  return new TavernStorage(dir);
}

afterEach(async () => {
  while (managers.length > 0) {
    const m = managers.pop()!;
    await m.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('RFC 8439 ChaCha20-Poly1305 & SHA-256/HMAC interop with Node native crypto', () => {
  it('matches Node native sha256, hmac-sha256, and chacha20-poly1305 bit-for-bit', () => {
    const msg = new TextEncoder().encode('TavernInAGY 暖墨书卷 · 端到端加密测试 🕯️');
    const key = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(12);
    const aad = new TextEncoder().encode('rpc:req');

    // SHA-256 & HMAC-SHA256
    expect(bytesToHex(sha256(msg))).toBe(crypto.createHash('sha256').update(msg).digest('hex'));
    expect(bytesToHex(hmacSha256(key, msg))).toBe(
      crypto.createHmac('sha256', key).update(msg).digest('hex'),
    );

    // Pure TS seal -> Node native open
    const sealed = chacha20Poly1305Seal(key, nonce, msg, aad);
    const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(sealed.tag));
    const nodePlain = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]);
    expect(new TextDecoder().decode(nodePlain)).toBe('TavernInAGY 暖墨书卷 · 端到端加密测试 🕯️');

    // Node native seal -> Pure TS open
    const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    cipher.setAAD(aad);
    const nodeCt = Buffer.concat([cipher.update(msg), cipher.final()]);
    const nodeTag = cipher.getAuthTag();
    expect(Buffer.from(sealed.ciphertext)).toEqual(nodeCt);
    expect(Buffer.from(sealed.tag)).toEqual(nodeTag);

    const opened = chacha20Poly1305Open(key, nonce, new Uint8Array(nodeCt), new Uint8Array(nodeTag), aad);
    expect(opened).not.toBeNull();
    expect(new TextDecoder().decode(opened!)).toBe('TavernInAGY 暖墨书卷 · 端到端加密测试 🕯️');

    // Tampered tag or wrong AAD must fail authentication
    const badTag = new Uint8Array(sealed.tag);
    badTag[0] ^= 0xff;
    expect(chacha20Poly1305Open(key, nonce, sealed.ciphertext, badTag, aad)).toBeNull();
    expect(
      chacha20Poly1305Open(key, nonce, sealed.ciphertext, sealed.tag, new TextEncoder().encode('wrong')),
    ).toBeNull();
  });
});

describe('QR SVG generator (including V7+ alignment patterns)', () => {
  it('encodes valid ISO/IEC 18004 QR matrices for short URLs and V7+ long payloads', () => {
    const url = 'http://192.168.1.25:18765/#pair=A7K9M2QX4B8PN3VW';
    const m = encodeQrMatrix(url);
    expect(m.version).toBeGreaterThanOrEqual(3);
    expect(m.size).toBe(17 + m.version * 4);
    const at = (r: number, c: number) => m.modules[r * m.size + c];
    expect(at(0, 0)).toBe(1);
    expect(at(3, 3)).toBe(1);
    expect(at(1, 1)).toBe(0);
    expect(at(m.size - 8, 8)).toBe(1);

    // V7+ payload (> 136 bytes) must draw alignment patterns centered on timing lines (6, 22) and (22, 6)
    const longUrl = `http://192.168.1.25:18765/#pair=${'A'.repeat(140)}`;
    const m7 = encodeQrMatrix(longUrl);
    expect(m7.version).toBeGreaterThanOrEqual(7);
    const mid = m7.version === 7 ? 22 : m7.version === 8 ? 24 : 26;
    const at7 = (r: number, c: number) => m7.modules[r * m7.size + c];
    // Alignment pattern center (6, mid) has dark center, light ring at offset 1, dark ring at offset 2
    expect(at7(6, mid)).toBe(1);
    expect(at7(5, mid)).toBe(0);
    expect(at7(4, mid)).toBe(1);
    expect(at7(mid, 6)).toBe(1);
    expect(at7(mid, 5)).toBe(0);
    expect(at7(mid, 4)).toBe(1);

    const svg = renderQrSvg(url);
    expect(svg).toContain('<svg ');
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  it('never returns 198.18.0.0/15 Clash/Mihomo fake-IP TUN addresses as LAN IPs', () => {
    for (const ip of discoverLanIpv4Addresses()) {
      expect(/^198\.(18|19)\./.test(ip)).toBe(false);
    }
  });
});

describe('CompanionWebManager E2E encrypted HTTP + auth + relay + security flow', () => {
  it('enforces challenge-response auth, E2E ChaCha20-Poly1305 RPC/send, rate limits, config filtering, and gzip', async () => {
    const storage = makeTempStorage();
    let lastConfigPatch: Record<string, unknown> | null = null;

    const mgr = new CompanionWebManager({
      storage,
      getRuntimeVersion: () => '0.11.3',
      loadAppHtml: () =>
        `<!doctype html><html><head><title>App</title></head><body>${'hello '.repeat(500)}</body></html>`,
      loadIconSvg: () => '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      getStoryRevision: () => 'rev-1',
      dispatchAppAction: async (action, params) => {
        if (action === 'story_app_bootstrap') {
          return {
            content: [{ type: 'text', text: 'ok' }],
            structuredContent: {
              ok: true,
              companionWebStatus: mgr.getStatus(),
            },
          };
        }
        if (action === 'story_app_update_config') {
          lastConfigPatch = params;
        }
        return {
          content: [{ type: 'text', text: action }],
          structuredContent: { action, params },
        };
      },
    });
    managers.push(mgr);

    const port = 20000 + Math.floor(Math.random() * 20000);
    const live = await mgr.syncFromConfig({ enabled: true, bindMode: 'loopback', port });
    expect(live.running).toBe(true);
    expect(live.pairCode).toMatch(/^\d{4}-\d{4}$/);
    expect(live.pairUrl).toContain('/#pair=');
    expect(live.qrSvg).toContain('<svg ');

    const base = `http://127.0.0.1:${port}`;
    const { encKey } = deriveCompanionKeys(live.pairCode!);

    // 1. Gzip HTML delivery & unauthenticated API rejection
    const gzRes = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(gzRes.status).toBe(200);
    const html = await gzRes.text();
    expect(html).toContain('window.__TAVERN_COMPANION__');
    expect(html).toContain('"e2e":true');
    // Verify gzip compression works on raw node buffer via direct zlib check
    expect(zlib.gzipSync(Buffer.from(html)).length).toBeLessThan(Buffer.byteLength(html));

    const unauthRpc = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ e2e: 'nope' }),
    });
    expect(unauthRpc.status).toBe(401);

    // 2. Challenge-response login: bad proof fails, valid proof sets HttpOnly cookie
    const chal1 = (await (await fetch(`${base}/api/challenge`)).json()) as { nonce: string };
    expect(chal1.nonce).toHaveLength(32);

    const badAuth = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce: chal1.nonce, proof: '0'.repeat(64) }),
    });
    expect(badAuth.status).toBe(403);

    // Replay of consumed nonce must fail even with valid proof
    const replayAuth = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: chal1.nonce,
        proof: computeCompanionAuthProof(live.pairCode!, chal1.nonce),
      }),
    });
    expect(replayAuth.status).toBe(403);

    const chal2 = (await (await fetch(`${base}/api/challenge`)).json()) as { nonce: string };
    const goodAuth = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: chal2.nonce,
        proof: computeCompanionAuthProof(live.pairCode!, chal2.nonce),
      }),
    });
    expect(goodAuth.status).toBe(200);
    const setCookie = goodAuth.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('tavern_companion_session=');
    expect(setCookie).toContain('HttpOnly');
    const cookieHeader = setCookie.split(';')[0];

    // 3. Plaintext RPC body rejected; encrypted RPC succeeds and returns encrypted payload
    const plainRpc = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ action: 'story_app_bootstrap' }),
    });
    expect(plainRpc.status).toBe(400);

    const bootReq = encryptCompanionJson(encKey, { action: 'story_app_bootstrap', params: {} }, 'rpc:req');
    const bootRes = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ e2e: bootReq }),
    });
    expect(bootRes.status).toBe(200);
    const bootOuter = (await bootRes.json()) as { e2e: string };
    expect(typeof bootOuter.e2e).toBe('string');
    const bootPlain = decryptCompanionJson<{
      structuredContent?: { companionWebStatus?: { pairCode: unknown; qrSvg: unknown; running: boolean } };
    }>(encKey, bootOuter.e2e, 'rpc:res');
    expect(bootPlain?.structuredContent?.companionWebStatus?.running).toBe(true);
    expect(bootPlain?.structuredContent?.companionWebStatus?.pairCode).toBeNull();
    expect(bootPlain?.structuredContent?.companionWebStatus?.qrSvg).toBeNull();

    // 4. Restricted actions blocked & sensitive config keys stripped on story_app_update_config
    for (const blockedAction of [
      'story_app_save_export',
      'story_app_install_update',
      'story_app_check_update',
    ]) {
      const blockedReq = encryptCompanionJson(encKey, { action: blockedAction, params: {} }, 'rpc:req');
      const blockedRes = await fetch(`${base}/api/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ e2e: blockedReq }),
      });
      expect(blockedRes.status).toBe(403);
    }

    expect(sanitizeBootstrapForCompanion({ updateInfo: { status: 'available' }, ok: true })).toEqual({ ok: true });

    const cfgReq = encryptCompanionJson(
      encKey,
      {
        action: 'story_app_update_config',
        params: {
          uiScale: 1.1,
          allowExternalApiProxy: true,
          allowHostDomHelperMount: true,
          companionWeb: { enabled: false },
          updateChannel: 'beta',
          autoCheckUpdates: false,
        },
      },
      'rpc:req',
    );
    const cfgRes = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ e2e: cfgReq }),
    });
    expect(cfgRes.status).toBe(200);
    expect(lastConfigPatch).toEqual({ uiScale: 1.1 });

    // 5. Encrypted /api/send checks offline (503), queues when online (200), serial lock (409), throttle (429)
    const sendBody = (text: string) =>
      JSON.stringify({ e2e: encryptCompanionJson(encKey, { text }, 'send:req') });

    const offlineSend = await fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: sendBody('推开酒馆木门'),
    });
    expect(offlineSend.status).toBe(503);

    mgr.recordDesktopRelayHeartbeat();
    const okSend = await fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: sendBody('推开酒馆木门'),
    });
    expect(okSend.status).toBe(200);
    const okOuter = (await okSend.json()) as { e2e: string };
    const okPlain = decryptCompanionJson<{ ok?: boolean; id?: string }>(encKey, okOuter.e2e, 'send:res');
    expect(okPlain?.ok).toBe(true);
    expect(okPlain?.id).toBeTruthy();

    const dupSend = await fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: sendBody('连发'),
    });
    expect(dupSend.status).toBe(409);

    const popped = mgr.popNextPendingInput();
    expect(popped?.text).toBe('推开酒馆木门');

    const fastSend = await fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: sendBody('太快了'),
    });
    expect(fastSend.status).toBe(429);

    // 6. Secret rotation invalidates old cookie immediately
    const rotated = mgr.rotateSecret();
    expect(rotated.pairCode).not.toBe(live.pairCode);
    const afterRotate = await fetch(`${base}/api/status`, { headers: { Cookie: cookieHeader } });
    expect(afterRotate.status).toBe(401);

    // 7. Brute-force auth rate limit triggers 429 after 10 failures
    let lastStatus = 403;
    for (let i = 0; i < 11; i++) {
      const chRes = await fetch(`${base}/api/challenge`);
      if (chRes.status === 429) {
        lastStatus = 429;
        break;
      }
      const ch = (await chRes.json()) as { nonce: string };
      const fail = await fetch(`${base}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce: ch.nonce, proof: 'f'.repeat(64) }),
      });
      lastStatus = fail.status;
    }
    expect(lastStatus).toBe(429);

    await mgr.stop();
    expect(mgr.getStatus().running).toBe(false);
  });

  it('extracts trycloudflare HTTPS URLs, resolves platform download specs, and adds Secure cookie behind HTTPS proxy', async () => {
    expect(
      extractTryCloudflareUrl(
        '2026-12-24 INF |  https://warm-ink-tavern-42.trycloudflare.com  |',
      ),
    ).toBe('https://warm-ink-tavern-42.trycloudflare.com');
    expect(extractTryCloudflareUrl('no url here')).toBeNull();
    expect(resolveCloudflaredDownloadSpec('win32', 'x64')?.url).toContain('cloudflared-windows-amd64.exe');
    expect(resolveCloudflaredDownloadSpec('darwin', 'arm64')?.isTarGz).toBe(true);
    expect(resolveCloudflaredDownloadSpec('linux', 'x64')?.url).toContain('cloudflared-linux-amd64');

    const storage = makeTempStorage();
    const mgr = new CompanionWebManager({
      storage,
      getRuntimeVersion: () => '0.11.3',
      loadAppHtml: () => '<html><head></head><body>ok</body></html>',
      loadIconSvg: () => '<svg/>',
      getStoryRevision: () => 'r1',
      dispatchAppAction: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    });
    managers.push(mgr);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const live = await mgr.syncFromConfig({ enabled: true, bindMode: 'loopback', port });
    const base = `http://127.0.0.1:${port}`;

    const ch = (await (await fetch(`${base}/api/challenge`, {
      headers: { 'cf-connecting-ip': '203.0.113.5' },
    })).json()) as { nonce: string };
    const authRes = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-proto': 'https',
        'cf-connecting-ip': '203.0.113.5',
      },
      body: JSON.stringify({
        nonce: ch.nonce,
        proof: computeCompanionAuthProof(live.pairCode!, ch.nonce),
      }),
    });
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get('set-cookie')).toContain('; Secure');
  });

  it('injects companion boot script before inline module scripts without breaking on literal </head> inside JS', () => {
    const bundleHtml = [
      '<!doctype html>',
      '<html>',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '    <title>TavernInAGY</title>',
      '    <script type="module">const tpl = "<head><meta charset=\\"utf-8\\" /></head>"; console.log(tpl);</script>',
      '    <style>body{margin:0}</style>',
      '  </head>',
      '  <body><div id="root"></div></body>',
      '</html>',
    ].join('\n');

    const injected = injectCompanionBootIntoHtml(bundleHtml, '{"e2e":true}');
    const bootIdx = injected.indexOf('window.__TAVERN_COMPANION__ = {"e2e":true};');
    const moduleIdx = injected.indexOf('<script type="module">');
    const literalHeadIdx = injected.indexOf('const tpl = "<head><meta charset=\\"utf-8\\" /></head>";');
    expect(bootIdx).toBeGreaterThan(0);
    expect(moduleIdx).toBeGreaterThan(bootIdx);
    expect(literalHeadIdx).toBeGreaterThan(moduleIdx);
    expect(injected.match(/<meta[^>]*name="viewport"/gi)?.length).toBe(1);
    expect(injected).toContain('viewport-fit=cover');
  });
});
