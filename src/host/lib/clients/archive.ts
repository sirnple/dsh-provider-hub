/**
 * Archive validation and pure Node extraction (zip / tar.gz).
 *
 * The synchronous helpers (`parseZipArchiveEntries`, `parseTarGzArchiveEntries`,
 * `extractArchiveSafely`) keep their original in-memory contracts. The async
 * `extractArchiveSafelyAsync` performs the same path/type/size validation in a
 * first streaming pass without touching the destination, then extracts in a
 * second streaming pass using bounded memory.
 */
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createGunzip, createInflateRaw, gunzipSync, inflateRawSync } from 'node:zlib'
import { AgentClientError, fail, isPathInside } from './catalog.js'

const MAX_ARCHIVE_EXTRACTED_BYTES = 1024 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 20_000
const MAX_ARCHIVE_METADATA_BYTES = 4 * 1024 * 1024

// ---------------------------------------------------------------------------
// Path validation + synchronous extraction (original public contract)
// ---------------------------------------------------------------------------

/**
 * Validate and normalize one archive entry path. Rejects absolute paths, drive
 * prefixes, UNC paths, NUL bytes, `..` segments and Windows ADS colons. An
 * empty result means the entry is the archive root ("./").
 */
export function normalizeArchiveEntryName(name: any): string {
  if (typeof name !== 'string' || name.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '归档包含空条目名。')
  if (name.includes('\0')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目名包含 NUL 字节：${JSON.stringify(name)}`)
  const raw = name.replace(/\\/g, '/')
  if (raw.startsWith('/')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目使用绝对路径：${name}`)
  if (/^[A-Za-z]:/.test(raw)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含驱动器前缀：${name}`)
  const segments: string[] = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含路径穿越（..）：${name}`)
    if (part.includes(':')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含非法冒号：${name}`)
    segments.push(part)
  }
  return segments.join('/')
}

export function validateArchiveEntryNames(names: any): string[] {
  if (!Array.isArray(names)) throw fail(400, 'INVALID_ARCHIVE', '归档条目列表无效。')
  return names.map((name) => normalizeArchiveEntryName(typeof name === 'string' ? name : name?.name))
}

export function resolveWithin(baseDir: string, relativeName: string): string {
  const normalized = normalizeArchiveEntryName(relativeName)
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目指向根目录：${relativeName}`)
  const base = resolve(baseDir)
  const target = resolve(base, normalized)
  if (!isPathInside(base, target)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目逃逸出目标目录：${relativeName}`)
  return target
}

const ZIP_EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP_CENTRAL_SIGNATURE = 0x02014b50
const ZIP_LOCAL_SIGNATURE = 0x04034b50

/**
 * Parse and validate every ZIP central-directory entry, decompressing all
 * member data in memory. Nothing is written to disk here.
 */
export function parseZipArchiveEntries(buffer: any): any[] {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 22) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档过短或已损坏。')
  let eocd = -1
  const minPos = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) { eocd = i; break }
  }
  if (eocd < 0) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档缺少中央目录结束记录（EOCD）。')
  let total = buf.readUInt16LE(eocd + 10)
  let cdSize = buf.readUInt32LE(eocd + 12)
  let cdOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64: locate the ZIP64 EOCD record through the locator right before EOCD.
    const locator = eocd - 20
    if (locator < 0 || buf.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 归档缺少有效的 EOCD 定位器。')
    const zip64Eocd = Number(buf.readBigUInt64LE(locator + 8))
    if (zip64Eocd + 56 > buf.length || buf.readUInt32LE(zip64Eocd) !== ZIP64_EOCD_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 EOCD 记录损坏。')
    total = Number(buf.readBigUInt64LE(zip64Eocd + 32))
    cdSize = Number(buf.readBigUInt64LE(zip64Eocd + 40))
    cdOffset = Number(buf.readBigUInt64LE(zip64Eocd + 48))
  }
  if (total > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `ZIP 归档条目数 ${total} 超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
  if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > buf.length) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录越界。')
  const entries: any[] = []
  let totalUncompressed = 0
  let pointer = cdOffset
  for (let index = 0; index < total; index += 1) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== ZIP_CENTRAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
    const flags = buf.readUInt16LE(pointer + 8)
    const method = buf.readUInt16LE(pointer + 10)
    let compressedSize = buf.readUInt32LE(pointer + 20)
    let uncompressedSize = buf.readUInt32LE(pointer + 24)
    const nameLen = buf.readUInt16LE(pointer + 28)
    const extraLen = buf.readUInt16LE(pointer + 30)
    const commentLen = buf.readUInt16LE(pointer + 32)
    const externalAttrs = buf.readUInt32LE(pointer + 38)
    let localOffset = buf.readUInt32LE(pointer + 42)
    const rawName = buf.subarray(pointer + 46, pointer + 46 + nameLen).toString('utf8')
    // Sizes and offsets always come from the Central Directory. When any of
    // them is saturated (ZIP64), read the real 64-bit values from extra field
    // 0x0001 in the documented order.
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff || buf.readUInt16LE(pointer + 34) === 0xffff) {
      const extraStart = pointer + 46 + nameLen
      const extraEnd = extraStart + extraLen
      let cursor = extraStart
      let zip64Found = false
      while (cursor + 4 <= extraEnd) {
        const headerId = buf.readUInt16LE(cursor)
        const dataSize = buf.readUInt16LE(cursor + 2)
        const dataStart = cursor + 4
        if (dataStart + dataSize > extraEnd) break
        if (headerId === 0x0001) {
          let field = dataStart
          const readField = () => {
            if (field + 8 > dataStart + dataSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 扩展字段不完整：${rawName}`)
            const value = Number(buf.readBigUInt64LE(field))
            field += 8
            return value
          }
          if (uncompressedSize === 0xffffffff) uncompressedSize = readField()
          if (compressedSize === 0xffffffff) compressedSize = readField()
          if (localOffset === 0xffffffff) localOffset = readField()
          zip64Found = true
          break
        }
        cursor = dataStart + dataSize
      }
      if (!zip64Found) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 条目缺少 0x0001 扩展字段：${rawName}`)
    }
    pointer += 46 + nameLen + extraLen + commentLen
    const normalized = normalizeArchiveEntryName(rawName)
    if ((flags & 0x0001) !== 0) throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持加密的 ZIP 条目：${rawName}`)
    const unixMode = (externalAttrs >>> 16) & 0xffff
    const fileType = unixMode & 0o170000
    if (fileType === 0o120000) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${rawName}" 是符号链接，拒绝解压。`)
    if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(uncompressedSize) || !Number.isSafeInteger(localOffset) || localOffset < 0) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小无效：${rawName}`)
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', `ZIP 本地文件头损坏：${rawName}`)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    if (dataStart + compressedSize > buf.length) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目数据越界：${rawName}`)
    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'ZIP 归档解压后体积超过上限。')
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\') || fileType === 0o040000
    if (isDirectory || normalized.length === 0) {
      entries.push({ name: normalized, rawName, type: 'dir', mode: unixMode & 0o777, data: Buffer.alloc(0) })
      continue
    }
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)
    let data: Buffer
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) {
      try { data = inflateRawSync(compressed) } catch (error: any) { throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目解压失败 ${rawName}：${error.message}`) }
    } else throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的 ZIP 压缩方法 ${method}：${rawName}`)
    if (data.length !== uncompressedSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小与目录声明不一致：${rawName}`)
    entries.push({ name: normalized, rawName, type: 'file', mode: unixMode & 0o777, data })
  }
  return entries
}

function tarString(buf: Buffer, start: number, length: number): string {
  let end = start
  const limit = Math.min(buf.length, start + length)
  while (end < limit && buf[end] !== 0) end += 1
  return buf.subarray(start, end).toString('utf8')
}

function parseTarNumber(block: Buffer): number {
  if ((block[0] & 0x80) !== 0) {
    let value = block[0] & 0x7f
    for (let i = 1; i < block.length; i += 1) value = value * 256 + block[i]
    return value
  }
  const text = block.toString('ascii').replace(/\0.*$/s, '').trim()
  if (text.length === 0) return 0
  const parsed = Number.parseInt(text, 8)
  if (!Number.isFinite(parsed) || parsed < 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 头部包含无效的八进制数值。')
  return parsed
}

function parsePaxRecords(data: any): Record<string, string> {
  const records: Record<string, string> = {}
  const text = Buffer.isBuffer(data) ? data : Buffer.from(data)
  let offset = 0
  while (offset < text.length) {
    const space = text.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(text.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= 0 || offset + length > text.length) break
    let record = text.subarray(space + 1, offset + length).toString('utf8')
    if (record.endsWith('\n')) record = record.slice(0, -1)
    const eq = record.indexOf('=')
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1)
    offset += length
  }
  return records
}

/**
 * Parse and validate every tar.gz member (ustar, pax and GNU long names).
 * Links, devices and FIFOs are rejected before any extraction happens.
 */
export function parseTarGzArchiveEntries(buffer: any): any[] {
  let tar: Buffer
  try { tar = gunzipSync(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)) } catch (error: any) { throw fail(400, 'INVALID_ARCHIVE', `tar.gz 解压失败：${error.message}`) }
  const entries: any[] = []
  let offset = 0
  let paxPath: string | undefined
  let nextLongName: string | undefined
  let paxGlobal: Record<string, string> = {}
  let totalBytes = 0
  let entriesCount = 0
  let extensionCount = 0
  let sawEndMarker = false
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) { sawEndMarker = true; break }
    const nameField = tarString(header, 0, 100)
    const mode = parseTarNumber(header.subarray(100, 108))
    const size = parseTarNumber(header.subarray(124, 136))
    const typeByte = header[156]
    const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte)
    if (typeflag === 'L' || typeflag === 'K' || typeflag === 'x' || typeflag === 'X' || typeflag === 'g') {
      extensionCount += 1
      if (extensionCount > MAX_ARCHIVE_ENTRIES * 2) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `tar 扩展头数量超过上限 ${MAX_ARCHIVE_ENTRIES * 2}。`)
    }
    const prefix = tarString(header, 345, 155)
    const dataStart = offset + 512
    if (size < 0 || dataStart + size > tar.length) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (typeflag === 'L') { nextLongName = data.toString('utf8').replace(/\0+$/s, ''); continue }
    if (typeflag === 'K') { continue }
    if (typeflag === 'x' || typeflag === 'X') {
      const pax = parsePaxRecords(data)
      if (typeof pax.path === 'string') paxPath = pax.path
      if (typeof pax.linkpath === 'string') { nextLongName = undefined }
      continue
    }
    if (typeflag === 'g') { paxGlobal = { ...paxGlobal, ...parsePaxRecords(data) }; continue }
    let fullName = nameField
    if (prefix.length > 0) fullName = `${prefix.replace(/\/+$/u, '')}/${nameField}`
    if (nextLongName !== undefined) { fullName = nextLongName; nextLongName = undefined }
    if (paxPath !== undefined) { fullName = paxPath; paxPath = undefined }
    else if (typeof paxGlobal.path === 'string' && fullName.length === 0) fullName = paxGlobal.path
    if (fullName.length === 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目缺少名称。')
    if (typeflag === '2' || typeflag === '1') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 是${typeflag === '2' ? '符号链接' : '硬链接'}，拒绝解压。`)
    const normalized = normalizeArchiveEntryName(fullName)
    if (typeflag === '5' || normalized.length === 0) {
      entriesCount += 1
      if (entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目数超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
      entries.push({ name: normalized, rawName: fullName, type: 'dir', mode: mode & 0o777, data: Buffer.alloc(0) })
      continue
    }
    if (typeflag !== '0' && typeflag !== '7') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 的类型 "${typeflag}" 不受支持（仅允许常规文件与目录）。`)
    totalBytes += size
    if (totalBytes > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'tar.gz 解压后总体积超过上限。')
    entriesCount += 1
    if (entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目数超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
    entries.push({ name: normalized, rawName: fullName, type: 'file', mode: mode & 0o777, data })
  }
  if (!sawEndMarker && offset < tar.length) {
    const remainder = tar.subarray(offset)
    if (remainder.some((byte) => byte !== 0)) throw fail(400, 'INVALID_ARCHIVE', `tar 归档在偏移 ${offset} 处包含截断的头部（${remainder.length} 字节）。`)
  }
  return entries
}

/**
 * Validate all archive entries and only then write regular files/directories
 * inside destinationDir. Synchronous counterpart of extractArchiveSafelyAsync.
 */
export function extractArchiveSafely({ archivePath, destinationDir, kind }: any = {}): { extracted: string[]; count: number } {
  if (kind !== 'zip' && kind !== 'tar.gz') throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的归档类型：${String(kind)}`)
  if (typeof archivePath !== 'string' || typeof destinationDir !== 'string') throw fail(400, 'INVALID_ARCHIVE', '缺少归档路径或目标目录。')
  const buffer = readFileSync(archivePath)
  const entries = kind === 'zip' ? parseZipArchiveEntries(buffer) : parseTarGzArchiveEntries(buffer)
  const base = resolve(destinationDir)
  mkdirSync(base, { recursive: true })
  const extracted: string[] = []
  for (const entry of entries) {
    if (!entry.name) continue
    const target = resolveWithin(base, entry.name)
    if (entry.type === 'dir') { mkdirSync(target, { recursive: true }); continue }
    mkdirSync(dirname(target), { recursive: true })
    const requestedMode = typeof entry.mode === 'number' && entry.mode > 0 ? (entry.mode & 0o777) : 0o644
    writeFileSync(target, entry.data, { mode: requestedMode | 0o600 })
    if ((requestedMode & 0o111) !== 0) { try { chmodSync(target, requestedMode | 0o600) } catch {} }
    extracted.push(entry.name)
  }
  return { extracted, count: entries.length }
}

