/**
 * Transparent bidirectional auto-chunking for oversized MCP `story_app_call`
 * requests and responses.
 *
 * Host MCP stdio transports (such as Antigravity's Go language_server) enforce a
 * hard maximum line length on each inbound/outbound newline-delimited JSON-RPC frame.
 * Heavy SillyTavern assets (15+ MB character cards/frontend payloads, 14+ MB chat
 * logs, 6+ MB presets, 2+ MB managed extension bundles) would otherwise exceed the
 * line limit and forcibly close the MCP server connection.
 *
 * When a `story_app_call` payload exceeds `thresholdBytes`, its UTF-8 JSON bytes are
 * split into base64 slices of `chunkRawBytes` (a multiple of 3 so every slice is
 * valid base64 with bounded ASCII length <= 320 KiB, keeping every JSON-RPC frame
 * strictly <= 350 KiB) and exchanged via a tiny envelope.
 */

export const MCP_RESPONSE_CHUNK_ACTION = 'story_app_read_response_chunk';
export const MCP_RESPONSE_CHUNK_THRESHOLD_BYTES = 256 * 1024;
/** 240 KiB raw -> exactly 320 KiB base64 ASCII, keeping every JSON-RPC frame strictly <= 350 KiB. */
export const MCP_RESPONSE_CHUNK_RAW_BYTES = 240 * 1024;
export const MCP_RESPONSE_CHUNK_TTL_MS = 120_000;
export const MCP_RESPONSE_CHUNK_MAX_ENTRIES = 24;

export const MCP_REQUEST_CHUNK_ACTION = 'story_app_write_request_chunk';
export const MCP_REQUEST_CHUNK_THRESHOLD_BYTES = 256 * 1024;
export const MCP_REQUEST_CHUNK_RAW_BYTES = 240 * 1024;
export const MCP_REQUEST_CHUNK_TTL_MS = 120_000;
export const MCP_REQUEST_CHUNK_MAX_ENTRIES = 32;

export interface ChunkedResponseEnvelope {
  __tavernChunkedResponse: true;
  chunkId: string;
  totalChunks: number;
  totalBytes: number;
  encoding: 'base64-utf8';
  [key: string]: unknown;
}

export interface ChunkReadPayload {
  chunkId: string;
  index: number;
  totalChunks: number;
  data: string;
  [key: string]: unknown;
}

export interface ChunkedRequestEnvelope {
  __tavernChunkedRequest: true;
  requestChunkId: string;
  totalChunks: number;
  totalBytes: number;
  encoding: 'base64-utf8';
  [key: string]: unknown;
}

export interface RequestChunkWriteParams {
  requestChunkId: string;
  index: number;
  totalChunks: number;
  totalBytes: number;
  data: string;
}

interface GenericToolResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function isChunkedResponseEnvelope(result: unknown): ChunkedResponseEnvelope | null {
  if (!result || typeof result !== 'object') return null;
  const sc = (result as { structuredContent?: unknown }).structuredContent;
  if (!sc || typeof sc !== 'object') return null;
  const rec = sc as Record<string, unknown>;
  if (
    rec.__tavernChunkedResponse === true &&
    typeof rec.chunkId === 'string' &&
    rec.chunkId.length > 0 &&
    typeof rec.totalChunks === 'number' &&
    Number.isInteger(rec.totalChunks) &&
    rec.totalChunks > 0 &&
    typeof rec.totalBytes === 'number' &&
    Number.isInteger(rec.totalBytes) &&
    rec.totalBytes >= 0 &&
    rec.encoding === 'base64-utf8'
  ) {
    return {
      __tavernChunkedResponse: true,
      chunkId: rec.chunkId,
      totalChunks: rec.totalChunks,
      totalBytes: rec.totalBytes,
      encoding: 'base64-utf8',
    };
  }
  return null;
}

interface StoredChunkedResponse {
  chunks: string[];
  totalBytes: number;
  createdAt: number;
  unread: Set<number>;
}

