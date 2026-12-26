import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearProxyDetectCache,
  isLocalOrLanHost,
  parseGsettingsProxy,
  parseMacScutilProxy,
  parseWindowsRegProxy,
  readEnvProxyCandidates,
  readNoProxyRules,
  readSystemProxyCandidates,
  shouldBypassProxy,
} from '../lib/proxy-detect.mjs';

beforeEach(() => {
  clearProxyDetectCache();
});

function regOutput(entries: Array<[string, string, string]>): string {
  const lines = ['HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'];
  for (const [name, type, value] of entries) {
    lines.push('    ' + name + '    ' + type + '    ' + value);
  }
  return lines.join('\r\n');
}

describe('parseWindowsRegProxy', () => {
  it('returns a single host:port candidate when ProxyEnable is 0x1', () => {
    const out = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:7890'],
    ]);
    expect(parseWindowsRegProxy(out)).toEqual(['http://127.0.0.1:7890']);
  });

  it('returns nothing when ProxyEnable is 0x0', () => {
    const out = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x0'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:7890'],
    ]);
    expect(parseWindowsRegProxy(out)).toEqual([]);
  });

  it('returns nothing when ProxyEnable is missing', () => {
    const out = regOutput([['ProxyServer', 'REG_SZ', '127.0.0.1:7890']]);
    expect(parseWindowsRegProxy(out)).toEqual([]);
  });

  it('orders per-protocol entries as https then http then socks', () => {
    const out = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', 'http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080'],
    ]);
    expect(parseWindowsRegProxy(out)).toEqual([
      'http://127.0.0.1:8443',
      'http://127.0.0.1:8080',
      'socks5://127.0.0.1:1080',
    ]);
  });

  it('uses socks when it is the only per-protocol entry', () => {
    const out = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', 'socks=127.0.0.1:1080'],
    ]);
    expect(parseWindowsRegProxy(out)).toEqual(['socks5://127.0.0.1:1080']);
  });

  it('de-duplicates identical per-protocol entries', () => {
    const out = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', 'http=127.0.0.1:7890;https=127.0.0.1:7890'],
    ]);
    expect(parseWindowsRegProxy(out)).toEqual(['http://127.0.0.1:7890']);
  });

  it('strips credentials from single and per-protocol values', () => {
    const single = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', 'http://alice:secret@127.0.0.1:7890'],
    ]);
    expect(parseWindowsRegProxy(single)).toEqual(['http://127.0.0.1:7890']);
    const perProtocol = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', 'https=alice:secret@proxy.local:8443;http=bob:pw@proxy.local:8080'],
    ]);
    const result = parseWindowsRegProxy(perProtocol);
    expect(result).toEqual(['http://proxy.local:8443', 'http://proxy.local:8080']);
    for (const url of result) {
      expect(url).not.toContain('@');
      expect(url).not.toContain('alice');
      expect(url).not.toContain('secret');
    }
  });

  it('ignores garbage input and invalid ports', () => {
    expect(parseWindowsRegProxy('')).toEqual([]);
    expect(parseWindowsRegProxy('not registry output at all')).toEqual([]);
    const badEnable = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0xzz'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:7890'],
    ]);
    expect(parseWindowsRegProxy(badEnable)).toEqual([]);
    const badPort = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:notaport'],
    ]);
    expect(parseWindowsRegProxy(badPort)).toEqual([]);
    const trailingGarbage = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', ';;;;=http=;https=;;'],
    ]);
    expect(parseWindowsRegProxy(trailingGarbage)).toEqual([]);
  });
});

function scutilOutput(entries: Array<[string, string | number]>): string {
  const lines = ['<dictionary> {'];
  for (const [key, value] of entries) {
    lines.push('  ' + key + ' : ' + value);
  }
  lines.push('}');
  return lines.join('\n');
}