// ---------------------------------------------------------------------------
// Streaming tar.gz reader (constant memory)
// ---------------------------------------------------------------------------

interface TarStreamEntry {
  name: string
  rawName: string
  type: 'dir' | 'file'
  mode: number
  size: number
}

async function* openGunzipStream(archivePath: string): AsyncGenerator<Buffer> {
  const source = createReadStream(archivePath)
  const gunzip = createGunzip()
  source.on('error', (error) => { gunzip.destroy(error) })
  source.pipe(gunzip)
  try {
    for await (const chunk of gunzip) yield chunk as Buffer
  } catch (error: any) {
    throw fail(400, 'INVALID_ARCHIVE', `tar.gz 解压失败：${String(error?.message ?? error)}`)
  } finally {
    try { source.destroy() } catch {}
    try { gunzip.destroy() } catch {}
  }
}

class AsyncByteReader {
  private iterator: AsyncIterator<Buffer>
  private current: Buffer = Buffer.alloc(0)
  private eof = false

  constructor(stream: AsyncIterable<Buffer>) {
    this.iterator = stream[Symbol.asyncIterator]()
  }

  private async pull(): Promise<boolean> {
    if (this.eof) return false
    const next = await this.iterator.next()
    if (next.done === true) { this.eof = true; return false }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
    if (chunk.length > 0) this.current = this.current.length === 0 ? chunk : Buffer.concat([this.current, chunk])
    return true
  }

