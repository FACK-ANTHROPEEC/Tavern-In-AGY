import { readFileSync, readdirSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, dirname, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const PACKAGE_ID = 'tavern-in-agy';

// Program files only. User data lives in plugin_data and is NEVER part of a package.
export const PACKAGE_ITEMS = [
  'dist/agy',
  'dist/ui',
  'agents',
  'assets',
  'skills',
  'sidecars',
  'hooks.json',
  'mcp_config.json',
  'plugin.json',
  'package.json',
  'project.json',
  'install.ps1',
  'install.sh',
  'uninstall.ps1',
  'uninstall.sh',
  'scripts/install.mjs',
  'scripts/uninstall.mjs',
  'lib/atomic-fs.mjs',
  'lib/package.mjs',
  'lib/lifecycle.mjs',
  'lib/proxy-detect.mjs',
  'lib/proxy-fetch.mjs',
  'lib/activity-probe.mjs',
  'lib/update-manager.mjs',
  'scripts/update-worker.mjs',
];

const REQUIRED_FILES = [
  'package.json',
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'dist/agy/mcp-server.js',
  'dist/ui/index.html',
];

const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_FILES = 5000;
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const releaseName = (version) => `${PACKAGE_ID}-v${version}.bundle.gz`;
export const releaseZipName = (version) => `${PACKAGE_ID}-v${version}.zip`;

export function safePackagePath(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length >= 240) return false;
  if (name.includes('\\') || name.includes(':') || name.startsWith('/')) return false;
  const parts = name.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return false;
    if (/[ .]$/.test(part) || /[\x00-\x1f<>"|?*]/.test(part)) return false;
    if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) return false;
  }
  return true;
}

export function validatePackage(bundle, expectedVersion, { crossVersion = false } = {}) {
  if (
    bundle?.format !== 1 ||
    bundle.id !== PACKAGE_ID ||
    !versionPattern.test(bundle.version) ||
    (expectedVersion && bundle.version !== expectedVersion) ||
    !Array.isArray(bundle.files) ||
    bundle.files.length === 0 ||
    bundle.files.length > MAX_FILES
  ) {
    throw new Error('安装包信息无效');
  }

  const names = new Set();
  const directories = new Set();
  let size = 0;
  for (const file of bundle.files) {
    if (!safePackagePath(file.path) || typeof file.data !== 'string' || file.data.length % 4 !== 0) {
      throw new Error(`安装包包含无效路径或文件数据: ${file.path}`);
    }
    const bytes = Buffer.from(file.data, 'base64');
    if (bytes.toString('base64') !== file.data) {
      throw new Error(`安装包包含非标准 base64 数据: ${file.path}`);
    }
    const name = file.path.normalize('NFC').toLowerCase();
    if (names.has(name)) throw new Error(`安装包包含重复路径: ${file.path}`);
    if (directories.has(name)) throw new Error(`安装包文件与目录路径冲突: ${file.path}`);
    for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
      const prefix = name.slice(0, slash);
      if (names.has(prefix)) throw new Error(`安装包文件与目录路径冲突: ${file.path}`);
      directories.add(prefix);
    }
    names.add(name);
    size += bytes.length;
    if (size > MAX_UNCOMPRESSED_BYTES || sha256(bytes) !== file.sha256) {
      throw new Error(`安装包校验失败: ${file.path}`);
    }
  }

  const required = crossVersion
    ? ['package.json', 'plugin.json', 'dist/agy/mcp-server.js', 'dist/ui/index.html']
    : REQUIRED_FILES;
  const lowerNames = new Set([...names]);
  for (const req of required) {
    if (!lowerNames.has(req.toLowerCase())) throw new Error(`安装包缺少必要文件: ${req}`);
  }

  const readJson = (rel) => {
    const entry = bundle.files.find((file) => file.path === rel);
    return JSON.parse(Buffer.from(entry.data, 'base64').toString('utf8'));
  };
  const pkg = readJson('package.json');
  const manifest = readJson('plugin.json');
  if (pkg.version !== bundle.version || manifest.version !== bundle.version) {
    throw new Error('安装包版本与 package.json / plugin.json 不一致');
  }
  if (manifest.name !== PACKAGE_ID) throw new Error(`plugin.json 名称必须是 ${PACKAGE_ID}`);
  if (pkg.type !== 'module') throw new Error('安装包 package.json 必须声明 "type": "module"');
  return bundle;
}