describe('parseMacScutilProxy', () => {
  it('returns enabled HTTPS, HTTP and SOCKS proxies in order', () => {
    const out = scutilOutput([
      ['HTTPSEnable', 1],
      ['HTTPSProxy', '127.0.0.1'],
      ['HTTPSPort', 8443],
      ['HTTPEnable', 1],
      ['HTTPProxy', '127.0.0.1'],
      ['HTTPPort', 8080],
      ['SOCKSEnable', 1],
      ['SOCKSProxy', '127.0.0.1'],
      ['SOCKSPort', 1080],
    ]);
    expect(parseMacScutilProxy(out)).toEqual([
      'http://127.0.0.1:8443',
      'http://127.0.0.1:8080',
      'socks5://127.0.0.1:1080',
    ]);
  });

  it('skips disabled proxies', () => {
    const out = scutilOutput([
      ['HTTPEnable', 0],
      ['HTTPProxy', '127.0.0.1'],
      ['HTTPPort', 8080],
      ['HTTPSEnable', 1],
      ['HTTPSProxy', '127.0.0.1'],
      ['HTTPSPort', 8443],
      ['SOCKSEnable', 0],
      ['SOCKSProxy', '127.0.0.1'],
      ['SOCKSPort', 1080],
    ]);
    expect(parseMacScutilProxy(out)).toEqual(['http://127.0.0.1:8443']);
  });

  it('de-duplicates identical enabled proxies', () => {
    const out = scutilOutput([
      ['HTTPSEnable', 1],
      ['HTTPSProxy', '127.0.0.1'],
      ['HTTPSPort', 7890],
      ['HTTPEnable', 1],
      ['HTTPProxy', '127.0.0.1'],
      ['HTTPPort', 7890],
    ]);
    expect(parseMacScutilProxy(out)).toEqual(['http://127.0.0.1:7890']);
  });

  it('returns nothing for disabled or garbage output', () => {
    const disabled = scutilOutput([
      ['HTTPEnable', 0],
      ['HTTPProxy', '127.0.0.1'],
      ['HTTPPort', 8080],
    ]);
    expect(parseMacScutilProxy(disabled)).toEqual([]);
    expect(parseMacScutilProxy('')).toEqual([]);
    expect(parseMacScutilProxy('definitely not scutil output')).toEqual([]);
  });
});

describe('parseGsettingsProxy', () => {
  it('parses gsettings list-recursively output in https -> http -> socks order', () => {
    const out = [
      "org.gnome.system.proxy mode 'manual'",
      "org.gnome.system.proxy.https host '127.0.0.1'",
      'org.gnome.system.proxy.https port 8443',
      "org.gnome.system.proxy.http host '127.0.0.1'",
      'org.gnome.system.proxy.http port 8080',
      "org.gnome.system.proxy.socks host '127.0.0.1'",
      'org.gnome.system.proxy.socks port 1080',
    ].join('\n');
    expect(parseGsettingsProxy(out)).toEqual([
      'http://127.0.0.1:8443',
      'http://127.0.0.1:8080',
      'socks5://127.0.0.1:1080',
    ]);
  });

  it('ignores empty hosts and garbage', () => {
    const out = [
      "org.gnome.system.proxy.http host ''",
      'org.gnome.system.proxy.http port 8080',
    ].join('\n');
    expect(parseGsettingsProxy(out)).toEqual([]);
    expect(parseGsettingsProxy('nonsense')).toEqual([]);
  });
});

describe('readEnvProxyCandidates', () => {
  it('reads env keys in order and de-duplicates', () => {
    const env = {
      HTTPS_PROXY: 'http://127.0.0.1:8443',
      https_proxy: 'http://127.0.0.1:8443',
      HTTP_PROXY: '127.0.0.1:8080',
      http_proxy: '',
      ALL_PROXY: 'socks5://127.0.0.1:1080',
      all_proxy: 'socks5h://127.0.0.1:1080',
    };
    expect(readEnvProxyCandidates(env)).toEqual([
      'http://127.0.0.1:8443',
      'http://127.0.0.1:8080',
      'socks5://127.0.0.1:1080',
    ]);
  });

  it('strips credentials and ignores blank or invalid values', () => {
    const env = {
      HTTPS_PROXY: 'http://user:pass@proxy.example:8443/',
      HTTP_PROXY: '   ',
      ALL_PROXY: 'ftp://proxy.example:21',
    };
    const result = readEnvProxyCandidates(env);
    expect(result).toEqual(['http://proxy.example:8443']);
    expect(result.join()).not.toContain('user');
    expect(result.join()).not.toContain('pass');
  });

  it('returns an empty list for missing env', () => {
    expect(readEnvProxyCandidates(undefined)).toEqual([]);
    expect(readEnvProxyCandidates({})).toEqual([]);
  });
});

