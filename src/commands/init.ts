import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createStarterConfig, DEFAULT_CONFIG_FILENAME } from '../config/schema.js';
import { isFile, pathExists, readJsonFile, writeJsonFile } from '../utils/fs.js';

export interface InitOptions {
  dir?: string;
  configPath?: string;
  force?: boolean;
  name?: string;
  cwd?: string;
}

export interface InitResult {
  configPath: string;
  overwritten: boolean;
  projectName: string;
}

async function inferProjectName(targetDir: string): Promise<string> {
  const pkgPath = path.join(targetDir, 'package.json');
  if (await isFile(pkgPath)) {
    const pkg = await readJsonFile<{ name?: unknown }>(pkgPath);
    if (pkg.ok && typeof pkg.data.name === 'string' && pkg.data.name.trim().length > 0) {
      return pkg.data.name.trim().replace(/^@[^/]+\//, '');
    }
  }
  const base = path.basename(targetDir).trim();
  return base.length > 0 ? base : 'my-minigame';
}

export async function runInit(options: InitOptions = {}): Promise<InitResult> {
  const baseDir = path.resolve(options.cwd ?? process.cwd(), options.dir ?? '.');
  const configPath = options.configPath
    ? path.resolve(baseDir, options.configPath)
    : path.join(baseDir, DEFAULT_CONFIG_FILENAME);

  const exists = await pathExists(configPath);
  if (exists && !options.force) {
    throw new Error(
      `Config file already exists at ${configPath}. Pass --force to overwrite.`,
    );
  }

  const projectName = options.name?.trim() || (await inferProjectName(path.dirname(configPath)));
  const starter = createStarterConfig(projectName);

  await mkdir(path.dirname(configPath), { recursive: true });
  await writeJsonFile(configPath, starter);

  return {
    configPath,
    overwritten: exists,
    projectName,
  };
}