  /** Ensure `n` buffered bytes are available (used for fixed-size headers). */
  async ensure(n: number): Promise<boolean> {
    while (this.current.length < n && !this.eof) await this.pull()
    return this.current.length >= n
  }

  async read(n: number): Promise<Buffer> {
    if (n <= 0) return Buffer.alloc(0)
    await this.ensure(n)
    const take = Math.min(n, this.current.length)
    const out = this.current.subarray(0, take)
    this.current = this.current.subarray(take)
    return out
  }

  async skip(n: number): Promise<number> {
    let remaining = n
    while (remaining > 0) {
      if (this.current.length === 0) {
        if (!(await this.pull())) break
        if (this.current.length === 0) continue
      }
      const take = Math.min(remaining, this.current.length)
      this.current = this.current.subarray(take)
      remaining -= take
    }
    return n - remaining
  }

  /** Take at most `max` bytes without buffering more than one incoming chunk. */
  async take(max: number): Promise<Buffer | null> {
    while (this.current.length === 0) {
      if (!(await this.pull())) return null
    }
    const take = Math.min(max, this.current.length)
    const out = this.current.subarray(0, take)
    this.current = this.current.subarray(take)
    return out
  }

  async close(): Promise<void> {
    try { await this.iterator.return?.() } catch {}
  }
}