export interface McpResponseChunkerOptions {
  thresholdBytes?: number;
  chunkRawBytes?: number;
  ttlMs?: number;
  maxEntries?: number;
}

export class McpResponseChunker {
  private readonly thresholdBytes: number;
  private readonly chunkRawBytes: number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly store = new Map<string, StoredChunkedResponse>();
  private seq = 0;

  constructor(opts: McpResponseChunkerOptions = {}) {
    this.thresholdBytes = Math.max(1024, opts.thresholdBytes ?? MCP_RESPONSE_CHUNK_THRESHOLD_BYTES);
    const raw = Math.max(3, opts.chunkRawBytes ?? MCP_RESPONSE_CHUNK_RAW_BYTES);
    // Keep chunk size a multiple of 3 so every base64 slice is standalone and padding-free except the last.
    this.chunkRawBytes = raw - (raw % 3) || 3;
    this.ttlMs = Math.max(1000, opts.ttlMs ?? MCP_RESPONSE_CHUNK_TTL_MS);
    this.maxEntries = Math.max(1, opts.maxEntries ?? MCP_RESPONSE_CHUNK_MAX_ENTRIES);
  }

  private pruneExpired(now = Date.now()): void {
    for (const [id, entry] of this.store) {
      if (now - entry.createdAt > this.ttlMs) {
        this.store.delete(id);
      }
    }
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  public maybeChunk<T extends GenericToolResult>(result: T): T | {
    content: Array<{ type: 'text'; text: string }>;
    structuredContent: ChunkedResponseEnvelope;
  } {
    const serialized = JSON.stringify(result);
    const rawBytes = textEncoder.encode(serialized);
    if (rawBytes.byteLength <= this.thresholdBytes) {
      return result;
    }

    const now = Date.now();
    this.pruneExpired(now);

    const chunks: string[] = [];
    for (let offset = 0; offset < rawBytes.byteLength; offset += this.chunkRawBytes) {
      const slice = rawBytes.subarray(offset, Math.min(offset + this.chunkRawBytes, rawBytes.byteLength));
      chunks.push(encodeBase64(slice));
    }

    const chunkId = `chk_${now.toString(36)}_${(++this.seq).toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const unread = new Set<number>();
    for (let i = 0; i < chunks.length; i++) unread.add(i);

    this.store.set(chunkId, {
      chunks,
      totalBytes: rawBytes.byteLength,
      createdAt: now,
      unread,
    });

    return {
      content: [{ type: 'text', text: '[chunked-response]' }],
      structuredContent: {
        __tavernChunkedResponse: true,
        chunkId,
        totalChunks: chunks.length,
        totalBytes: rawBytes.byteLength,
        encoding: 'base64-utf8',
      },
    };
  }

  public readChunk(chunkId: string, index: number): ChunkReadPayload {
    const now = Date.now();
    for (const [id, entry] of this.store) {
      if (now - entry.createdAt > this.ttlMs) {
        this.store.delete(id);
      }
    }

    const entry = this.store.get(chunkId);
    if (!entry) {
      throw new Error(`分片响应不存在或已过期: ${chunkId}`);
    }
    if (!Number.isInteger(index) || index < 0 || index >= entry.chunks.length) {
      throw new Error(`分片索引越界: ${index} / ${entry.chunks.length}`);
    }

    const data = entry.chunks[index];
    entry.unread.delete(index);
    if (entry.unread.size === 0) {
      this.store.delete(chunkId);
    }

    return {
      chunkId,
      index,
      totalChunks: entry.chunks.length,
      data,
    };
  }

  public get activeEntryCount(): number {
    return this.store.size;
  }
}

export async function reassembleChunkedResponse<T>(
  envelope: ChunkedResponseEnvelope,
  fetchChunk: (chunkId: string, index: number) => Promise<ChunkReadPayload>,
  opts?: { concurrency?: number; signal?: AbortSignal },
): Promise<T> {
  const { chunkId, totalChunks, totalBytes } = envelope;
  const decodedParts = new Array<Uint8Array>(totalChunks);
  const concurrency = Math.max(1, Math.min(opts?.concurrency ?? 4, totalChunks));

  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (true) {
      if (opts?.signal?.aborted) {
        throw new Error('分片读取已取消');
      }
      const index = nextIndex++;
      if (index >= totalChunks) return;
      const part = await fetchChunk(chunkId, index);
      if (!part || typeof part.data !== 'string') {
        throw new Error(`分片 ${index}/${totalChunks} 数据无效`);
      }
      decodedParts[index] = decodeBase64(part.data);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < decodedParts.length; i++) {
    const chunk = decodedParts[i];
    if (!chunk) {
      throw new Error(`缺少分片 ${i}/${totalChunks}`);
    }
    if (offset + chunk.byteLength > totalBytes) {
      throw new Error(`分片总长度超出声明字节数 (${offset + chunk.byteLength} > ${totalBytes})`);
    }
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const jsonText = textDecoder.decode(combined.subarray(0, offset));
  return JSON.parse(jsonText) as T;
}

let requestChunkSeq = 0;

export function isChunkedRequestEnvelope(params: unknown): ChunkedRequestEnvelope | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const rec = params as Record<string, unknown>;
  if (
    rec.__tavernChunkedRequest === true &&
    typeof rec.requestChunkId === 'string' &&
    rec.requestChunkId.length > 0 &&
    typeof rec.totalChunks === 'number' &&
    Number.isInteger(rec.totalChunks) &&
    rec.totalChunks > 0 &&
    typeof rec.totalBytes === 'number' &&
    Number.isInteger(rec.totalBytes) &&
    rec.totalBytes >= 0 &&
    rec.encoding === 'base64-utf8'
  ) {
    return {
      __tavernChunkedRequest: true,
      requestChunkId: rec.requestChunkId,
      totalChunks: rec.totalChunks,
      totalBytes: rec.totalBytes,
      encoding: 'base64-utf8',
    };
  }
  return null;
}

export function splitParamsIntoRequestChunks(
  params: Record<string, unknown>,
  opts?: { thresholdBytes?: number; chunkRawBytes?: number },
): { envelope: ChunkedRequestEnvelope; chunks: RequestChunkWriteParams[] } | null {
  if (isChunkedRequestEnvelope(params)) {
    return null;
  }
  const thresholdBytes = Math.max(1, opts?.thresholdBytes ?? MCP_REQUEST_CHUNK_THRESHOLD_BYTES);
  const raw = Math.max(3, opts?.chunkRawBytes ?? MCP_REQUEST_CHUNK_RAW_BYTES);
  // Align raw slice length to a multiple of 3 so every base64 chunk is standalone and <= 320 KiB.
  const chunkRawBytes = raw - (raw % 3) || 3;

  const serialized = JSON.stringify(params ?? {});
  const rawBytes = textEncoder.encode(serialized);
  if (rawBytes.byteLength <= thresholdBytes) {
    return null;
  }

  const now = Date.now();
  const requestChunkId = `req_${now.toString(36)}_${(++requestChunkSeq).toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const rawSlices: string[] = [];
  for (let offset = 0; offset < rawBytes.byteLength; offset += chunkRawBytes) {
    const slice = rawBytes.subarray(offset, Math.min(offset + chunkRawBytes, rawBytes.byteLength));
    rawSlices.push(encodeBase64(slice));
  }

  const totalChunks = rawSlices.length;
  const totalBytes = rawBytes.byteLength;
  const chunks: RequestChunkWriteParams[] = rawSlices.map((data, index) => ({
    requestChunkId,
    index,
    totalChunks,
    totalBytes,
    data,
  }));

  const envelope: ChunkedRequestEnvelope = {
    __tavernChunkedRequest: true,
    requestChunkId,
    totalChunks,
    totalBytes,
    encoding: 'base64-utf8',
  };

  return { envelope, chunks };
}

interface StoredChunkedRequest {
  totalChunks: number;
  totalBytes: number;
  parts: Array<Uint8Array | undefined>;
  receivedCount: number;
  receivedBytes: number;
  updatedAt: number;
}

export class McpRequestReassembler {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly store = new Map<string, StoredChunkedRequest>();

  constructor(opts?: { ttlMs?: number; maxEntries?: number }) {
    this.ttlMs = Math.max(1000, opts?.ttlMs ?? MCP_REQUEST_CHUNK_TTL_MS);
    this.maxEntries = Math.max(1, opts?.maxEntries ?? MCP_REQUEST_CHUNK_MAX_ENTRIES);
  }

  private pruneExpired(now = Date.now()): void {
    for (const [id, entry] of this.store) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.store.delete(id);
      }
    }
  }

  public writeChunk(part: RequestChunkWriteParams): { received: number; complete: boolean } {
    if (!part || typeof part.requestChunkId !== 'string' || !part.requestChunkId.trim()) {
      throw new Error('无效的 requestChunkId');
    }
    if (!Number.isInteger(part.totalChunks) || part.totalChunks <= 0) {
      throw new Error(`无效的请求分片总数: ${part.totalChunks}`);
    }
    if (!Number.isInteger(part.totalBytes) || part.totalBytes < 0) {
      throw new Error(`无效的请求总字节数: ${part.totalBytes}`);
    }
    if (!Number.isInteger(part.index) || part.index < 0 || part.index >= part.totalChunks) {
      throw new Error(`请求分片索引越界: ${part.index} / ${part.totalChunks}`);
    }
    if (typeof part.data !== 'string') {
      throw new Error('请求分片 data 必须为 base64 字符串');
    }

    const now = Date.now();
    this.pruneExpired(now);

    const decoded = decodeBase64(part.data);
    let entry = this.store.get(part.requestChunkId);

    if (!entry) {
      if (decoded.byteLength > part.totalBytes) {
        throw new Error(`请求分片字节超出声明总长度 (${decoded.byteLength} > ${part.totalBytes})`);
      }
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
      }
      entry = {
        totalChunks: part.totalChunks,
        totalBytes: part.totalBytes,
        parts: new Array<Uint8Array | undefined>(part.totalChunks),
        receivedCount: 0,
        receivedBytes: 0,
        updatedAt: now,
      };
      this.store.set(part.requestChunkId, entry);
    } else {
      if (entry.totalChunks !== part.totalChunks || entry.totalBytes !== part.totalBytes) {
        throw new Error('请求分片元数据不一致');
      }
      const existing = entry.parts[part.index];
      if (existing) {
        entry.receivedBytes -= existing.byteLength;
        entry.receivedCount -= 1;
      }
      if (entry.receivedBytes + decoded.byteLength > entry.totalBytes) {
        throw new Error(
          `请求分片累计字节超出声明总长度 (${entry.receivedBytes + decoded.byteLength} > ${entry.totalBytes})`,
        );
      }
      // Refresh LRU order so an actively uploading multi-chunk request is not evicted first.
      this.store.delete(part.requestChunkId);
      this.store.set(part.requestChunkId, entry);
    }

    entry.parts[part.index] = decoded;
    entry.receivedCount += 1;
    entry.receivedBytes += decoded.byteLength;
    entry.updatedAt = now;

    if (entry.receivedCount === entry.totalChunks && entry.receivedBytes !== entry.totalBytes) {
      this.store.delete(part.requestChunkId);
      throw new Error(`请求分片总字节数不匹配 (${entry.receivedBytes} !== ${entry.totalBytes})`);
    }

    return {
      received: entry.receivedCount,
      complete: entry.receivedCount === entry.totalChunks,
    };
  }

