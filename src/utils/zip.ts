import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i]!;
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export function assertSafeZipEntryName(entryName: string): void {
  if (!entryName || entryName.length === 0) {
    throw new Error('ZIP entry name must not be empty.');
  }
  if (entryName.includes('\0')) {
    throw new Error(`Unsafe ZIP entry name containing NUL byte: ${JSON.stringify(entryName)}`);
  }
  if (entryName.includes('\\')) {
    throw new Error(`Unsafe ZIP entry name containing backslash: "${entryName}"`);
  }
  if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName)) {
    throw new Error(`Unsafe absolute ZIP entry name: "${entryName}"`);
  }
  const segments = entryName.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`Unsafe ZIP entry path traversal segment in "${entryName}"`);
    }
  }
}

export interface ZipArchiveResult {
  outputPath: string;
  fileCount: number;
  uncompressedBytes: number;
  compressedBytes: number;
}

export async function createZipArchive(
  sourceDir: string,
  outputPath: string,
): Promise<ZipArchiveResult> {
  const resolvedSource = path.resolve(sourceDir);
  const canonicalSource = await realpath(resolvedSource);
  const resolvedOutput = path.resolve(outputPath);

  const files: { fullPath: string; relPath: string }[] = [];

  async function walk(dir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (fullPath === resolvedOutput) {
        continue;
      }
      if (entry.name === '.git' || entry.name === '.DS_Store') {
        continue;
      }
      if (
        entry.name.includes('\\') ||
        entry.name.includes('/') ||
        entry.name.includes('\0') ||
        entry.name === '.' ||
        entry.name === '..'
      ) {
        throw new Error(`Unsafe ZIP entry name: "${entry.name}"`);
      }

      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isSymbolicLink()) {
        throw new Error(`Refusing to archive symbolic link: "${relPath}"`);
      }

      const entryLstat = await lstat(fullPath);
      if (entryLstat.isSymbolicLink()) {
        throw new Error(`Refusing to archive symbolic link: "${relPath}"`);
      }

      const canonicalEntry = await realpath(fullPath);
      const relCanonical = path.relative(canonicalSource, canonicalEntry);
      if (
        relCanonical === '' ||
        relCanonical === '..' ||
        relCanonical.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relCanonical)
      ) {
        throw new Error(`Refusing to archive path outside source directory: "${relPath}"`);
      }

      if (entryLstat.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (entryLstat.isFile()) {
        assertSafeZipEntryName(relPath);
        files.push({
          fullPath,
          relPath,
        });
      }
    }
  }

  await walk(resolvedSource, '');

  if (files.length > 0xffff) {
    throw new Error(
      `ZIP archive exceeds 65,535 entry limit (${files.length} files); ZIP64 is not supported.`,
    );
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  let uncompressedBytes = 0;

  for (const file of files) {
    const rawData = await readFile(file.fullPath);
    const fileStat = await stat(file.fullPath);
    const compressed = deflateRawSync(rawData);
    const nameBytes = Buffer.from(file.relPath, 'utf8');
    const checksum = crc32(rawData);
    const { dosTime, dosDate } = toDosTimeDate(fileStat.mtime);

    uncompressedBytes += rawData.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // Compression method: deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBytes, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(8, 10); // Deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra field length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number
    centralHeader.writeUInt16LE(0, 36); // Internal attrs
    centralHeader.writeUInt32LE(0, 38); // External attrs
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Disk with central directory
  eocd.writeUInt16LE(files.length, 8); // Entries on this disk
  eocd.writeUInt16LE(files.length, 10); // Total entries
  eocd.writeUInt32LE(centralDirectory.length, 12); // Size of central directory
  eocd.writeUInt32LE(offset, 16); // Offset of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  const archive = Buffer.concat([...localParts, centralDirectory, eocd]);
  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  await writeFile(resolvedOutput, archive);

  return {
    outputPath: resolvedOutput,
    fileCount: files.length,
    uncompressedBytes,
    compressedBytes: archive.length,
  };
}