const tarPadding = (size: number): number => (Math.ceil(size / 512) * 512) - size

class TarGzStreamReader {
  private reader: AsyncByteReader
  private paxPath: string | undefined
  private nextLongName: string | undefined
  private paxGlobal: Record<string, string> = {}
  private pending: TarStreamEntry | undefined
  private pendingRemaining = 0
  private entriesCount = 0
  private extensionCount = 0

  constructor(stream: AsyncIterable<Buffer>) {
    this.reader = new AsyncByteReader(stream)
  }

  private async readMetaData(size: number): Promise<Buffer> {
    if (size > MAX_ARCHIVE_METADATA_BYTES) throw fail(400, 'INVALID_ARCHIVE', 'tar 元数据条目过大。')
    const data = await this.reader.read(size)
    if (data.length !== size) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
    await this.reader.skip(tarPadding(size))
    return data
  }

  /** Skip the pending regular-file payload (used by the validation pass). */
  private async skipData(): Promise<void> {
    const remaining = this.pendingRemaining
    const skipped = await this.reader.skip(remaining)
    if (skipped !== remaining) {
      this.pending = undefined
      this.pendingRemaining = 0
      throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
    }
    await this.reader.skip(tarPadding(remaining))
    this.pending = undefined
    this.pendingRemaining = 0
  }