  public consumeReassembled<T = Record<string, unknown>>(envelope: ChunkedRequestEnvelope): T {
    const now = Date.now();
    this.pruneExpired(now);

    const valid = isChunkedRequestEnvelope(envelope);
    if (!valid) {
      throw new Error('无效的分片请求信封');
    }

    const entry = this.store.get(valid.requestChunkId);
    if (!entry) {
      throw new Error(`分片请求不存在或已过期: ${valid.requestChunkId}`);
    }
    if (entry.totalChunks !== valid.totalChunks || entry.totalBytes !== valid.totalBytes) {
      this.store.delete(valid.requestChunkId);
      throw new Error('分片请求信封与已写入分片元数据不一致');
    }
    if (entry.receivedCount !== entry.totalChunks) {
      throw new Error(`分片请求尚未完整写入 (${entry.receivedCount}/${entry.totalChunks})`);
    }

    const combined = new Uint8Array(entry.totalBytes);
    let offset = 0;
    for (let i = 0; i < entry.totalChunks; i++) {
      const part = entry.parts[i];
      if (!part) {
        throw new Error(`缺少请求分片 ${i}/${entry.totalChunks}`);
      }
      if (offset + part.byteLength > entry.totalBytes) {
        this.store.delete(valid.requestChunkId);
        throw new Error(`请求分片总长度超出声明字节数 (${offset + part.byteLength} > ${entry.totalBytes})`);
      }
      combined.set(part, offset);
      offset += part.byteLength;
    }
    if (offset !== entry.totalBytes) {
      this.store.delete(valid.requestChunkId);
      throw new Error(`请求分片总长度与声明字节数不一致 (${offset} !== ${entry.totalBytes})`);
    }

    let parsed: T;
    try {
      const jsonText = textDecoder.decode(combined);
      parsed = JSON.parse(jsonText) as T;
    } finally {
      this.store.delete(valid.requestChunkId);
    }
    return parsed;
  }

