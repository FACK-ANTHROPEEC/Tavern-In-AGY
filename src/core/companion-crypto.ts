/**
 * Zero-dependency RFC 8439 ChaCha20-Poly1305 AEAD + SHA-256 / HMAC-SHA256
 * shared by both the Node.js Companion server and the mobile browser PWA.
 *
 * Designed to work identically in non-HTTPS LAN contexts where browsers disable
 * `window.crypto.subtle`, providing authenticated application-layer encryption
 * for all Companion RPC, send, and SSE payloads.
 */

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

// --- SHA-256 & HMAC-SHA256 (FIPS 180-4 / RFC 2104) ---

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

export function sha256(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockKey = new Uint8Array(64);
  if (key.length > 64) {
    blockKey.set(sha256(key));
  } else {
    blockKey.set(key);
  }
  const ipad = new Uint8Array(64 + message.length);
  const opad = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    ipad[i] = blockKey[i] ^ 0x36;
    opad[i] = blockKey[i] ^ 0x5c;
  }
  ipad.set(message, 64);
  opad.set(sha256(ipad), 64);
  return sha256(opad);
}

// --- ChaCha20-Poly1305 (RFC 8439) ---

function readU32LE(buf: Uint8Array, off: number): number {
  return (
    (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
  );
}

function writeU32LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

function quarterRound(s: Uint32Array, a: number, b: number, c: number, d: number): void {
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 7);
}

function chacha20Block(key: Uint8Array, counter: number, nonce: Uint8Array): Uint8Array {
  const state = new Uint32Array(16);
  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) state[4 + i] = readU32LE(key, i * 4);
  state[12] = counter >>> 0;
  state[13] = readU32LE(nonce, 0);
  state[14] = readU32LE(nonce, 4);
  state[15] = readU32LE(nonce, 8);

  const work = new Uint32Array(state);
  for (let i = 0; i < 10; i++) {
    quarterRound(work, 0, 4, 8, 12);
    quarterRound(work, 1, 5, 9, 13);
    quarterRound(work, 2, 6, 10, 14);
    quarterRound(work, 3, 7, 11, 15);
    quarterRound(work, 0, 5, 10, 15);
    quarterRound(work, 1, 6, 11, 12);
    quarterRound(work, 2, 7, 8, 13);
    quarterRound(work, 3, 4, 9, 14);
  }

  const out = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    writeU32LE(out, i * 4, (work[i] + state[i]) >>> 0);
  }
  return out;
}

function chacha20Xor(key: Uint8Array, initialCounter: number, nonce: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  let counter = initialCounter >>> 0;
  for (let off = 0; off < input.length; off += 64) {
    const stream = chacha20Block(key, counter, nonce);
    counter = (counter + 1) >>> 0;
    const end = Math.min(64, input.length - off);
    for (let i = 0; i < end; i++) {
      out[off + i] = input[off + i] ^ stream[i];
    }
  }
  return out;
}

const POLY1305_P = (1n << 130n) - 5n;
const POLY1305_CLAMP = 0x0ffffffc0ffffffc0ffffffc0fffffffn;
const MASK_128 = (1n << 128n) - 1n;

function bytesToBigIntLE(bytes: Uint8Array, start: number, len: number): bigint {
  let out = 0n;
  for (let i = len - 1; i >= 0; i--) {
    out = (out << 8n) | BigInt(bytes[start + i]);
  }
  return out;
}

function poly1305Mac(otk: Uint8Array, msg: Uint8Array): Uint8Array {
  const r = bytesToBigIntLE(otk, 0, 16) & POLY1305_CLAMP;
  const s = bytesToBigIntLE(otk, 16, 16);
  let acc = 0n;
  for (let off = 0; off < msg.length; off += 16) {
    const len = Math.min(16, msg.length - off);
    const n = bytesToBigIntLE(msg, off, len) + (1n << BigInt(len * 8));
    acc = ((acc + n) * r) % POLY1305_P;
  }
  let tagVal = (acc + s) & MASK_128;
  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    tag[i] = Number(tagVal & 0xffn);
    tagVal >>= 8n;
  }
  return tag;
}