describe('readSystemProxyCandidates', () => {
  it('probes the Windows registry with the full reg.exe path and merges env candidates', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const reg = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:7890'],
    ]);
    const runCommand = async (file: string, args: string[]) => {
      calls.push({ file, args });
      return reg;
    };
    const candidates = await readSystemProxyCandidates({
      platform: 'win32',
      env: {
        SystemRoot: 'D:\\Win',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        HTTP_PROXY: 'http://127.0.0.1:8081',
      },
      runCommand,
    });
    expect(calls.length).toBe(1);
    expect(calls[0].file).toBe('D:\\Win\\System32\\reg.exe');
    expect(calls[0].args).toEqual([
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    ]);
    expect(candidates).toEqual(['http://127.0.0.1:7890', 'http://127.0.0.1:8081']);
  });

  it('probes scutil on macOS', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const out = scutilOutput([
      ['HTTPSEnable', 1],
      ['HTTPSProxy', '127.0.0.1'],
      ['HTTPSPort', 8443],
    ]);
    const candidates = await readSystemProxyCandidates({
      platform: 'darwin',
      env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
      runCommand: async (file: string, args: string[]) => {
        calls.push({ file, args });
        return out;
      },
    });
    expect(calls).toEqual([{ file: '/usr/sbin/scutil', args: ['--proxy'] }]);
    expect(candidates).toEqual(['http://127.0.0.1:8443', 'http://127.0.0.1:8080']);
  });

  it('probes gsettings only in manual mode on Linux', async () => {
    const listOut = [
      "org.gnome.system.proxy.https host '127.0.0.1'",
      'org.gnome.system.proxy.https port 8443',
    ].join('\n');
    const calls: string[][] = [];
    const manual = await readSystemProxyCandidates({
      platform: 'linux',
      env: {},
      runCommand: async (_file: string, args: string[]) => {
        calls.push(args);
        if (args[0] === 'get') return "'manual'\n";
        return listOut;
      },
    });
    expect(calls).toEqual([
      ['get', 'org.gnome.system.proxy', 'mode'],
      ['list-recursively', 'org.gnome.system.proxy'],
    ]);
    expect(manual).toEqual(['http://127.0.0.1:8443']);

    clearProxyDetectCache();
    const autoCalls: string[][] = [];
    const auto = await readSystemProxyCandidates({
      platform: 'linux',
      env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
      runCommand: async (_file: string, args: string[]) => {
        autoCalls.push(args);
        return "'auto'\n";
      },
    });
    expect(autoCalls).toEqual([['get', 'org.gnome.system.proxy', 'mode']]);
    expect(auto).toEqual(['http://127.0.0.1:8080']);
  });

  it('falls back to env candidates when the probe command fails', async () => {
    const candidates = await readSystemProxyCandidates({
      platform: 'win32',
      env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
      runCommand: async () => {
        throw new Error('reg.exe not found');
      },
    });
    expect(candidates).toEqual(['http://127.0.0.1:8080']);
  });

  it('bounds hanging probe commands by timeoutMs and falls back to env candidates', async () => {
    const startedAt = Date.now();
    const candidates = await readSystemProxyCandidates({
      platform: 'win32',
      env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
      timeoutMs: 40,
      runCommand: () => new Promise<string>(() => {}),
    });
    const elapsed = Date.now() - startedAt;
    expect(candidates).toEqual(['http://127.0.0.1:8080']);
    expect(elapsed).toBeLessThan(1000);
  });

  it('caches the detected system result for 30 seconds', async () => {
    let clock = 1_000_000;
    let calls = 0;
    const reg = regOutput([
      ['ProxyEnable', 'REG_DWORD', '0x1'],
      ['ProxyServer', 'REG_SZ', '127.0.0.1:7890'],
    ]);
    const runCommand = async () => {
      calls += 1;
      return reg;
    };
    const options = {
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      runCommand,
      now: () => clock,
    };
    expect(await readSystemProxyCandidates(options)).toEqual(['http://127.0.0.1:7890']);
    expect(calls).toBe(1);
    expect(await readSystemProxyCandidates(options)).toEqual(['http://127.0.0.1:7890']);
    expect(calls).toBe(1);
    clock += 30_001;
    expect(await readSystemProxyCandidates(options)).toEqual(['http://127.0.0.1:7890']);
    expect(calls).toBe(2);
  });
});