  /**
   * Discard everything up to the natural end of the gunzip stream. Called after
   * the tar end-of-archive marker so zlib still verifies the gzip CRC32/ISIZE
   * trailer instead of terminating early and hiding a truncated tail.
   */
  private async drainRest(): Promise<void> {
    while ((await this.reader.take(64 * 1024)) !== null) { /* discard trailing bytes */ }
  }

  /**
   * Read the next real entry. Metadata headers (GNU long name, pax) are folded
   * into the returned entry; any unconsumed previous payload is skipped.
   */
  async next(): Promise<TarStreamEntry | null> {
    if (this.pending !== undefined) await this.skipData()
    for (;;) {
      const header = await this.reader.read(512)
      if (header.length < 512) {
        if (header.length === 0) return null
        if (header.every((byte) => byte === 0)) return null
        throw fail(400, 'INVALID_ARCHIVE', `tar 归档包含截断的头部（${header.length} 字节）。`)
      }
      if (header.every((byte) => byte === 0)) {
        await this.drainRest()
        return null
      }
      const nameField = tarString(header, 0, 100)
      const mode = parseTarNumber(header.subarray(100, 108))
      const size = parseTarNumber(header.subarray(124, 136))
      const typeByte = header[156]
      const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte)
      const prefix = tarString(header, 345, 155)
      if (size < 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
      if (typeflag === 'L' || typeflag === 'K' || typeflag === 'x' || typeflag === 'X' || typeflag === 'g') {
        this.extensionCount += 1
        if (this.extensionCount > MAX_ARCHIVE_ENTRIES * 2) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `tar 扩展头数量超过上限 ${MAX_ARCHIVE_ENTRIES * 2}。`)
        const data = await this.readMetaData(size)
        if (typeflag === 'L') this.nextLongName = data.toString('utf8').replace(/\0+$/s, '')
        else if (typeflag === 'K') { /* pax global extended header name: ignored */ }
        else if (typeflag === 'x' || typeflag === 'X') {
          const pax = parsePaxRecords(data)
          if (typeof pax.path === 'string') this.paxPath = pax.path
          if (typeof pax.linkpath === 'string') this.nextLongName = undefined
        } else if (typeflag === 'g') {
          this.paxGlobal = { ...this.paxGlobal, ...parsePaxRecords(data) }
        }
        continue
      }
      let fullName = nameField
      if (prefix.length > 0) fullName = `${prefix.replace(/\/+$/u, '')}/${nameField}`
      if (this.nextLongName !== undefined) { fullName = this.nextLongName; this.nextLongName = undefined }
      if (this.paxPath !== undefined) { fullName = this.paxPath; this.paxPath = undefined }
      else if (typeof this.paxGlobal.path === 'string' && fullName.length === 0) fullName = this.paxGlobal.path
      if (fullName.length === 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目缺少名称。')
      if (typeflag === '2' || typeflag === '1') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 是${typeflag === '2' ? '符号链接' : '硬链接'}，拒绝解压。`)
      const normalized = normalizeArchiveEntryName(fullName)
      if (typeflag === '5' || normalized.length === 0) {
        this.entriesCount += 1
        if (this.entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目数超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
        // Directory payloads are not extracted; consume their (normally zero) bytes.
        await this.readMetaData(size)
        return { name: normalized, rawName: fullName, type: 'dir', mode: mode & 0o777, size: 0 }
      }
      if (typeflag !== '0' && typeflag !== '7') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 的类型 "${typeflag}" 不受支持（仅允许常规文件与目录）。`)
      this.entriesCount += 1
      if (this.entriesCount > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目数超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
      this.pending = { name: normalized, rawName: fullName, type: 'file', mode: mode & 0o777, size }
      this.pendingRemaining = size
      return this.pending
    }
  }

