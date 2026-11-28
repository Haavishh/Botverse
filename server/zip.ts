import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  relPath: string;
  data: Buffer;
  isExec: boolean;
}

function collectFiles(rootDir: string, prefix: string): ZipEntry[] {
  const entries: ZipEntry[] = [];
  const skipNames = new Set(['__pycache__', '.venv', '.git', '.DS_Store', 'node_modules']);

  function walk(dir: string) {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (skipNames.has(item.name) || item.name.endsWith('.pyc')) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
      } else if (item.isFile()) {
        const rel = path.relative(rootDir, full).split(path.sep).join('/');
        const data = fs.readFileSync(full);
        const isExec = item.name.endsWith('.sh') || item.name.endsWith('.command') || item.name === 'app.py';
        entries.push({ relPath: `${prefix}/${rel}`, data, isExec });
      }
    }
  }

  walk(rootDir);
  return entries;
}

/**
 * Builds a standard PKZIP buffer from explicit in-memory entries (zero external deps).
 */
export function buildZipFromEntries(entries: Array<{ relPath: string; data: Buffer; isExec?: boolean }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data, { level: 6 });
    const crc = crc32(entry.data);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local header signature
    localHeader.writeUInt16LE(20, 4);         // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8);          // compression method: deflate
    localHeader.writeUInt16LE(0, 10);         // mod time
    localHeader.writeUInt16LE(0, 12);         // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
    centralHeader.writeUInt16LE(0x0314, 4);     // version made by: Unix (3) + 2.0
    centralHeader.writeUInt16LE(20, 6);         // version needed
    centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10);         // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    const unixMode = entry.isExec ? 0o100755 : 0o100644;
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);          // end of central dir signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

/**
 * Builds a standard PKZIP buffer from a directory using Node's built-in zlib (zero external deps).
 */
export function buildZipFromDirectory(rootDir: string, topFolderName = 'botverse-desktop'): Buffer {
  const entries = collectFiles(rootDir, topFolderName);
  return buildZipFromEntries(entries);
}

export interface ExtractedZipEntry {
  path: string;
  isDirectory: boolean;
  data: Buffer;
}

export const MAX_ZIP_ARCHIVE_BYTES = 16 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 500;
export const MAX_ZIP_SINGLE_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;

/**
 * Safely parses and extracts a PKZIP archive buffer (methods 0 Stored and 8 Deflate)
 * with strict zip-slip path validation and decompression bomb caps.
 */
export function extractZipEntries(buf: Buffer): ExtractedZipEntry[] {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Invalid .zip archive: file is empty or corrupted.');
  }
  if (buf.length > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds the ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB limit.`);
  }

  // Scan backwards for End of Central Directory (EOCD) signature 0x06054b50
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid .zip archive: missing end-of-central-directory record.');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive contains too many entries (max ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('Invalid .zip archive: central directory exceeds archive bounds.');
  }

  const results: ExtractedZipEntry[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid .zip archive: malformed central directory entry.');
    }

    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new Error('Encrypted .zip archives are not supported.');
    }

    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) {
      throw new Error('Invalid .zip archive: filename exceeds archive bounds.');
    }

    const rawName = buf.subarray(nameStart, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    // Reject symlinks (Unix mode 0120000 in upper 16 bits of external attributes)
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Blocked symlink entry inside .zip archive: ${rawName}`);
    }

    // Strict zip-slip normalization & checks
    if (rawName.includes('\0')) {
      throw new Error('Blocked unsafe entry with null byte inside .zip archive.');
    }
    const normalized = rawName.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
      throw new Error(`Blocked absolute path inside .zip archive: ${rawName}`);
    }
    const segments = normalized.split('/').filter((s) => s.length > 0);
    if (segments.some((s) => s === '.' || s === '..')) {
      throw new Error(`Blocked path traversal entry inside .zip archive: ${rawName}`);
    }

    const isDirectory = normalized.endsWith('/');
    const cleanPath = segments.join('/');
    if (!cleanPath) continue;

    if (isDirectory) {
      results.push({ path: cleanPath, isDirectory: true, data: Buffer.alloc(0) });
      continue;
    }

    if (uncompressedSize > MAX_ZIP_SINGLE_FILE_BYTES) {
      throw new Error(`File "${cleanPath}" exceeds the 2 MB single-file limit.`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Archive exceeds the ${Math.round(MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024))} MB total uncompressed size limit.`,
      );
    }

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid .zip archive: malformed local header for "${cleanPath}".`);
    }
    const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Invalid .zip archive: truncated data for "${cleanPath}".`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (compressionMethod === 0) {
      data = Buffer.from(compressedSlice);
    } else if (compressionMethod === 8) {
      data = zlib.inflateRawSync(compressedSlice, { maxOutputLength: MAX_ZIP_SINGLE_FILE_BYTES });
    } else {
      throw new Error(`Unsupported .zip compression method (${compressionMethod}) for "${cleanPath}".`);
    }

    if (data.length > MAX_ZIP_SINGLE_FILE_BYTES) {
      throw new Error(`Decompressed file "${cleanPath}" exceeds the 2 MB limit.`);
    }

    results.push({ path: cleanPath, isDirectory: false, data });
  }

  return results;
}
