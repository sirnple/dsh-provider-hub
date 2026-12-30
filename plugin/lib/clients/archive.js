import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdir, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createGunzip, createInflateRaw, gunzipSync, inflateRawSync } from "node:zlib";
import { AgentClientError, fail, isPathInside } from "./catalog.js";
const MAX_ARCHIVE_EXTRACTED_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 2e4;
const MAX_ARCHIVE_METADATA_BYTES = 4 * 1024 * 1024;
function normalizeArchiveEntryName(name) {
  if (typeof name !== "string" || name.length === 0) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "\u5F52\u6863\u5305\u542B\u7A7A\u6761\u76EE\u540D\u3002");
  if (name.includes("\0")) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u540D\u5305\u542B NUL \u5B57\u8282\uFF1A${JSON.stringify(name)}`);
  const raw = name.replace(/\\/g, "/");
  if (raw.startsWith("/")) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u4F7F\u7528\u7EDD\u5BF9\u8DEF\u5F84\uFF1A${name}`);
  if (/^[A-Za-z]:/.test(raw)) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u5305\u542B\u9A71\u52A8\u5668\u524D\u7F00\uFF1A${name}`);
  const segments = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u5305\u542B\u8DEF\u5F84\u7A7F\u8D8A\uFF08..\uFF09\uFF1A${name}`);
    if (part.includes(":")) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u5305\u542B\u975E\u6CD5\u5192\u53F7\uFF1A${name}`);
    segments.push(part);
  }
  return segments.join("/");
}
function validateArchiveEntryNames(names) {
  if (!Array.isArray(names)) throw fail(400, "INVALID_ARCHIVE", "\u5F52\u6863\u6761\u76EE\u5217\u8868\u65E0\u6548\u3002");
  return names.map((name) => normalizeArchiveEntryName(typeof name === "string" ? name : name?.name));
}
function resolveWithin(baseDir, relativeName) {
  const normalized = normalizeArchiveEntryName(relativeName);
  if (normalized.length === 0) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u6307\u5411\u6839\u76EE\u5F55\uFF1A${relativeName}`);
  const base = resolve(baseDir);
  const target = resolve(base, normalized);
  if (!isPathInside(base, target)) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u9003\u9038\u51FA\u76EE\u6807\u76EE\u5F55\uFF1A${relativeName}`);
  return target;
}
const ZIP_EOCD_SIGNATURE = 101010256;
const ZIP64_EOCD_SIGNATURE = 101075792;
const ZIP64_LOCATOR_SIGNATURE = 117853008;
const ZIP_CENTRAL_SIGNATURE = 33639248;
const ZIP_LOCAL_SIGNATURE = 67324752;
function parseZipArchiveEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw fail(400, "INVALID_ARCHIVE", "ZIP \u5F52\u6863\u8FC7\u77ED\u6216\u5DF2\u635F\u574F\u3002");
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw fail(400, "INVALID_ARCHIVE", "ZIP \u5F52\u6863\u7F3A\u5C11\u4E2D\u592E\u76EE\u5F55\u7ED3\u675F\u8BB0\u5F55\uFF08EOCD\uFF09\u3002");
  let total = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 65535 || cdSize === 4294967295 || cdOffset === 4294967295) {
    const locator = eocd - 20;
    if (locator < 0 || buf.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP64 \u5F52\u6863\u7F3A\u5C11\u6709\u6548\u7684 EOCD \u5B9A\u4F4D\u5668\u3002");
    const zip64Eocd = Number(buf.readBigUInt64LE(locator + 8));
    if (zip64Eocd + 56 > buf.length || buf.readUInt32LE(zip64Eocd) !== ZIP64_EOCD_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP64 EOCD \u8BB0\u5F55\u635F\u574F\u3002");
    total = Number(buf.readBigUInt64LE(zip64Eocd + 32));
    cdSize = Number(buf.readBigUInt64LE(zip64Eocd + 40));
    cdOffset = Number(buf.readBigUInt64LE(zip64Eocd + 48));
  }
  if (total > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `ZIP \u5F52\u6863\u6761\u76EE\u6570 ${total} \u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
  if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > buf.length) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u8D8A\u754C\u3002");
  const entries = [];
  let totalUncompressed = 0;
  let pointer = cdOffset;
  for (let index = 0; index < total; index += 1) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== ZIP_CENTRAL_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u6761\u76EE\u635F\u574F\u3002");
    const flags = buf.readUInt16LE(pointer + 8);
    const method = buf.readUInt16LE(pointer + 10);
    let compressedSize = buf.readUInt32LE(pointer + 20);
    let uncompressedSize = buf.readUInt32LE(pointer + 24);
    const nameLen = buf.readUInt16LE(pointer + 28);
    const extraLen = buf.readUInt16LE(pointer + 30);
    const commentLen = buf.readUInt16LE(pointer + 32);
    const externalAttrs = buf.readUInt32LE(pointer + 38);
    let localOffset = buf.readUInt32LE(pointer + 42);
    const rawName = buf.subarray(pointer + 46, pointer + 46 + nameLen).toString("utf8");
    if (compressedSize === 4294967295 || uncompressedSize === 4294967295 || localOffset === 4294967295 || buf.readUInt16LE(pointer + 34) === 65535) {
      const extraStart = pointer + 46 + nameLen;
      const extraEnd = extraStart + extraLen;
      let cursor = extraStart;
      let zip64Found = false;
      while (cursor + 4 <= extraEnd) {
        const headerId = buf.readUInt16LE(cursor);
        const dataSize = buf.readUInt16LE(cursor + 2);
        const dataStart2 = cursor + 4;
        if (dataStart2 + dataSize > extraEnd) break;
        if (headerId === 1) {
          let field = dataStart2;
          const readField = () => {
            if (field + 8 > dataStart2 + dataSize) throw fail(400, "INVALID_ARCHIVE", `ZIP64 \u6269\u5C55\u5B57\u6BB5\u4E0D\u5B8C\u6574\uFF1A${rawName}`);
            const value = Number(buf.readBigUInt64LE(field));
            field += 8;
            return value;
          };
          if (uncompressedSize === 4294967295) uncompressedSize = readField();
          if (compressedSize === 4294967295) compressedSize = readField();
          if (localOffset === 4294967295) localOffset = readField();
          zip64Found = true;
          break;
        }
        cursor = dataStart2 + dataSize;
      }
      if (!zip64Found) throw fail(400, "INVALID_ARCHIVE", `ZIP64 \u6761\u76EE\u7F3A\u5C11 0x0001 \u6269\u5C55\u5B57\u6BB5\uFF1A${rawName}`);
    }
    pointer += 46 + nameLen + extraLen + commentLen;
    const normalized = normalizeArchiveEntryName(rawName);
    if ((flags & 1) !== 0) throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u52A0\u5BC6\u7684 ZIP \u6761\u76EE\uFF1A${rawName}`);
    const unixMode = externalAttrs >>> 16 & 65535;
    const fileType = unixMode & 61440;
    if (fileType === 40960) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${rawName}" \u662F\u7B26\u53F7\u94FE\u63A5\uFF0C\u62D2\u7EDD\u89E3\u538B\u3002`);
    if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(uncompressedSize) || !Number.isSafeInteger(localOffset) || localOffset < 0) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u5927\u5C0F\u65E0\u6548\uFF1A${rawName}`);
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", `ZIP \u672C\u5730\u6587\u4EF6\u5934\u635F\u574F\uFF1A${rawName}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u6570\u636E\u8D8A\u754C\uFF1A${rawName}`);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "ZIP \u5F52\u6863\u89E3\u538B\u540E\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650\u3002");
    const isDirectory = rawName.endsWith("/") || rawName.endsWith("\\") || fileType === 16384;
    if (isDirectory || normalized.length === 0) {
      entries.push({ name: normalized, rawName, type: "dir", mode: unixMode & 511, data: Buffer.alloc(0) });
      continue;
    }
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) {
      try {
        data = inflateRawSync(compressed);
      } catch (error) {
        throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u89E3\u538B\u5931\u8D25 ${rawName}\uFF1A${error.message}`);
      }
    } else throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u7684 ZIP \u538B\u7F29\u65B9\u6CD5 ${method}\uFF1A${rawName}`);
    if (data.length !== uncompressedSize) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u5927\u5C0F\u4E0E\u76EE\u5F55\u58F0\u660E\u4E0D\u4E00\u81F4\uFF1A${rawName}`);
    entries.push({ name: normalized, rawName, type: "file", mode: unixMode & 511, data });
  }
  return entries;
}
function tarString(buf, start, length) {
  let end = start;
  const limit = Math.min(buf.length, start + length);
  while (end < limit && buf[end] !== 0) end += 1;
  return buf.subarray(start, end).toString("utf8");
}
function parseTarNumber(block) {
  if ((block[0] & 128) !== 0) {
    let value = block[0] & 127;
    for (let i = 1; i < block.length; i += 1) value = value * 256 + block[i];
    return value;
  }
  const text = block.toString("ascii").replace(/\0.*$/s, "").trim();
  if (text.length === 0) return 0;
  const parsed = Number.parseInt(text, 8);
  if (!Number.isFinite(parsed) || parsed < 0) throw fail(400, "INVALID_ARCHIVE", "tar \u5934\u90E8\u5305\u542B\u65E0\u6548\u7684\u516B\u8FDB\u5236\u6570\u503C\u3002");
  return parsed;
}
function parsePaxRecords(data) {
  const records = {};
  const text = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let offset = 0;
  while (offset < text.length) {
    const space = text.indexOf(32, offset);
    if (space === -1) break;
    const length = Number.parseInt(text.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > text.length) break;
    let record = text.subarray(space + 1, offset + length).toString("utf8");
    if (record.endsWith("\n")) record = record.slice(0, -1);
    const eq = record.indexOf("=");
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return records;
}
function parseTarGzArchiveEntries(buffer) {
  let tar;
  try {
    tar = gunzipSync(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
  } catch (error) {
    throw fail(400, "INVALID_ARCHIVE", `tar.gz \u89E3\u538B\u5931\u8D25\uFF1A${error.message}`);
  }
  const entries = [];
  let offset = 0;
  let paxPath;
  let nextLongName;
  let paxGlobal = {};
  let totalBytes = 0;
  let entriesCount = 0;
  let extensionCount = 0;
  let sawEndMarker = false;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      sawEndMarker = true;
      break;
    }
    const nameField = tarString(header, 0, 100);
    const mode = parseTarNumber(header.subarray(100, 108));
    const size = parseTarNumber(header.subarray(124, 136));
    const typeByte = header[156];
    const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    if (typeflag === "L" || typeflag === "K" || typeflag === "x" || typeflag === "X" || typeflag === "g") {
      extensionCount += 1;
      if (extensionCount > MAX_ARCHIVE_ENTRIES * 2) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `tar \u6269\u5C55\u5934\u6570\u91CF\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES * 2}\u3002`);
    }
    const prefix = tarString(header, 345, 155);
    const dataStart = offset + 512;
    if (size < 0 || dataStart + size > tar.length) throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u6570\u636E\u8D8A\u754C\u3002");
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (typeflag === "L") {
      nextLongName = data.toString("utf8").replace(/\0+$/s, "");
      continue;
    }
    if (typeflag === "K") {
      continue;
    }
    if (typeflag === "x" || typeflag === "X") {
      const pax = parsePaxRecords(data);
      if (typeof pax.path === "string") paxPath = pax.path;
      if (typeof pax.linkpath === "string") {
        nextLongName = void 0;
      }
      continue;
    }
    if (typeflag === "g") {
      paxGlobal = { ...paxGlobal, ...parsePaxRecords(data) };
      continue;
    }
    let fullName = nameField;
    if (prefix.length > 0) fullName = `${prefix.replace(/\/+$/u, "")}/${nameField}`;
    if (nextLongName !== void 0) {
      fullName = nextLongName;
      nextLongName = void 0;
    }
    if (paxPath !== void 0) {
      fullName = paxPath;
      paxPath = void 0;
    } else if (typeof paxGlobal.path === "string" && fullName.length === 0) fullName = paxGlobal.path;
    if (fullName.length === 0) throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u7F3A\u5C11\u540D\u79F0\u3002");
    if (typeflag === "2" || typeflag === "1") throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${fullName}" \u662F${typeflag === "2" ? "\u7B26\u53F7\u94FE\u63A5" : "\u786C\u94FE\u63A5"}\uFF0C\u62D2\u7EDD\u89E3\u538B\u3002`);
    const normalized = normalizeArchiveEntryName(fullName);
    if (typeflag === "5" || normalized.length === 0) {
      entriesCount += 1;
      if (entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u6570\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
      entries.push({ name: normalized, rawName: fullName, type: "dir", mode: mode & 511, data: Buffer.alloc(0) });
      continue;
    }
    if (typeflag !== "0" && typeflag !== "7") throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${fullName}" \u7684\u7C7B\u578B "${typeflag}" \u4E0D\u53D7\u652F\u6301\uFF08\u4EC5\u5141\u8BB8\u5E38\u89C4\u6587\u4EF6\u4E0E\u76EE\u5F55\uFF09\u3002`);
    totalBytes += size;
    if (totalBytes > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "tar.gz \u89E3\u538B\u540E\u603B\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650\u3002");
    entriesCount += 1;
    if (entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u6570\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
    entries.push({ name: normalized, rawName: fullName, type: "file", mode: mode & 511, data });
  }
  if (!sawEndMarker && offset < tar.length) {
    const remainder = tar.subarray(offset);
    if (remainder.some((byte) => byte !== 0)) throw fail(400, "INVALID_ARCHIVE", `tar \u5F52\u6863\u5728\u504F\u79FB ${offset} \u5904\u5305\u542B\u622A\u65AD\u7684\u5934\u90E8\uFF08${remainder.length} \u5B57\u8282\uFF09\u3002`);
  }
  return entries;
}
function extractArchiveSafely({ archivePath, destinationDir, kind } = {}) {
  if (kind !== "zip" && kind !== "tar.gz") throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u7684\u5F52\u6863\u7C7B\u578B\uFF1A${String(kind)}`);
  if (typeof archivePath !== "string" || typeof destinationDir !== "string") throw fail(400, "INVALID_ARCHIVE", "\u7F3A\u5C11\u5F52\u6863\u8DEF\u5F84\u6216\u76EE\u6807\u76EE\u5F55\u3002");
  const buffer = readFileSync(archivePath);
  const entries = kind === "zip" ? parseZipArchiveEntries(buffer) : parseTarGzArchiveEntries(buffer);
  const base = resolve(destinationDir);
  mkdirSync(base, { recursive: true });
  const extracted = [];
  for (const entry of entries) {
    if (!entry.name) continue;
    const target = resolveWithin(base, entry.name);
    if (entry.type === "dir") {
      mkdirSync(target, { recursive: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    const requestedMode = typeof entry.mode === "number" && entry.mode > 0 ? entry.mode & 511 : 420;
    writeFileSync(target, entry.data, { mode: requestedMode | 384 });
    if ((requestedMode & 73) !== 0) {
      try {
        chmodSync(target, requestedMode | 384);
      } catch {
      }
    }
    extracted.push(entry.name);
  }
  return { extracted, count: entries.length };
}
async function* openGunzipStream(archivePath) {
  const source = createReadStream(archivePath);
  const gunzip = createGunzip();
  source.on("error", (error) => {
    gunzip.destroy(error);
  });
  source.pipe(gunzip);
  try {
    for await (const chunk of gunzip) yield chunk;
  } catch (error) {
    throw fail(400, "INVALID_ARCHIVE", `tar.gz \u89E3\u538B\u5931\u8D25\uFF1A${String(error?.message ?? error)}`);
  } finally {
    try {
      source.destroy();
    } catch {
    }
    try {
      gunzip.destroy();
    } catch {
    }
  }
}
class AsyncByteReader {
  iterator;
  current = Buffer.alloc(0);
  eof = false;
  constructor(stream) {
    this.iterator = stream[Symbol.asyncIterator]();
  }
  async pull() {
    if (this.eof) return false;
    const next = await this.iterator.next();
    if (next.done === true) {
      this.eof = true;
      return false;
    }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    if (chunk.length > 0) this.current = this.current.length === 0 ? chunk : Buffer.concat([this.current, chunk]);
    return true;
  }
  /** Ensure `n` buffered bytes are available (used for fixed-size headers). */
  async ensure(n) {
    while (this.current.length < n && !this.eof) await this.pull();
    return this.current.length >= n;
  }
  async read(n) {
    if (n <= 0) return Buffer.alloc(0);
    await this.ensure(n);
    const take = Math.min(n, this.current.length);
    const out = this.current.subarray(0, take);
    this.current = this.current.subarray(take);
    return out;
  }
  async skip(n) {
    let remaining = n;
    while (remaining > 0) {
      if (this.current.length === 0) {
        if (!await this.pull()) break;
        if (this.current.length === 0) continue;
      }
      const take = Math.min(remaining, this.current.length);
      this.current = this.current.subarray(take);
      remaining -= take;
    }
    return n - remaining;
  }
  /** Take at most `max` bytes without buffering more than one incoming chunk. */
  async take(max) {
    while (this.current.length === 0) {
      if (!await this.pull()) return null;
    }
    const take = Math.min(max, this.current.length);
    const out = this.current.subarray(0, take);
    this.current = this.current.subarray(take);
    return out;
  }
  async close() {
    try {
      await this.iterator.return?.();
    } catch {
    }
  }
}
const tarPadding = (size) => Math.ceil(size / 512) * 512 - size;
class TarGzStreamReader {
  reader;
  paxPath;
  nextLongName;
  paxGlobal = {};
  pending;
  pendingRemaining = 0;
  entriesCount = 0;
  extensionCount = 0;
  constructor(stream) {
    this.reader = new AsyncByteReader(stream);
  }
  async readMetaData(size) {
    if (size > MAX_ARCHIVE_METADATA_BYTES) throw fail(400, "INVALID_ARCHIVE", "tar \u5143\u6570\u636E\u6761\u76EE\u8FC7\u5927\u3002");
    const data = await this.reader.read(size);
    if (data.length !== size) throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u6570\u636E\u8D8A\u754C\u3002");
    await this.reader.skip(tarPadding(size));
    return data;
  }
  /** Skip the pending regular-file payload (used by the validation pass). */
  async skipData() {
    const remaining = this.pendingRemaining;
    const skipped = await this.reader.skip(remaining);
    if (skipped !== remaining) {
      this.pending = void 0;
      this.pendingRemaining = 0;
      throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u6570\u636E\u8D8A\u754C\u3002");
    }
    await this.reader.skip(tarPadding(remaining));
    this.pending = void 0;
    this.pendingRemaining = 0;
  }
  /**
   * Discard everything up to the natural end of the gunzip stream. Called after
   * the tar end-of-archive marker so zlib still verifies the gzip CRC32/ISIZE
   * trailer instead of terminating early and hiding a truncated tail.
   */
  async drainRest() {
    while (await this.reader.take(64 * 1024) !== null) {
    }
  }
  /**
   * Read the next real entry. Metadata headers (GNU long name, pax) are folded
   * into the returned entry; any unconsumed previous payload is skipped.
   */
  async next() {
    if (this.pending !== void 0) await this.skipData();
    for (; ; ) {
      const header = await this.reader.read(512);
      if (header.length < 512) {
        if (header.length === 0) return null;
        if (header.every((byte) => byte === 0)) return null;
        throw fail(400, "INVALID_ARCHIVE", `tar \u5F52\u6863\u5305\u542B\u622A\u65AD\u7684\u5934\u90E8\uFF08${header.length} \u5B57\u8282\uFF09\u3002`);
      }
      if (header.every((byte) => byte === 0)) {
        await this.drainRest();
        return null;
      }
      const nameField = tarString(header, 0, 100);
      const mode = parseTarNumber(header.subarray(100, 108));
      const size = parseTarNumber(header.subarray(124, 136));
      const typeByte = header[156];
      const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
      const prefix = tarString(header, 345, 155);
      if (size < 0) throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u6570\u636E\u8D8A\u754C\u3002");
      if (typeflag === "L" || typeflag === "K" || typeflag === "x" || typeflag === "X" || typeflag === "g") {
        this.extensionCount += 1;
        if (this.extensionCount > MAX_ARCHIVE_ENTRIES * 2) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `tar \u6269\u5C55\u5934\u6570\u91CF\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES * 2}\u3002`);
        const data = await this.readMetaData(size);
        if (typeflag === "L") this.nextLongName = data.toString("utf8").replace(/\0+$/s, "");
        else if (typeflag === "K") {
        } else if (typeflag === "x" || typeflag === "X") {
          const pax = parsePaxRecords(data);
          if (typeof pax.path === "string") this.paxPath = pax.path;
          if (typeof pax.linkpath === "string") this.nextLongName = void 0;
        } else if (typeflag === "g") {
          this.paxGlobal = { ...this.paxGlobal, ...parsePaxRecords(data) };
        }
        continue;
      }
      let fullName = nameField;
      if (prefix.length > 0) fullName = `${prefix.replace(/\/+$/u, "")}/${nameField}`;
      if (this.nextLongName !== void 0) {
        fullName = this.nextLongName;
        this.nextLongName = void 0;
      }
      if (this.paxPath !== void 0) {
        fullName = this.paxPath;
        this.paxPath = void 0;
      } else if (typeof this.paxGlobal.path === "string" && fullName.length === 0) fullName = this.paxGlobal.path;
      if (fullName.length === 0) throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u7F3A\u5C11\u540D\u79F0\u3002");
      if (typeflag === "2" || typeflag === "1") throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${fullName}" \u662F${typeflag === "2" ? "\u7B26\u53F7\u94FE\u63A5" : "\u786C\u94FE\u63A5"}\uFF0C\u62D2\u7EDD\u89E3\u538B\u3002`);
      const normalized = normalizeArchiveEntryName(fullName);
      if (typeflag === "5" || normalized.length === 0) {
        this.entriesCount += 1;
        if (this.entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u6570\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
        await this.readMetaData(size);
        return { name: normalized, rawName: fullName, type: "dir", mode: mode & 511, size: 0 };
      }
      if (typeflag !== "0" && typeflag !== "7") throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${fullName}" \u7684\u7C7B\u578B "${typeflag}" \u4E0D\u53D7\u652F\u6301\uFF08\u4EC5\u5141\u8BB8\u5E38\u89C4\u6587\u4EF6\u4E0E\u76EE\u5F55\uFF09\u3002`);
      this.entriesCount += 1;
      if (this.entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE\u6570\u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
      this.pending = { name: normalized, rawName: fullName, type: "file", mode: mode & 511, size };
      this.pendingRemaining = size;
      return this.pending;
    }
  }
  /** Stream the pending payload chunk by chunk; returns bytes delivered. */
  async consumeData(onChunk) {
    if (this.pending === void 0) return 0;
    const declared = this.pendingRemaining;
    let remaining = declared;
    let total = 0;
    while (remaining > 0) {
      const chunk = await this.reader.take(Math.min(remaining, 64 * 1024));
      if (chunk === null) {
        this.pending = void 0;
        this.pendingRemaining = 0;
        throw fail(400, "INVALID_ARCHIVE", "tar \u6761\u76EE\u6570\u636E\u8D8A\u754C\u3002");
      }
      remaining -= chunk.length;
      total += chunk.length;
      await onChunk(chunk);
    }
    await this.reader.skip(tarPadding(declared));
    this.pending = void 0;
    this.pendingRemaining = 0;
    return total;
  }
  async close() {
    await this.reader.close();
  }
}
async function validateTarGzStream(archivePath) {
  const reader = new TarGzStreamReader(openGunzipStream(archivePath));
  const entries = [];
  let totalBytes = 0;
  try {
    for (; ; ) {
      const entry = await reader.next();
      if (entry === null) break;
      if (entry.type === "dir") {
        entries.push(entry);
        continue;
      }
      totalBytes += entry.size;
      if (totalBytes > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "tar.gz \u89E3\u538B\u540E\u603B\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650\u3002");
      entries.push(entry);
    }
  } finally {
    await reader.close();
  }
  return entries;
}
async function extractTarGzStream(archivePath, base) {
  const reader = new TarGzStreamReader(openGunzipStream(archivePath));
  const extracted = [];
  let count = 0;
  try {
    for (; ; ) {
      const entry = await reader.next();
      if (entry === null) break;
      count += 1;
      if (entry.type === "dir") {
        if (entry.name.length > 0) await mkdir(resolveWithin(base, entry.name), { recursive: true });
        continue;
      }
      const target = resolveWithin(base, entry.name);
      await mkdir(dirname(target), { recursive: true });
      const requestedMode = entry.mode > 0 ? entry.mode & 511 : 420;
      const handle = await open(target, "w", requestedMode | 384);
      try {
        await reader.consumeData(async (chunk) => {
          await handle.write(chunk);
        });
      } finally {
        await handle.close().catch(() => {
        });
      }
      if ((requestedMode & 73) !== 0) {
        try {
          await chmod(target, requestedMode | 384);
        } catch {
        }
      }
      extracted.push(entry.name);
    }
  } finally {
    await reader.close();
  }
  return { extracted, count };
}
async function readFully(fh, position, length) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await fh.read(buffer, offset, length - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset === length ? buffer : buffer.subarray(0, offset);
}
async function readZipDirectoryStream(archivePath) {
  const fh = await open(archivePath, "r");
  try {
    const fileSize = (await fh.stat()).size;
    if (fileSize < 22) throw fail(400, "INVALID_ARCHIVE", "ZIP \u5F52\u6863\u8FC7\u77ED\u6216\u5DF2\u635F\u574F\u3002");
    const tailLength = Math.min(fileSize, 22 + 65535);
    const tailStart = fileSize - tailLength;
    const tail = await readFully(fh, tailStart, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw fail(400, "INVALID_ARCHIVE", "ZIP \u5F52\u6863\u7F3A\u5C11\u4E2D\u592E\u76EE\u5F55\u7ED3\u675F\u8BB0\u5F55\uFF08EOCD\uFF09\u3002");
    let total = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 65535 || cdSize === 4294967295 || cdOffset === 4294967295) {
      const locatorPos = tailStart + eocd - 20;
      if (locatorPos < 0) throw fail(400, "INVALID_ARCHIVE", "ZIP64 \u5F52\u6863\u7F3A\u5C11\u6709\u6548\u7684 EOCD \u5B9A\u4F4D\u5668\u3002");
      const locator = await readFully(fh, locatorPos, 20);
      if (locator.length < 20 || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP64 \u5F52\u6863\u7F3A\u5C11\u6709\u6548\u7684 EOCD \u5B9A\u4F4D\u5668\u3002");
      const zip64Eocd = Number(locator.readBigUInt64LE(8));
      if (!Number.isSafeInteger(zip64Eocd) || zip64Eocd + 56 > fileSize) throw fail(400, "INVALID_ARCHIVE", "ZIP64 EOCD \u8BB0\u5F55\u635F\u574F\u3002");
      const record = await readFully(fh, zip64Eocd, 56);
      if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP64 EOCD \u8BB0\u5F55\u635F\u574F\u3002");
      total = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    if (total > MAX_ARCHIVE_ENTRIES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `ZIP \u5F52\u6863\u6761\u76EE\u6570 ${total} \u8D85\u8FC7\u4E0A\u9650 ${MAX_ARCHIVE_ENTRIES}\u3002`);
    if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u8D8A\u754C\u3002");
    const entries = [];
    let totalUncompressed = 0;
    let pointer = cdOffset;
    for (let index = 0; index < total; index += 1) {
      if (pointer + 46 > fileSize) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u6761\u76EE\u635F\u574F\u3002");
      const fixed = await readFully(fh, pointer, 46);
      if (fixed.length < 46 || fixed.readUInt32LE(0) !== ZIP_CENTRAL_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u6761\u76EE\u635F\u574F\u3002");
      const flags = fixed.readUInt16LE(8);
      const method = fixed.readUInt16LE(10);
      let compressedSize = fixed.readUInt32LE(20);
      let uncompressedSize = fixed.readUInt32LE(24);
      const nameLen = fixed.readUInt16LE(28);
      const extraLen = fixed.readUInt16LE(30);
      const commentLen = fixed.readUInt16LE(32);
      const externalAttrs = fixed.readUInt32LE(38);
      let localOffset = fixed.readUInt32LE(42);
      if (pointer + 46 + nameLen + extraLen + commentLen > fileSize) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u6761\u76EE\u635F\u574F\u3002");
      const nameBytes = await readFully(fh, pointer + 46, nameLen);
      if (nameBytes.length < nameLen) throw fail(400, "INVALID_ARCHIVE", "ZIP \u4E2D\u592E\u76EE\u5F55\u6761\u76EE\u635F\u574F\u3002");
      const rawName = nameBytes.toString("utf8");
      if (compressedSize === 4294967295 || uncompressedSize === 4294967295 || localOffset === 4294967295 || fixed.readUInt16LE(34) === 65535) {
        const extra = await readFully(fh, pointer + 46 + nameLen, extraLen);
        let cursor = 0;
        let zip64Found = false;
        while (cursor + 4 <= extra.length) {
          const headerId = extra.readUInt16LE(cursor);
          const dataSize = extra.readUInt16LE(cursor + 2);
          const dataStart2 = cursor + 4;
          if (dataStart2 + dataSize > extra.length) break;
          if (headerId === 1) {
            let field = dataStart2;
            const readField = () => {
              if (field + 8 > dataStart2 + dataSize) throw fail(400, "INVALID_ARCHIVE", `ZIP64 \u6269\u5C55\u5B57\u6BB5\u4E0D\u5B8C\u6574\uFF1A${rawName}`);
              const value = Number(extra.readBigUInt64LE(field));
              field += 8;
              return value;
            };
            if (uncompressedSize === 4294967295) uncompressedSize = readField();
            if (compressedSize === 4294967295) compressedSize = readField();
            if (localOffset === 4294967295) localOffset = readField();
            zip64Found = true;
            break;
          }
          cursor = dataStart2 + dataSize;
        }
        if (!zip64Found) throw fail(400, "INVALID_ARCHIVE", `ZIP64 \u6761\u76EE\u7F3A\u5C11 0x0001 \u6269\u5C55\u5B57\u6BB5\uFF1A${rawName}`);
      }
      pointer += 46 + nameLen + extraLen + commentLen;
      const normalized = normalizeArchiveEntryName(rawName);
      if ((flags & 1) !== 0) throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u52A0\u5BC6\u7684 ZIP \u6761\u76EE\uFF1A${rawName}`);
      const unixMode = externalAttrs >>> 16 & 65535;
      const fileType = unixMode & 61440;
      if (fileType === 40960) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5F52\u6863\u6761\u76EE "${rawName}" \u662F\u7B26\u53F7\u94FE\u63A5\uFF0C\u62D2\u7EDD\u89E3\u538B\u3002`);
      if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(uncompressedSize) || !Number.isSafeInteger(localOffset) || localOffset < 0) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u5927\u5C0F\u65E0\u6548\uFF1A${rawName}`);
      if (localOffset + 30 > fileSize) throw fail(400, "INVALID_ARCHIVE", `ZIP \u672C\u5730\u6587\u4EF6\u5934\u635F\u574F\uFF1A${rawName}`);
      const local = await readFully(fh, localOffset, 30);
      if (local.length < 30 || local.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) throw fail(400, "INVALID_ARCHIVE", `ZIP \u672C\u5730\u6587\u4EF6\u5934\u635F\u574F\uFF1A${rawName}`);
      const localNameLen = local.readUInt16LE(26);
      const localExtraLen = local.readUInt16LE(28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      if (dataStart + compressedSize > fileSize) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u6570\u636E\u8D8A\u754C\uFF1A${rawName}`);
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "ZIP \u5F52\u6863\u89E3\u538B\u540E\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650\u3002");
      const isDirectory = rawName.endsWith("/") || rawName.endsWith("\\") || fileType === 16384;
      if (isDirectory || normalized.length === 0) {
        entries.push({ name: normalized, rawName, type: "dir", mode: unixMode & 511, method, compressedSize: 0, uncompressedSize: 0, dataStart });
        continue;
      }
      if (method !== 0 && method !== 8) throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u7684 ZIP \u538B\u7F29\u65B9\u6CD5 ${method}\uFF1A${rawName}`);
      entries.push({ name: normalized, rawName, type: "file", mode: unixMode & 511, method, compressedSize, uncompressedSize, dataStart });
    }
    return entries;
  } finally {
    await fh.close();
  }
}
async function extractZipStream(archivePath, base, entries) {
  const extracted = [];
  let totalWritten = 0;
  for (const entry of entries) {
    if (!entry.name) continue;
    const target = resolveWithin(base, entry.name);
    if (entry.type === "dir") {
      await mkdir(target, { recursive: true });
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    const requestedMode = entry.mode > 0 ? entry.mode & 511 : 420;
    const handle = await open(target, "w", requestedMode | 384);
    let actual = 0;
    const writeChunk = async (chunk) => {
      actual += chunk.length;
      totalWritten += chunk.length;
      if (actual > entry.uncompressedSize) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u5927\u5C0F\u4E0E\u76EE\u5F55\u58F0\u660E\u4E0D\u4E00\u81F4\uFF1A${entry.rawName}`);
      if (totalWritten > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "ZIP \u5F52\u6863\u89E3\u538B\u540E\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650\u3002");
      await handle.write(chunk);
    };
    try {
      const raw = entry.compressedSize === 0 ? null : createReadStream(archivePath, { start: entry.dataStart, end: entry.dataStart + entry.compressedSize - 1 });
      if (entry.method === 0) {
        try {
          if (raw !== null) {
            for await (const chunk of raw) await writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        } catch (error) {
          if (error instanceof AgentClientError) throw error;
          throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u89E3\u538B\u5931\u8D25 ${entry.rawName}\uFF1A${String(error?.message ?? error)}`);
        }
      } else {
        const inflater = createInflateRaw();
        if (raw !== null) {
          raw.on("error", (error) => {
            inflater.destroy(error);
          });
          raw.pipe(inflater);
        } else {
          inflater.end();
        }
        try {
          for await (const chunk of inflater) await writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        } catch (error) {
          if (error instanceof AgentClientError) throw error;
          throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u89E3\u538B\u5931\u8D25 ${entry.rawName}\uFF1A${String(error?.message ?? error)}`);
        } finally {
          try {
            raw?.destroy();
          } catch {
          }
        }
      }
    } finally {
      await handle.close().catch(() => {
      });
    }
    if (actual !== entry.uncompressedSize) throw fail(400, "INVALID_ARCHIVE", `ZIP \u6761\u76EE\u5927\u5C0F\u4E0E\u76EE\u5F55\u58F0\u660E\u4E0D\u4E00\u81F4\uFF1A${entry.rawName}`);
    if ((requestedMode & 73) !== 0) {
      try {
        await chmod(target, requestedMode | 384);
      } catch {
      }
    }
    extracted.push(entry.name);
  }
  return { extracted, count: entries.length };
}
async function extractArchiveSafelyAsync({ archivePath, destinationDir, kind } = {}) {
  if (kind !== "zip" && kind !== "tar.gz") throw fail(400, "UNSUPPORTED_ARCHIVE", `\u4E0D\u652F\u6301\u7684\u5F52\u6863\u7C7B\u578B\uFF1A${String(kind)}`);
  if (typeof archivePath !== "string" || typeof destinationDir !== "string") throw fail(400, "INVALID_ARCHIVE", "\u7F3A\u5C11\u5F52\u6863\u8DEF\u5F84\u6216\u76EE\u6807\u76EE\u5F55\u3002");
  const base = resolve(destinationDir);
  let zipEntries;
  if (kind === "zip") {
    zipEntries = await readZipDirectoryStream(archivePath);
  } else {
    await validateTarGzStream(archivePath);
  }
  const destinationExisted = existsSync(base);
  try {
    await mkdir(base, { recursive: true });
    return zipEntries !== void 0 ? await extractZipStream(archivePath, base, zipEntries) : await extractTarGzStream(archivePath, base);
  } catch (error) {
    if (!destinationExisted) {
      try {
        rmSync(base, { recursive: true, force: true });
      } catch {
      }
    }
    throw error;
  }
}
export {
  extractArchiveSafely,
  extractArchiveSafelyAsync,
  normalizeArchiveEntryName,
  parseTarGzArchiveEntries,
  parseZipArchiveEntries,
  resolveWithin,
  validateArchiveEntryNames
};