  /** Stream the pending payload chunk by chunk; returns bytes delivered. */
  async consumeData(onChunk: (chunk: Buffer) => Promise<void>): Promise<number> {
    if (this.pending === undefined) return 0
    const declared = this.pendingRemaining
    let remaining = declared
    let total = 0
    while (remaining > 0) {
      const chunk = await this.reader.take(Math.min(remaining, 64 * 1024))
      if (chunk === null) {
        this.pending = undefined
        this.pendingRemaining = 0
        throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
      }
      remaining -= chunk.length
      total += chunk.length
      await onChunk(chunk)
    }
    await this.reader.skip(tarPadding(declared))
    this.pending = undefined
    this.pendingRemaining = 0
    return total
  }

  async close(): Promise<void> {
    await this.reader.close()
  }
}

async function validateTarGzStream(archivePath: string): Promise<TarStreamEntry[]> {
  const reader = new TarGzStreamReader(openGunzipStream(archivePath))
  const entries: TarStreamEntry[] = []
  let totalBytes = 0
  try {
    for (;;) {
      const entry = await reader.next()
      if (entry === null) break
      if (entry.type === 'dir') { entries.push(entry); continue }
      totalBytes += entry.size
      if (totalBytes > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'tar.gz 解压后总体积超过上限。')
      entries.push(entry)
    }
  } finally {
    await reader.close()
  }
  return entries
}

async function extractTarGzStream(archivePath: string, base: string): Promise<{ extracted: string[]; count: number }> {
  const reader = new TarGzStreamReader(openGunzipStream(archivePath))
  const extracted: string[] = []
  let count = 0
  try {
    for (;;) {
      const entry = await reader.next()
      if (entry === null) break
      count += 1
      if (entry.type === 'dir') {
        if (entry.name.length > 0) await mkdir(resolveWithin(base, entry.name), { recursive: true })
        continue
      }
      const target = resolveWithin(base, entry.name)
      await mkdir(dirname(target), { recursive: true })
      const requestedMode = entry.mode > 0 ? (entry.mode & 0o777) : 0o644
      const handle = await open(target, 'w', requestedMode | 0o600)
      try {
        await reader.consumeData(async (chunk) => { await handle.write(chunk) })
      } finally {
        await handle.close().catch(() => {})
      }
      if ((requestedMode & 0o111) !== 0) { try { await chmod(target, requestedMode | 0o600) } catch {} }
      extracted.push(entry.name)
    }
  } finally {
    await reader.close()
  }
  return { extracted, count }
}

// ---------------------------------------------------------------------------
// Streaming ZIP reader (central-directory metadata + ranged file reads)
// ---------------------------------------------------------------------------

interface ZipStreamEntry {
  name: string
  rawName: string
  type: 'dir' | 'file'
  mode: number
  method: number
  compressedSize: number
  uncompressedSize: number
  dataStart: number
}

async function readFully(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await fh.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset === length ? buffer : buffer.subarray(0, offset)
}

