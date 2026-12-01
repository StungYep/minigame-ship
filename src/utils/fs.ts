import { access, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const stats = await stat(targetPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(targetPath: string): Promise<boolean> {
  try {
    const stats = await stat(targetPath);
    return stats.isFile();
  } catch {
    return false;
  }
}

export async function readJsonFile<T = Record<string, unknown>>(
  filePath: string,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const text = await readFile(filePath, 'utf8');
    const data = JSON.parse(text) as T;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function normalizePosixPath(relPath: string): string {
  return relPath.split(path.sep).join('/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePosixPath(pattern);
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        regexStr += '(?:.*/)?';
        i += 3;
      } else {
        regexStr += '.*';
        i += 2;
      }
    } else if (ch === '*') {
      regexStr += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += `\\${ch}`;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr);
}

export interface DirectorySizeResult {
  totalBytes: number;
  mainPackageBytes: number;
  subpackageBytes: number;
  fileCount: number;
}

export async function calculateDirectorySize(
  rootDir: string,
  options: {
    excludePrefixes?: string[];
    ignores?: string[];
  } = {},
): Promise<DirectorySizeResult> {
  const normalizedPrefixes = (options.excludePrefixes ?? [])
    .map((prefix) => normalizePosixPath(prefix))
    .filter((prefix) => prefix.length > 0);

  const ignoreRegexes = (options.ignores ?? []).map((pattern) => globToRegExp(pattern));

  let totalBytes = 0;
  let mainPackageBytes = 0;
  let subpackageBytes = 0;
  let fileCount = 0;

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = normalizePosixPath(path.relative(rootDir, fullPath));

      if (entry.name === '.git' || entry.name === '.DS_Store') {
        continue;
      }

      if (ignoreRegexes.some((rx) => rx.test(relPosix) || rx.test(`${relPosix}/`))) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const fileStat = await stat(fullPath);
        fileCount += 1;
        totalBytes += fileStat.size;

        const isSubpackage = normalizedPrefixes.some(
          (prefix) => relPosix === prefix || relPosix.startsWith(`${prefix}/`),
        );
        if (isSubpackage) {
          subpackageBytes += fileStat.size;
        } else {
          mainPackageBytes += fileStat.size;
        }
      }
    }
  }

  await walk(rootDir);

  return {
    totalBytes,
    mainPackageBytes,
    subpackageBytes,
    fileCount,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(2)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}