function buildPoly1305AeadInput(aad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  const aadPad = (16 - (aad.length % 16)) % 16;
  const ctPad = (16 - (ciphertext.length % 16)) % 16;
  const total = aad.length + aadPad + ciphertext.length + ctPad + 16;
  const out = new Uint8Array(total);
  let off = 0;
  out.set(aad, off);
  off += aad.length + aadPad;
  out.set(ciphertext, off);
  off += ciphertext.length + ctPad;
  writeU32LE(out, off, aad.length >>> 0);
  writeU32LE(out, off + 4, Math.floor(aad.length / 0x100000000));
  writeU32LE(out, off + 8, ciphertext.length >>> 0);
  writeU32LE(out, off + 12, Math.floor(ciphertext.length / 0x100000000));
  return out;
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function chacha20Poly1305Seal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): { ciphertext: Uint8Array; tag: Uint8Array } {
  if (key.length !== 32) throw new Error('ChaCha20-Poly1305 key must be 32 bytes');
  if (nonce.length !== 12) throw new Error('ChaCha20-Poly1305 nonce must be 12 bytes');
  const otk = chacha20Block(key, 0, nonce).subarray(0, 32);
  const ciphertext = chacha20Xor(key, 1, nonce, plaintext);
  const macInput = buildPoly1305AeadInput(aad, ciphertext);
  const tag = poly1305Mac(otk, macInput);
  return { ciphertext, tag };
}

export function chacha20Poly1305Open(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  tag: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array | null {
  if (key.length !== 32 || nonce.length !== 12 || tag.length !== 16) return null;
  const otk = chacha20Block(key, 0, nonce).subarray(0, 32);
  const macInput = buildPoly1305AeadInput(aad, ciphertext);
  const expectedTag = poly1305Mac(otk, macInput);
  if (!constantTimeBytesEqual(tag, expectedTag)) return null;
  return chacha20Xor(key, 1, nonce, ciphertext);
}

// --- High-level Companion Protocol Helpers ---

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array | null {
  try {
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function randomBytes12(): Uint8Array {
  const out = new Uint8Array(12);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < 12; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

export function normalizeCompanionPairCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

export function formatCompanionPairCode(code: string): string {
  const norm = normalizeCompanionPairCode(code);
  return norm.replace(/(.{4})(?=.)/g, '$1-');
}

const KDF_ITERATIONS = 4096;

function stretchKey(domain: string, normalizedCode: string): Uint8Array {
  let state = sha256(TEXT_ENCODER.encode(`${domain}:${normalizedCode}`));
  const suffix = TEXT_ENCODER.encode(`:${normalizedCode}`);
  const buf = new Uint8Array(32 + suffix.length);
  buf.set(suffix, 32);
  for (let i = 0; i < KDF_ITERATIONS; i++) {
    buf.set(state, 0);
    state = sha256(buf);
  }
  return state;
}

export function deriveCompanionKeys(pairCode: string): { authKey: Uint8Array; encKey: Uint8Array } {
  const norm = normalizeCompanionPairCode(pairCode);
  return {
    authKey: stretchKey('tavern-companion-auth-v2', norm),
    encKey: stretchKey('tavern-companion-e2e-v2', norm),
  };
}

export function computeCompanionAuthProof(pairCode: string, challengeNonce: string): string {
  const { authKey } = deriveCompanionKeys(pairCode);
  return bytesToHex(hmacSha256(authKey, TEXT_ENCODER.encode(challengeNonce)));
}

export function encryptCompanionJson(encKey: Uint8Array, value: unknown, aadText: string): string {
  const nonce = randomBytes12();
  const plaintext = TEXT_ENCODER.encode(JSON.stringify(value));
  const aad = TEXT_ENCODER.encode(aadText);
  const { ciphertext, tag } = chacha20Poly1305Seal(encKey, nonce, plaintext, aad);
  const packed = new Uint8Array(12 + ciphertext.length + 16);
  packed.set(nonce, 0);
  packed.set(ciphertext, 12);
  packed.set(tag, 12 + ciphertext.length);
  return bytesToBase64(packed);
}

export function decryptCompanionJson<T = unknown>(
  encKey: Uint8Array,
  envelopeB64: string,
  aadText: string,
): T | null {
  const packed = base64ToBytes(envelopeB64);
  if (!packed || packed.length < 28) return null;
  const nonce = packed.subarray(0, 12);
  const tag = packed.subarray(packed.length - 16);
  const ciphertext = packed.subarray(12, packed.length - 16);
  const aad = TEXT_ENCODER.encode(aadText);
  const plain = chacha20Poly1305Open(encKey, nonce, ciphertext, tag, aad);
  if (!plain) return null;
  try {
    return JSON.parse(TEXT_DECODER.decode(plain)) as T;
  } catch {
    return null;
  }
}