async function readZipDirectoryStream(archivePath: string): Promise<ZipStreamEntry[]> {
  const fh = await open(archivePath, 'r')
  try {
    const fileSize = (await fh.stat()).size
    if (fileSize < 22) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档过短或已损坏。')
    const tailLength = Math.min(fileSize, 22 + 0xffff)
    const tailStart = fileSize - tailLength
    const tail = await readFully(fh, tailStart, tailLength)
    let eocd = -1
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) { eocd = i; break }
    }
    if (eocd < 0) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档缺少中央目录结束记录（EOCD）。')
    let total = tail.readUInt16LE(eocd + 10)
    let cdSize = tail.readUInt32LE(eocd + 12)
    let cdOffset = tail.readUInt32LE(eocd + 16)
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = tailStart + eocd - 20
      if (locatorPos < 0) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 归档缺少有效的 EOCD 定位器。')
      const locator = await readFully(fh, locatorPos, 20)
      if (locator.length < 20 || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 归档缺少有效的 EOCD 定位器。')
      const zip64Eocd = Number(locator.readBigUInt64LE(8))
      if (!Number.isSafeInteger(zip64Eocd) || zip64Eocd + 56 > fileSize) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 EOCD 记录损坏。')
      const record = await readFully(fh, zip64Eocd, 56)
      if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 EOCD 记录损坏。')
      total = Number(record.readBigUInt64LE(32))
      cdSize = Number(record.readBigUInt64LE(40))
      cdOffset = Number(record.readBigUInt64LE(48))
    }
    if (total > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `ZIP 归档条目数 ${total} 超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
    if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录越界。')
    const entries: ZipStreamEntry[] = []
    let totalUncompressed = 0
    let pointer = cdOffset
    for (let index = 0; index < total; index += 1) {
      if (pointer + 46 > fileSize) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
      const fixed = await readFully(fh, pointer, 46)
      if (fixed.length < 46 || fixed.readUInt32LE(0) !== ZIP_CENTRAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
      const flags = fixed.readUInt16LE(8)
      const method = fixed.readUInt16LE(10)
      let compressedSize = fixed.readUInt32LE(20)
      let uncompressedSize = fixed.readUInt32LE(24)
      const nameLen = fixed.readUInt16LE(28)
      const extraLen = fixed.readUInt16LE(30)
      const commentLen = fixed.readUInt16LE(32)
      const externalAttrs = fixed.readUInt32LE(38)
      let localOffset = fixed.readUInt32LE(42)
      if (pointer + 46 + nameLen + extraLen + commentLen > fileSize) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
      const nameBytes = await readFully(fh, pointer + 46, nameLen)
      if (nameBytes.length < nameLen) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
      const rawName = nameBytes.toString('utf8')
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff || fixed.readUInt16LE(34) === 0xffff) {
        const extra = await readFully(fh, pointer + 46 + nameLen, extraLen)
        let cursor = 0
        let zip64Found = false
        while (cursor + 4 <= extra.length) {
          const headerId = extra.readUInt16LE(cursor)
          const dataSize = extra.readUInt16LE(cursor + 2)
          const dataStart = cursor + 4
          if (dataStart + dataSize > extra.length) break
          if (headerId === 0x0001) {
            let field = dataStart
            const readField = () => {
              if (field + 8 > dataStart + dataSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 扩展字段不完整：${rawName}`)
              const value = Number(extra.readBigUInt64LE(field))
              field += 8
              return value
            }
            if (uncompressedSize === 0xffffffff) uncompressedSize = readField()
            if (compressedSize === 0xffffffff) compressedSize = readField()
            if (localOffset === 0xffffffff) localOffset = readField()
            zip64Found = true
            break
          }
          cursor = dataStart + dataSize
        }
        if (!zip64Found) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 条目缺少 0x0001 扩展字段：${rawName}`)
      }
      pointer += 46 + nameLen + extraLen + commentLen
      const normalized = normalizeArchiveEntryName(rawName)
      if ((flags & 0x0001) !== 0) throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持加密的 ZIP 条目：${rawName}`)
      const unixMode = (externalAttrs >>> 16) & 0xffff
      const fileType = unixMode & 0o170000
      if (fileType === 0o120000) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${rawName}" 是符号链接，拒绝解压。`)
      if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(uncompressedSize) || !Number.isSafeInteger(localOffset) || localOffset < 0) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小无效：${rawName}`)
      if (localOffset + 30 > fileSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 本地文件头损坏：${rawName}`)
      const local = await readFully(fh, localOffset, 30)
      if (local.length < 30 || local.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', `ZIP 本地文件头损坏：${rawName}`)
      const localNameLen = local.readUInt16LE(26)
      const localExtraLen = local.readUInt16LE(28)
      const dataStart = localOffset + 30 + localNameLen + localExtraLen
      if (dataStart + compressedSize > fileSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目数据越界：${rawName}`)
      totalUncompressed += uncompressedSize
      if (totalUncompressed > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'ZIP 归档解压后体积超过上限。')
      const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\') || fileType === 0o040000
      if (isDirectory || normalized.length === 0) {
        entries.push({ name: normalized, rawName, type: 'dir', mode: unixMode & 0o777, method, compressedSize: 0, uncompressedSize: 0, dataStart })
        continue
      }
      if (method !== 0 && method !== 8) throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的 ZIP 压缩方法 ${method}：${rawName}`)
      entries.push({ name: normalized, rawName, type: 'file', mode: unixMode & 0o777, method, compressedSize, uncompressedSize, dataStart })
    }
    return entries
  } finally {
    await fh.close()
  }
}