  public get activeEntryCount(): number {
    return this.store.size;
  }
}

export const BOOTSTRAP_STORY_TURNS_MAX_COUNT = 200;
export const BOOTSTRAP_STORY_TURNS_MAX_BYTES = 900 * 1024;

export function sliceBootstrapStoryTurns<
  T extends { turnId: string; statData?: unknown; mvuCommands?: unknown },
>(
  storyTurns: T[],
  maxTurns = BOOTSTRAP_STORY_TURNS_MAX_COUNT,
  maxBytes = BOOTSTRAP_STORY_TURNS_MAX_BYTES,
): {
  keptTurns: Array<Omit<T, 'statData' | 'mvuCommands'> & { mvuCommands?: T['mvuCommands'] }>;
  earlierTurns: T[];
} {
  if (storyTurns.length === 0) {
    return { keptTurns: [], earlierTurns: [] };
  }
  const latestTurnId = storyTurns[storyTurns.length - 1]?.turnId;
  const startFloor = Math.max(0, storyTurns.length - Math.max(1, maxTurns));
  const keptRev: Array<Omit<T, 'statData' | 'mvuCommands'> & { mvuCommands?: T['mvuCommands'] }> = [];
  let usedBytes = 0;

  for (let i = storyTurns.length - 1; i >= startFloor; i--) {
    const { statData: _omitStat, mvuCommands, ...slimTurn } = storyTurns[i];
    const entry =
      mvuCommands && slimTurn.turnId === latestTurnId
        ? { ...slimTurn, mvuCommands }
        : slimTurn;
    const entryBytes = textEncoder.encode(JSON.stringify(entry)).byteLength + 1;
    if (keptRev.length > 0 && usedBytes + entryBytes > maxBytes) {
      break;
    }
    keptRev.push(entry);
    usedBytes += entryBytes;
  }

  keptRev.reverse();
  const keptStartIdx = storyTurns.length - keptRev.length;
  return {
    keptTurns: keptRev,
    earlierTurns: storyTurns.slice(0, keptStartIdx),
  };
}