export function collectPackage(sourceDir, options = {}) {
  const source = resolve(sourceDir);
  const files = [];

  function visit(absPath) {
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) throw new Error(`安装包不能包含符号链接: ${absPath}`);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(absPath).sort()) {
        if (entry === '.DS_Store') continue;
        visit(join(absPath, entry));
      }
      return;
    }
    if (!stat.isFile()) throw new Error(`安装包包含不支持的文件: ${absPath}`);
    const name = relative(source, absPath).replaceAll('\\', '/');
    if (!safePackagePath(name)) throw new Error(`安装包路径无效: ${name}`);
    const bytes = readFileSync(absPath);
    files.push({ path: name, sha256: sha256(bytes), data: bytes.toString('base64') });
  }

  for (const item of PACKAGE_ITEMS) {
    const abs = join(source, item);
    try {
      lstatSync(abs);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    visit(abs);
  }

  return validatePackage({
    format: 1,
    id: PACKAGE_ID,
    version: JSON.parse(readFileSync(join(source, 'package.json'), 'utf8').replace(/^﻿/, '')).version,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
  }, undefined, options);
}

export function encodePackage(bundle) {
  validatePackage(bundle);
  return gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'), { level: 9 });
}

export function decodePackage(bytes, expectedVersion, options) {
  let json;
  try {
    json = gunzipSync(bytes, { maxOutputLength: MAX_UNCOMPRESSED_BYTES }).toString('utf8');
  } catch {
    throw new Error('安装包解压失败或文件已损坏');
  }
  return validatePackage(JSON.parse(json), expectedVersion, options);
}

function assertNoSymlinkAncestors(root, parts) {
  let current = resolve(root);
  const rootStat = lstatSync(current, { throwIfNoEntry: false });
  if (rootStat?.isSymbolicLink()) throw new Error('安装目标目录不能是符号链接');
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i]);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error(`安装包目标路径包含符号链接: ${current}`);
    if (i < parts.length - 1 && !stat.isDirectory()) throw new Error(`安装包目标路径不是目录: ${current}`);
    if (i === parts.length - 1 && stat.isDirectory()) throw new Error(`安装包目标路径不是文件: ${current}`);
  }
}

function writeFileWithRetry(target, content, options, { maxRetries = 5, retryDelayMs = 80 } = {}) {
  const sleepBuf = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;
  for (let i = 0; i < maxRetries; i += 1) {
    try {
      writeFileSync(target, content, options);
      return;
    } catch (error) {
      if (i === maxRetries - 1 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) {
        throw error;
      }
      if (sleepBuf) {
        Atomics.wait(sleepBuf, 0, 0, retryDelayMs);
      } else {
        const end = Date.now() + retryDelayMs;
        while (Date.now() < end) { /* fallback wait */ }
      }
    }
  }
}

export function writePackage(bundle, destination, options) {
  validatePackage(bundle, undefined, options);
  const root = resolve(destination);
  assertNoSymlinkAncestors(root, []);
  mkdirSync(root, { recursive: true });

  const targets = bundle.files.map((file) => {
    const parts = file.path.split('/');
    const target = resolve(root, ...parts);
    const rel = relative(root, target);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('安装包路径越界');
    assertNoSymlinkAncestors(root, parts);
    return { file, target };
  });

  for (const { file, target } of targets) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileWithRetry(target, Buffer.from(file.data, 'base64'), {
      mode: file.path.endsWith('.sh') ? 0o755 : 0o644,
    });
  }
  return {
    id: PACKAGE_ID,
    version: bundle.version,
    files: bundle.files.map(({ path, sha256: digest }) => ({ path, sha256: digest })),
  };
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Store-mode ZIP with a single top-level folder for clean manual extraction.
export function encodeZip(bundle, topFolderName) {
  validatePackage(bundle);
  const locals = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  for (const file of bundle.files) {
    const data = Buffer.from(file.data, 'base64');
    const filename = Buffer.from(`${topFolderName}/${file.path}`, 'utf8');
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    header.writeUInt16LE(0, 28);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt16LE(dosTime, 12);
    entry.writeUInt16LE(dosDate, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(0, 30);
    entry.writeUInt32LE(0, 34);
    entry.writeUInt32LE(0, 38);
    entry.writeUInt32LE(offset, 42);

    locals.push(header, filename, data);
    central.push(entry, filename);
    offset += header.length + filename.length + data.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(bundle.files.length, 8);
  end.writeUInt16LE(bundle.files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, directory, end]);
}