describe('bypass rules (loopback / LAN / NO_PROXY)', () => {
  it('classifies loopback and LAN hosts', () => {
    for (const host of [
      'localhost',
      'api.localhost',
      '127.0.0.1',
      '127.8.9.10',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.10.20',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:c0a8:0101',
    ]) {
      expect(isLocalOrLanHost(host), host).toBe(true);
    }
    for (const host of ['github.com', 'release-assets.githubusercontent.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '11.0.0.1']) {
      expect(isLocalOrLanHost(host), host).toBe(false);
    }
  });

  it('bypasses loopback and LAN targets by default', () => {
    expect(shouldBypassProxy('http://127.0.0.1:8080/x', {})).toBe(true);
    expect(shouldBypassProxy('http://localhost:3000/x', {})).toBe(true);
    expect(shouldBypassProxy('http://192.168.1.20/x', {})).toBe(true);
    expect(shouldBypassProxy('http://[::ffff:127.0.0.1]:8080/x', {})).toBe(true);
    expect(shouldBypassProxy(new URL('https://github.com/x'), {})).toBe(false);
  });

  it('honors NO_PROXY entries: exact, suffix, wildcard, port, CIDR and global wildcard', () => {
    const envExact = { NO_PROXY: 'github.com' };
    expect(shouldBypassProxy('https://github.com/x', envExact)).toBe(true);
    expect(shouldBypassProxy('https://api.github.com/x', envExact)).toBe(false);

    const envSuffix = { NO_PROXY: '.github.com' };
    expect(shouldBypassProxy('https://github.com/x', envSuffix)).toBe(true);
    expect(shouldBypassProxy('https://api.github.com/x', envSuffix)).toBe(true);
    expect(shouldBypassProxy('https://notgithub.com/x', envSuffix)).toBe(false);

    const envWildcard = { no_proxy: '*.example.com' };
    expect(shouldBypassProxy('https://sub.example.com/x', envWildcard)).toBe(true);
    expect(shouldBypassProxy('https://example.com/x', envWildcard)).toBe(true);
    expect(shouldBypassProxy('https://evil-example.com/x', envWildcard)).toBe(false);

    const envPort = { NO_PROXY: 'example.org:8443' };
    expect(shouldBypassProxy('https://example.org:8443/x', envPort)).toBe(true);
    expect(shouldBypassProxy('https://example.org/x', envPort)).toBe(false);

    const envCidr = { NO_PROXY: '10.0.0.0/8' };
    expect(shouldBypassProxy('http://10.2.3.4/x', envCidr)).toBe(true);
    expect(shouldBypassProxy('http://11.2.3.4/x', envCidr)).toBe(false);

    const envAll = { NO_PROXY: '*' };
    expect(shouldBypassProxy('https://github.com/x', envAll)).toBe(true);
  });

  it('combines NO_PROXY and no_proxy and exposes parsed rules', () => {
    const rules = readNoProxyRules({ NO_PROXY: 'A.com, .b.com', no_proxy: 'c.com:443' });
    expect(rules).toEqual(['a.com', '.b.com', 'c.com:443']);
    expect(shouldBypassProxy('https://a.com/x', { NO_PROXY: 'a.com' })).toBe(true);
    expect(shouldBypassProxy('https://z.com/x', { no_proxy: 'z.com' })).toBe(true);
  });
});