async function extractZipStream(archivePath: string, base: string, entries: ZipStreamEntry[]): Promise<{ extracted: string[]; count: number }> {
  const extracted: string[] = []
  let totalWritten = 0
  for (const entry of entries) {
    if (!entry.name) continue
    const target = resolveWithin(base, entry.name)
    if (entry.type === 'dir') { await mkdir(target, { recursive: true }); continue }
    await mkdir(dirname(target), { recursive: true })
    const requestedMode = entry.mode > 0 ? (entry.mode & 0o777) : 0o644
    const handle = await open(target, 'w', requestedMode | 0o600)
    let actual = 0
    const writeChunk = async (chunk: Buffer): Promise<void> => {
      actual += chunk.length
      totalWritten += chunk.length
      if (actual > entry.uncompressedSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小与目录声明不一致：${entry.rawName}`)
      if (totalWritten > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'ZIP 归档解压后体积超过上限。')
      await handle.write(chunk)
    }
    try {
      const raw = entry.compressedSize === 0
        ? null
        : createReadStream(archivePath, { start: entry.dataStart, end: entry.dataStart + entry.compressedSize - 1 })
      if (entry.method === 0) {
        try {
          if (raw !== null) {
            for await (const chunk of raw) await writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
        } catch (error: any) {
          if (error instanceof AgentClientError) throw error
          throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目解压失败 ${entry.rawName}：${String(error?.message ?? error)}`)
        }
      } else {
        const inflater = createInflateRaw()
        if (raw !== null) {
          raw.on('error', (error) => { inflater.destroy(error) })
          raw.pipe(inflater)
        } else {
          inflater.end()
        }
        try {
          for await (const chunk of inflater) await writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        } catch (error: any) {
          if (error instanceof AgentClientError) throw error
          throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目解压失败 ${entry.rawName}：${String(error?.message ?? error)}`)
        } finally {
          try { raw?.destroy() } catch {}
        }
      }
    } finally {
      await handle.close().catch(() => {})
    }
    if (actual !== entry.uncompressedSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小与目录声明不一致：${entry.rawName}`)
    if ((requestedMode & 0o111) !== 0) { try { await chmod(target, requestedMode | 0o600) } catch {} }
    extracted.push(entry.name)
  }
  return { extracted, count: entries.length }
}

/**
 * Streaming two-phase extractor. Phase 1 validates every entry (names, link
 * and special types, entry count and decompressed-size ceilings) without
 * creating `destinationDir`; phase 2 re-reads the archive in bounded chunks
 * and writes files. The result shape matches `extractArchiveSafely`.
 */
export async function extractArchiveSafelyAsync({ archivePath, destinationDir, kind }: any = {}): Promise<{ extracted: string[]; count: number }> {
  if (kind !== 'zip' && kind !== 'tar.gz') throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的归档类型：${String(kind)}`)
  if (typeof archivePath !== 'string' || typeof destinationDir !== 'string') throw fail(400, 'INVALID_ARCHIVE', '缺少归档路径或目标目录。')
  const base = resolve(destinationDir)
  let zipEntries: ZipStreamEntry[] | undefined
  if (kind === 'zip') {
    zipEntries = await readZipDirectoryStream(archivePath)
  } else {
    await validateTarGzStream(archivePath)
  }
  // Only phase-2 stream failures (for example a deflate stream that expands
  // past its declared size) can reach here; remove a destination directory
  // that this call created so a rejected archive leaves no partial output.
  const destinationExisted = existsSync(base)
  try {
    await mkdir(base, { recursive: true })
    return zipEntries !== undefined
      ? await extractZipStream(archivePath, base, zipEntries)
      : await extractTarGzStream(archivePath, base)
  } catch (error) {
    if (!destinationExisted) { try { rmSync(base, { recursive: true, force: true }) } catch {} }
    throw error
  }
}
