import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createDefaultCommandRunner } from '../src/utils/process.js';
import { assertSafeZipEntryName, createZipArchive } from '../src/utils/zip.js';
import { createTempDir } from './helpers.js';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseAndVerifyZip(zipBytes: Buffer): Map<string, Buffer> {
  // Locate EOCD signature 0x06054b50 from end of archive
  let eocdOffset = -1;
  for (let i = zipBytes.length - 22; i >= 0; i -= 1) {
    if (zipBytes.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP End of Central Directory record not found');
  }

  const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBytes.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBytes.readUInt32LE(eocdOffset + 16);

  expect(centralOffset + centralSize).toBe(eocdOffset);

  const extracted = new Map<string, Buffer>();
  let cursor = centralOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    expect(zipBytes.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = zipBytes.readUInt16LE(cursor + 10);
    const expectedCrc = zipBytes.readUInt32LE(cursor + 16);
    const compressedSize = zipBytes.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBytes.readUInt32LE(cursor + 24);
    const nameLen = zipBytes.readUInt16LE(cursor + 28);
    const extraLen = zipBytes.readUInt16LE(cursor + 30);
    const commentLen = zipBytes.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42);
    const name = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    // Verify corresponding local file header
    expect(zipBytes.readUInt32LE(localHeaderOffset)).toBe(0x04034b50);
    const localNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28);
    const localName = zipBytes
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen)
      .toString('utf8');
    expect(localName).toBe(name);

    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = zipBytes.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(compressedData) : compressedData;

    expect(content.length).toBe(uncompressedSize);
    expect(computeCrc32(content)).toBe(expectedCrc);

    extracted.set(name, content);
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return extracted;
}

describe('ZIP utility hardening & real extraction verification', () => {
  it('produces a valid ZIP archive whose entries pass binary CRC32 + deflate checks and real OS extraction', async () => {
    const { dir, cleanup } = await createTempDir('minigame-ship-zip-');

    try {
      const srcDir = path.join(dir, 'src');
      const nestedDir = path.join(srcDir, 'assets', 'nested');
      await mkdir(nestedDir, { recursive: true });

      const htmlBytes = Buffer.from(
        '<!doctype html><html><body><h1>MiniGame</h1></body></html>\n',
        'utf8',
      );
      const binaryBytes = Buffer.alloc(512);
      for (let i = 0; i < binaryBytes.length; i += 1) {
        binaryBytes[i] = i & 0xff;
      }
      const utf8Bytes = Buffer.from(JSON.stringify({ title: '星核计划', level: 3 }), 'utf8');
      const emptyBytes = Buffer.alloc(0);

      await writeFile(path.join(srcDir, 'index.html'), htmlBytes);
      await writeFile(path.join(srcDir, 'assets', 'sprite.bin'), binaryBytes);
      await writeFile(path.join(nestedDir, 'config-utf8.json'), utf8Bytes);
      await writeFile(path.join(srcDir, 'empty.txt'), emptyBytes);

      const zipPath = path.join(dir, 'out', 'release.zip');
      const result = await createZipArchive(srcDir, zipPath);

      expect(result.fileCount).toBe(4);
      expect(result.uncompressedBytes).toBe(
        htmlBytes.length + binaryBytes.length + utf8Bytes.length + emptyBytes.length,
      );

      // 1. Structural & cryptographic CRC32 + inflateRawSync verification
      const zipBytes = await readFile(zipPath);
      const parsed = parseAndVerifyZip(zipBytes);
      expect(Array.from(parsed.keys()).sort()).toEqual([
        'assets/nested/config-utf8.json',
        'assets/sprite.bin',
        'empty.txt',
        'index.html',
      ]);
      expect(parsed.get('index.html')).toEqual(htmlBytes);
      expect(parsed.get('assets/sprite.bin')).toEqual(binaryBytes);
      expect(parsed.get('assets/nested/config-utf8.json')).toEqual(utf8Bytes);
      expect(parsed.get('empty.txt')).toEqual(emptyBytes);

      // 2. Real OS extractor verification (PowerShell Expand-Archive on Windows, unzip/python3 on POSIX)
      const extractDir = path.join(dir, 'extracted');
      await mkdir(extractDir, { recursive: true });
      const runner = createDefaultCommandRunner();

      if (process.platform === 'win32') {
        const ps = (await runner.which('pwsh')) ?? (await runner.which('powershell'));
        expect(ps).not.toBeNull();
        const extractRes = await runner.exec(ps!, [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
        ]);
        expect(extractRes.exitCode).toBe(0);
      } else {
        const unzipBin = await runner.which('unzip');
        if (unzipBin) {
          const extractRes = await runner.exec(unzipBin, ['-q', zipPath, '-d', extractDir]);
          expect(extractRes.exitCode).toBe(0);
        } else {
          const pyBin = (await runner.which('python3')) ?? (await runner.which('python'));
          expect(pyBin).not.toBeNull();
          const extractRes = await runner.exec(pyBin!, ['-m', 'zipfile', '-e', zipPath, extractDir]);
          expect(extractRes.exitCode).toBe(0);
        }
      }

      expect(await readFile(path.join(extractDir, 'index.html'))).toEqual(htmlBytes);
      expect(await readFile(path.join(extractDir, 'assets', 'sprite.bin'))).toEqual(binaryBytes);
      expect(
        await readFile(path.join(extractDir, 'assets', 'nested', 'config-utf8.json')),
      ).toEqual(utf8Bytes);
      expect(await readFile(path.join(extractDir, 'empty.txt'))).toEqual(emptyBytes);
    } finally {
      await cleanup();
    }
  });

  it('rejects symbolic links / directory junctions inside source directory', async () => {
    const { dir, cleanup } = await createTempDir('minigame-ship-zip-sym-');

    try {
      const outsideDir = path.join(dir, 'outside');
      const srcDir = path.join(dir, 'src');
      await mkdir(outsideDir, { recursive: true });
      await mkdir(srcDir, { recursive: true });
      await writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
      await writeFile(path.join(srcDir, 'index.html'), '<html></html>', 'utf8');

      const linkPath = path.join(srcDir, 'linked-outside');
      await symlink(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');

      const zipPath = path.join(dir, 'out.zip');
      await expect(createZipArchive(srcDir, zipPath)).rejects.toThrow(
        /Refusing to archive symbolic link/i,
      );
    } finally {
      await cleanup();
    }
  });

  it('rejects unsafe ZIP entry names containing backslashes, traversal segments, or absolute paths', () => {
    expect(() => assertSafeZipEntryName('index.html')).not.toThrow();
    expect(() => assertSafeZipEntryName('assets/sprites/hero.png')).not.toThrow();

    expect(() => assertSafeZipEntryName('')).toThrow();
    expect(() => assertSafeZipEntryName('..\\evil.txt')).toThrow(/backslash/i);
    expect(() => assertSafeZipEntryName('assets\\hero.png')).toThrow(/backslash/i);
    expect(() => assertSafeZipEntryName('../evil.txt')).toThrow(/traversal/i);
    expect(() => assertSafeZipEntryName('assets/../evil.txt')).toThrow(/traversal/i);
    expect(() => assertSafeZipEntryName('./index.html')).toThrow(/traversal/i);
    expect(() => assertSafeZipEntryName('/etc/passwd')).toThrow(/absolute/i);
    expect(() => assertSafeZipEntryName('C:/Windows/win.ini')).toThrow(/absolute/i);
    expect(() => assertSafeZipEntryName('bad\0name.txt')).toThrow(/NUL/i);
  });
});
