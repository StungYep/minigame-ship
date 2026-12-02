import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { AdapterContext, CheckResult, DeployResult, PrepareResult } from '../types.js';
import {
  calculateDirectorySize,
  formatBytes,
  globToRegExp,
  isDirectory,
  isFile,
  normalizePosixPath,
  pathExists,
  readJsonFile,
  writeJsonFile,
} from '../utils/fs.js';
import {
  createDefaultCommandRunner,
  findExecutable,
  formatCommand,
} from '../utils/process.js';
import type { PlatformAdapter } from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_WX_PRIVATE_KEY_ENV = 'WX_PRIVATE_KEY';

interface MiniprogramCiModule {
  Project: new (options: {
    appid: string;
    type: string;
    projectPath: string;
    privateKeyPath: string;
    ignores?: string[];
  }) => unknown;
  upload: (options: {
    project: unknown;
    version: string;
    desc: string;
    robot?: number;
    setting?: Record<string, boolean>;
  }) => Promise<unknown>;
}

interface SubpackageDescriptor {
  name: string;
  root: string;
  independent: boolean;
}

type ResolvedPrivateKey =
  | { kind: 'env'; envName: string; value: string }
  | { kind: 'file'; filePath: string }
  | { kind: 'missing'; message: string; hint: string };

type GitKeyHygieneStatus = 'outside-git' | 'ignored' | 'unignored' | 'tracked';

function tryResolveMiniprogramCi(configPath: string): string | null {
  for (const base of [configPath, import.meta.url]) {
    try {
      const req = createRequire(base);
      return req.resolve('miniprogram-ci');
    } catch {
      // Try next resolution root
    }
  }
  return null;
}

async function loadMiniprogramCi(configPath: string): Promise<MiniprogramCiModule> {
  const resolved = tryResolveMiniprogramCi(configPath);
  if (resolved) {
    const req = createRequire(configPath);
    const mod = req(resolved) as MiniprogramCiModule & { default?: MiniprogramCiModule };
    return mod.default ?? mod;
  }
  const mod = (await import('miniprogram-ci' as string)) as MiniprogramCiModule & {
    default?: MiniprogramCiModule;
  };
  return mod.default ?? mod;
}

function extractSubpackages(gameJson: Record<string, unknown>): SubpackageDescriptor[] {
  const rawList = gameJson.subpackages ?? gameJson.subPackages;
  if (!Array.isArray(rawList)) {
    return [];
  }
  const descriptors: SubpackageDescriptor[] = [];
  for (const item of rawList) {
    if (item && typeof item === 'object' && 'root' in item && typeof item.root === 'string') {
      const normalizedRoot = normalizePosixPath(item.root.trim());
      if (normalizedRoot.length > 0) {
        const name =
          'name' in item && typeof item.name === 'string' && item.name.trim().length > 0
            ? item.name.trim()
            : normalizedRoot;
        const independent = 'independent' in item && item.independent === true;
        descriptors.push({ name, root: normalizedRoot, independent });
      }
    }
  }
  return descriptors;
}

function isTouristAppId(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'touristappid';
}

function isTemplateAppId(value: string): boolean {
  return /^wx0+$/i.test(value) || /^your[_-]?appid$/i.test(value);
}

function normalizeEnvPrivateKey(rawValue: string): string {
  return rawValue.includes('\n') ? rawValue : rawValue.replace(/\\n/g, '\n');
}

function resolveWeChatPrivateKey(
  target: NonNullable<AdapterContext['config']['targets']['wx']>,
  configDir: string,
): ResolvedPrivateKey {
  const configuredEnvName = target.privateKeyEnv?.trim();
  const configuredPath = target.privateKeyPath?.trim();

  if (configuredEnvName) {
    const rawEnvVal = process.env[configuredEnvName];
    if (rawEnvVal && rawEnvVal.trim().length > 0) {
      return {
        kind: 'env',
        envName: configuredEnvName,
        value: normalizeEnvPrivateKey(rawEnvVal),
      };
    }
    if (configuredPath) {
      return {
        kind: 'file',
        filePath: path.resolve(configDir, configuredPath),
      };
    }
    return {
      kind: 'missing',
      message: `WeChat private key environment variable "${configuredEnvName}" is not set or empty.`,
      hint: `Export ${configuredEnvName} in your shell/CI secrets, or set targets.wx.privateKeyPath to a key file outside your Git repository.`,
    };
  }

  if (configuredPath) {
    return {
      kind: 'file',
      filePath: path.resolve(configDir, configuredPath),
    };
  }

  const defaultEnvVal = process.env[DEFAULT_WX_PRIVATE_KEY_ENV];
  if (defaultEnvVal && defaultEnvVal.trim().length > 0) {
    return {
      kind: 'env',
      envName: DEFAULT_WX_PRIVATE_KEY_ENV,
      value: normalizeEnvPrivateKey(defaultEnvVal),
    };
  }

  return {
    kind: 'missing',
    message:
      'WeChat private key is not configured (set targets.wx.privateKeyEnv / WX_PRIVATE_KEY or targets.wx.privateKeyPath).',
    hint: 'Recommended: export WX_PRIVATE_KEY and set targets.wx.privateKeyEnv: "WX_PRIVATE_KEY", or point targets.wx.privateKeyPath to a file outside your Git repository.',
  };
}

async function findGitRoot(startDir: string): Promise<string | null> {
  let current = path.resolve(startDir);
  while (true) {
    if (await pathExists(path.join(current, '.git'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function matchesGitignorePattern(relPath: string, rawPattern: string): boolean {
  let pattern = rawPattern.trim();
  if (!pattern || pattern.startsWith('#')) {
    return false;
  }

  const dirOnly = pattern.endsWith('/');
  if (dirOnly) {
    pattern = pattern.slice(0, -1);
  }
  const anchored = pattern.startsWith('/') || pattern.includes('/');
  if (pattern.startsWith('/')) {
    pattern = pattern.slice(1);
  }
  if (!pattern) {
    return false;
  }

  const rx = globToRegExp(pattern);
  if (dirOnly) {
    const dirSegments = relPath.split('/').slice(0, -1);
    if (anchored) {
      let acc = '';
      for (const seg of dirSegments) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (rx.test(acc)) {
          return true;
        }
      }
      return false;
    }
    return dirSegments.some((seg) => rx.test(seg));
  }

  if (anchored) {
    return rx.test(relPath);
  }
  const basename = relPath.split('/').pop() ?? relPath;
  return rx.test(basename) || rx.test(relPath);
}

async function isIgnoredByGitignoreHeuristic(gitRoot: string, targetPath: string): Promise<boolean> {
  const relFromRoot = normalizePosixPath(path.relative(gitRoot, targetPath));
  const dirSegments = path.dirname(relFromRoot) === '.' ? [] : path.dirname(relFromRoot).split('/');

  const dirsToCheck = [gitRoot];
  let accDir = gitRoot;
  for (const seg of dirSegments) {
    if (!seg || seg === '.') {
      continue;
    }
    accDir = path.join(accDir, seg);
    dirsToCheck.push(accDir);
  }

  let ignored = false;
  for (const dir of dirsToCheck) {
    const ignoreFile = path.join(dir, '.gitignore');
    if (!(await isFile(ignoreFile))) {
      continue;
    }
    let content: string;
    try {
      content = await readFile(ignoreFile, 'utf8');
    } catch {
      continue;
    }
    const relToIgnoreDir = normalizePosixPath(path.relative(dir, targetPath));
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const negated = trimmed.startsWith('!');
      const pattern = negated ? trimmed.slice(1) : trimmed;
      if (matchesGitignorePattern(relToIgnoreDir, pattern)) {
        ignored = !negated;
      }
    }
  }

  return ignored;
}

async function checkPrivateKeyGitHygiene(keyPath: string): Promise<GitKeyHygieneStatus> {
  const resolvedKey = path.resolve(keyPath);
  const gitRoot = await findGitRoot(path.dirname(resolvedKey));
  if (!gitRoot) {
    return 'outside-git';
  }

  const relPosix = normalizePosixPath(path.relative(gitRoot, resolvedKey));
  if (!relPosix || relPosix.startsWith('..')) {
    return 'outside-git';
  }

  const gitBin = await findExecutable('git', { cwd: gitRoot });
  if (gitBin) {
    const runner = createDefaultCommandRunner();
    try {
      const trackedRes = await runner.exec(
        gitBin,
        ['ls-files', '--error-unmatch', '--', relPosix],
        { cwd: gitRoot, inheritStdio: false },
      );
      if (trackedRes.exitCode === 0) {
        return 'tracked';
      }

      const ignoreRes = await runner.exec(
        gitBin,
        ['check-ignore', '-q', '--', relPosix],
        { cwd: gitRoot, inheritStdio: false },
      );
      if (ignoreRes.exitCode === 0) {
        return 'ignored';
      }
      if (ignoreRes.exitCode === 1) {
        return 'unignored';
      }
    } catch {
      // Fall back to .gitignore heuristic if git invocation fails
    }
  }

  return (await isIgnoredByGitignoreHeuristic(gitRoot, resolvedKey)) ? 'ignored' : 'unignored';
}

async function withTempPrivateKeyFile<T>(
  keyContent: string,
  fn: (tempKeyPath: string) => Promise<T>,
): Promise<T> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'minigame-ship-wx-key-'));
  try {
    await chmod(tempDir, 0o700).catch(() => {});
    const tempKeyPath = path.join(tempDir, 'private.key');
    await writeFile(tempKeyPath, keyContent, { encoding: 'utf8', mode: 0o600 });
    await chmod(tempKeyPath, 0o600).catch(() => {});
    return await fn(tempKeyPath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function buildMiniprogramCiArgs(params: {
  projectPath: string;
  privateKeyPath: string;
  appid: string;
  version: string;
  desc: string;
  robot: number;
  ignores?: string[];
  setting?: Record<string, boolean>;
}): string[] {
  const args = [
    'upload',
    '--pp',
    params.projectPath,
    '--pkp',
    params.privateKeyPath,
    '--appid',
    params.appid,
    '--uv',
    params.version,
    '--ud',
    params.desc,
    '-r',
    String(params.robot),
    '--project-type',
    'miniGame',
  ];

  for (const pattern of params.ignores ?? []) {
    args.push('--project-ignores', pattern);
  }

  const settingFlagMap: Record<string, string> = {
    es6: '--enable-es6',
    es7: '--enable-es7',
    minify: '--enable-minify',
    minifyJS: '--enable-minify-js',
    minifyWXML: '--enable-minify-wxml',
    minifyWXSS: '--enable-minify-wxss',
    codeProtect: '--enable-code-protect',
    useProjectConfig: '--use-project-config',
  };

  if (params.setting) {
    for (const [key, flag] of Object.entries(settingFlagMap)) {
      if (params.setting[key]) {
        args.push(flag, 'true');
      }
    }
  }

  return args;
}

export const wechatAdapter: PlatformAdapter = {
  id: 'wx',
  aliases: ['wechat'],
  name: 'WeChat Mini Game',

  async check(ctx: AdapterContext): Promise<CheckResult[]> {
    const target = ctx.config.targets.wx;
    if (!target) {
      return [
        {
          target: 'wx',
          code: 'wx.config',
          status: 'error',
          message: 'WeChat target (targets.wx) is not configured.',
        },
      ];
    }

    const results: CheckResult[] = [];
    const projectPath = path.resolve(ctx.configDir, target.projectPath ?? target.outDir);
    const dirExists = await isDirectory(projectPath);

    let subpackages: SubpackageDescriptor[] = [];
    let fileAppId: string | undefined;

    if (!dirExists) {
      results.push({
        target: 'wx',
        code: 'wx.out-dir',
        status: 'error',
        message: `Artifact directory not found: ${projectPath}`,
        hint: 'Run "minigame-ship build --targets wx" or verify targets.wx.outDir.',
      });
    } else {
      results.push({
        target: 'wx',
        code: 'wx.out-dir',
        status: 'pass',
        message: `Artifact directory exists: ${projectPath}`,
      });

      const gameJsonPath = path.join(projectPath, 'game.json');
      if (!(await isFile(gameJsonPath))) {
        results.push({
          target: 'wx',
          code: 'wx.game-json',
          status: 'error',
          message: `Required file missing: ${gameJsonPath}`,
          hint: 'WeChat Mini Games require a game.json manifest in the artifact root.',
        });
      } else {
        const gameJson = await readJsonFile<Record<string, unknown>>(gameJsonPath);
        if (!gameJson.ok || typeof gameJson.data !== 'object' || gameJson.data === null) {
          results.push({
            target: 'wx',
            code: 'wx.game-json',
            status: 'error',
            message: `Invalid JSON in ${gameJsonPath}: ${gameJson.ok ? 'root must be an object' : gameJson.error}`,
          });
        } else {
          subpackages = extractSubpackages(gameJson.data);
          results.push({
            target: 'wx',
            code: 'wx.game-json',
            status: 'pass',
            message: `Found valid game.json${subpackages.length > 0 ? ` (${subpackages.length} subpackage(s))` : ''}.`,
          });
        }
      }

      const projectConfigPath = path.join(projectPath, 'project.config.json');
      if (!(await isFile(projectConfigPath))) {
        results.push({
          target: 'wx',
          code: 'wx.project-config',
          status: 'error',
          message: `Required file missing: ${projectConfigPath}`,
          hint: 'Add project.config.json or run "minigame-ship build --targets wx" with targets.wx.appid configured.',
        });
      } else {
        const projectConfig = await readJsonFile<Record<string, unknown>>(projectConfigPath);
        if (
          !projectConfig.ok ||
          typeof projectConfig.data !== 'object' ||
          projectConfig.data === null
        ) {
          results.push({
            target: 'wx',
            code: 'wx.project-config',
            status: 'error',
            message: `Invalid JSON in ${projectConfigPath}: ${projectConfig.ok ? 'root must be an object' : projectConfig.error}`,
          });
        } else {
          if (typeof projectConfig.data.appid === 'string') {
            fileAppId = projectConfig.data.appid.trim();
          }
          results.push({
            target: 'wx',
            code: 'wx.project-config',
            status: 'pass',
            message: 'Found valid project.config.json.',
          });
        }
      }

      const size = await calculateDirectorySize(projectPath, {
        excludePrefixes: subpackages.map((sp) => sp.root),
        ignores: target.ignores,
      });

      // 1. Main package pre-compile estimate (default 4 MB)
      const maxMainBytes = Math.floor(target.maxMainPackageSizeMB * BYTES_PER_MB);
      const subNote =
        size.subpackageBytes > 0
          ? ` (excluding ${formatBytes(size.subpackageBytes)} in subpackages)`
          : '';

      if (size.mainPackageBytes > maxMainBytes) {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'error',
          message: `Main package pre-compile estimate ${formatBytes(size.mainPackageBytes)} exceeds WeChat ${target.maxMainPackageSizeMB} MB limit (${formatBytes(maxMainBytes)})${subNote}.`,
          hint: 'Move large assets/levels into WeChat subpackages or remote CDN bundles.',
          details: {
            estimateType: 'pre-compile-raw-files',
            mainPackageBytes: size.mainPackageBytes,
            maxBytes: maxMainBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
      } else if (size.mainPackageBytes > maxMainBytes * 0.9) {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'warn',
          message: `Main package pre-compile estimate ${formatBytes(size.mainPackageBytes)} is approaching the ${target.maxMainPackageSizeMB} MB limit${subNote}.`,
          details: {
            estimateType: 'pre-compile-raw-files',
            mainPackageBytes: size.mainPackageBytes,
            maxBytes: maxMainBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'pass',
          message: `Main package pre-compile estimate ${formatBytes(size.mainPackageBytes)} / ${target.maxMainPackageSizeMB} MB limit${subNote}.`,
          details: {
            estimateType: 'pre-compile-raw-files',
            mainPackageBytes: size.mainPackageBytes,
            maxBytes: maxMainBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
      }

      // 2. Total package pre-compile estimate (official WeChat 30 MB limit)
      const maxTotalBytes = Math.floor(target.maxTotalPackageSizeMB * BYTES_PER_MB);
      if (size.totalBytes > maxTotalBytes) {
        results.push({
          target: 'wx',
          code: 'wx.total-package-size',
          status: 'error',
          message: `Total package pre-compile estimate ${formatBytes(size.totalBytes)} exceeds WeChat ${target.maxTotalPackageSizeMB} MB total limit (${formatBytes(maxTotalBytes)}).`,
          hint: 'Compress audio/textures or offload optional assets to remote CDN hosting.',
          details: {
            estimateType: 'pre-compile-raw-files',
            totalBytes: size.totalBytes,
            maxTotalBytes,
          },
        });
      } else if (size.totalBytes > maxTotalBytes * 0.9) {
        results.push({
          target: 'wx',
          code: 'wx.total-package-size',
          status: 'warn',
          message: `Total package pre-compile estimate ${formatBytes(size.totalBytes)} is approaching the ${target.maxTotalPackageSizeMB} MB total limit.`,
          details: {
            estimateType: 'pre-compile-raw-files',
            totalBytes: size.totalBytes,
            maxTotalBytes,
          },
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.total-package-size',
          status: 'pass',
          message: `Total package pre-compile estimate ${formatBytes(size.totalBytes)} / ${target.maxTotalPackageSizeMB} MB total limit.`,
          details: {
            estimateType: 'pre-compile-raw-files',
            totalBytes: size.totalBytes,
            maxTotalBytes,
          },
        });
      }

      // 3. Independent subpackage pre-compile estimate (official WeChat 4 MB limit each)
      const maxIndepBytes = Math.floor(target.maxIndependentSubpackageSizeMB * BYTES_PER_MB);
      for (const sp of subpackages.filter((item) => item.independent)) {
        const spBytes = size.subpackageBytesByPrefix[sp.root] ?? 0;
        if (spBytes > maxIndepBytes) {
          results.push({
            target: 'wx',
            code: 'wx.independent-subpackage-size',
            status: 'error',
            message: `Independent subpackage "${sp.name}" (${sp.root}) pre-compile estimate ${formatBytes(spBytes)} exceeds WeChat ${target.maxIndependentSubpackageSizeMB} MB limit (${formatBytes(maxIndepBytes)}).`,
            hint: 'Keep each independent subpackage under 4 MB or move heavy assets to regular subpackages / remote CDN.',
            details: {
              estimateType: 'pre-compile-raw-files',
              subpackage: sp.name,
              root: sp.root,
              bytes: spBytes,
              maxBytes: maxIndepBytes,
            },
          });
        } else if (spBytes > maxIndepBytes * 0.9) {
          results.push({
            target: 'wx',
            code: 'wx.independent-subpackage-size',
            status: 'warn',
            message: `Independent subpackage "${sp.name}" (${sp.root}) pre-compile estimate ${formatBytes(spBytes)} is approaching the ${target.maxIndependentSubpackageSizeMB} MB limit.`,
            details: {
              estimateType: 'pre-compile-raw-files',
              subpackage: sp.name,
              root: sp.root,
              bytes: spBytes,
              maxBytes: maxIndepBytes,
            },
          });
        } else {
          results.push({
            target: 'wx',
            code: 'wx.independent-subpackage-size',
            status: 'pass',
            message: `Independent subpackage "${sp.name}" (${sp.root}) pre-compile estimate ${formatBytes(spBytes)} / ${target.maxIndependentSubpackageSizeMB} MB limit.`,
            details: {
              estimateType: 'pre-compile-raw-files',
              subpackage: sp.name,
              root: sp.root,
              bytes: spBytes,
              maxBytes: maxIndepBytes,
            },
          });
        }
      }
    }

    const configAppId = target.appid?.trim();
    const effectiveAppId = configAppId || fileAppId;

    if (isTouristAppId(configAppId)) {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'error',
        message: 'Placeholder appid "touristappid" is configured in minigame-ship.config.json.',
        hint: 'Replace "touristappid" with your real WeChat Mini Game AppID before uploading.',
      });
    } else if (isTouristAppId(fileAppId)) {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'error',
        message: 'Placeholder appid "touristappid" detected in project.config.json.',
        hint: configAppId
          ? 'Run "minigame-ship build --targets wx" to inject your configured appid into project.config.json.'
          : 'Set a real WeChat Mini Game AppID in targets.wx.appid and project.config.json.',
      });
    } else if (!effectiveAppId) {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'error',
        message: 'WeChat appid is missing in both config and project.config.json.',
        hint: 'Set targets.wx.appid in minigame-ship.config.json.',
      });
    } else if (isTemplateAppId(effectiveAppId)) {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'warn',
        message: `WeChat appid "${effectiveAppId}" looks like a template placeholder.`,
        hint: 'Replace it with your registered AppID from mp.weixin.qq.com before production upload.',
      });
    } else if (configAppId && fileAppId && configAppId !== fileAppId) {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'warn',
        message: `Config appid (${configAppId}) differs from project.config.json (${fileAppId}).`,
        hint: 'Run "minigame-ship build --targets wx" to sync project.config.json.',
      });
    } else {
      results.push({
        target: 'wx',
        code: 'wx.appid',
        status: 'pass',
        message: `WeChat appid "${effectiveAppId}" is configured.`,
      });
    }

    const resolvedKey = resolveWeChatPrivateKey(target, ctx.configDir);
    if (resolvedKey.kind === 'missing') {
      results.push({
        target: 'wx',
        code: 'wx.private-key',
        status: 'error',
        message: resolvedKey.message,
        hint: resolvedKey.hint,
      });
    } else if (resolvedKey.kind === 'env') {
      results.push({
        target: 'wx',
        code: 'wx.private-key',
        status: 'pass',
        message: `WeChat private key provided via environment variable "${resolvedKey.envName}".`,
      });
    } else {
      const keyPath = resolvedKey.filePath;
      if (!(await isFile(keyPath))) {
        results.push({
          target: 'wx',
          code: 'wx.private-key',
          status: 'error',
          message: `WeChat private key file not found: ${keyPath}`,
          hint: 'Verify targets.wx.privateKeyPath points to a valid .key file, or switch to targets.wx.privateKeyEnv ("WX_PRIVATE_KEY").',
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.private-key',
          status: 'pass',
          message: `Found private key: ${keyPath}`,
        });

        const hygiene = await checkPrivateKeyGitHygiene(keyPath);
        if (hygiene === 'tracked') {
          results.push({
            target: 'wx',
            code: 'wx.private-key-security',
            status: 'warn',
            message: `SECURITY WARNING: WeChat private key "${keyPath}" is tracked by Git! Never commit private keys to source control.`,
            hint: 'Remove the key from Git, rotate it on mp.weixin.qq.com, and switch to targets.wx.privateKeyEnv ("WX_PRIVATE_KEY") or store it outside the repository.',
          });
        } else if (hygiene === 'unignored') {
          results.push({
            target: 'wx',
            code: 'wx.private-key-security',
            status: 'warn',
            message: `SECURITY WARNING: WeChat private key "${keyPath}" is inside a Git repository and is not ignored by .gitignore. Never commit private keys!`,
            hint: 'Add the key path to .gitignore, move the key outside the repository, or switch to targets.wx.privateKeyEnv ("WX_PRIVATE_KEY").',
          });
        }
      }
    }

    const sdkPath = tryResolveMiniprogramCi(ctx.configPath);
    const cliPath = await ctx.runner.which(target.cliPath, { cwd: ctx.configDir });
    const missingToolSeverity = ctx.dryRun ? 'warn' : 'error';

    if (target.uploadMode === 'sdk') {
      if (sdkPath) {
        results.push({
          target: 'wx',
          code: 'wx.ci-tool',
          status: 'pass',
          message: `miniprogram-ci SDK is available (${sdkPath}).`,
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.ci-tool',
          status: missingToolSeverity,
          message:
            'targets.wx.uploadMode is "sdk", but the "miniprogram-ci" Node package could not be resolved.',
          hint: 'Install with "npm i -D miniprogram-ci" or change targets.wx.uploadMode to "cli" / "auto".',
        });
      }
    } else if (target.uploadMode === 'cli') {
      if (cliPath) {
        results.push({
          target: 'wx',
          code: 'wx.ci-tool',
          status: 'pass',
          message: `miniprogram-ci CLI is available (${cliPath}).`,
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.ci-tool',
          status: missingToolSeverity,
          message: `targets.wx.uploadMode is "cli", but "${target.cliPath}" was not found.`,
          hint: 'Install miniprogram-ci on PATH, configure targets.wx.cliPath, or switch uploadMode to "sdk".',
        });
      }
    } else if (sdkPath || cliPath) {
      const modes: string[] = [];
      if (sdkPath) modes.push('SDK');
      if (cliPath) modes.push(`CLI: ${cliPath}`);
      results.push({
        target: 'wx',
        code: 'wx.ci-tool',
        status: 'pass',
        message: `miniprogram-ci is available (${modes.join(', ')}).`,
      });
    } else {
      results.push({
        target: 'wx',
        code: 'wx.ci-tool',
        status: missingToolSeverity,
        message: `miniprogram-ci not found as a Node dependency or on PATH ("${target.cliPath}").`,
        hint: 'Install with "npm i -D miniprogram-ci" before running a live deploy.',
      });
    }

    return results;
  },

  async prepare(ctx: AdapterContext): Promise<PrepareResult> {
    const target = ctx.config.targets.wx;
    if (!target) {
      throw new Error('WeChat target (targets.wx) is not configured.');
    }

    const projectPath = path.resolve(ctx.configDir, target.projectPath ?? target.outDir);
    if (!(await isDirectory(projectPath))) {
      throw new Error(`WeChat artifact directory not found: ${projectPath}`);
    }

    const actions: string[] = [];
    const configuredAppId = target.appid?.trim();

    if (configuredAppId) {
      const projectConfigPath = path.join(projectPath, 'project.config.json');
      let existing: Record<string, unknown> = {};

      if (await isFile(projectConfigPath)) {
        const parsed = await readJsonFile<Record<string, unknown>>(projectConfigPath);
        if (!parsed.ok) {
          throw new Error(`Cannot parse ${projectConfigPath}: ${parsed.error}`);
        }
        existing = parsed.data;
      } else {
        existing = {
          compileType: 'game',
          projectname: ctx.config.name,
        };
      }

      const updated: Record<string, unknown> = {
        ...existing,
        appid: configuredAppId,
      };
      if (!updated.projectname) {
        updated.projectname = ctx.config.name;
      }

      await writeJsonFile(projectConfigPath, updated);
      actions.push(`Injected appid "${configuredAppId}" into ${projectConfigPath}`);
    } else {
      actions.push(`Verified WeChat artifact directory ${projectPath}`);
    }

    return {
      target: 'wx',
      outDir: projectPath,
      actions,
    };
  },

  async deploy(ctx: AdapterContext): Promise<DeployResult> {
    const target = ctx.config.targets.wx;
    if (!target) {
      throw new Error('WeChat target (targets.wx) is not configured.');
    }

    const projectPath = path.resolve(ctx.configDir, target.projectPath ?? target.outDir);
    const projectConfigPath = path.join(projectPath, 'project.config.json');
    let appid = target.appid?.trim();
    if (!appid && (await isFile(projectConfigPath))) {
      const parsed = await readJsonFile<Record<string, unknown>>(projectConfigPath);
      if (parsed.ok && typeof parsed.data.appid === 'string') {
        appid = parsed.data.appid.trim();
      }
    }

    if (!appid) {
      throw new Error('WeChat appid is required for deployment.');
    }

    const resolvedKey = resolveWeChatPrivateKey(target, ctx.configDir);
    if (resolvedKey.kind === 'missing') {
      throw new Error(resolvedKey.message);
    }

    const effectiveSetting = target.setting ?? { es6: true };
    const sdkAvailable = tryResolveMiniprogramCi(ctx.configPath) !== null;
    const effectiveMode =
      target.uploadMode === 'auto' ? (sdkAvailable ? 'sdk' : 'cli') : target.uploadMode;

    const displayKeyPath =
      resolvedKey.kind === 'file'
        ? resolvedKey.filePath
        : `<temp-file-from-env:${resolvedKey.envName}>`;
    const privateKeySource =
      resolvedKey.kind === 'file' ? resolvedKey.filePath : `env:${resolvedKey.envName}`;

    const plannedCliArgs = buildMiniprogramCiArgs({
      projectPath,
      privateKeyPath: displayKeyPath,
      appid,
      version: ctx.version,
      desc: ctx.desc,
      robot: target.robot,
      ignores: target.ignores,
      setting: effectiveSetting,
    });

    const plannedCommand =
      effectiveMode === 'sdk'
        ? `miniprogram-ci SDK: Project({ appid: "${appid}", type: "miniGame", projectPath: "${projectPath}", privateKeyPath: "${displayKeyPath}", ignores: ${JSON.stringify(target.ignores)} }) -> upload({ version: "${ctx.version}", desc: ${JSON.stringify(ctx.desc)}, robot: ${target.robot}, setting: ${JSON.stringify(effectiveSetting)} })`
        : formatCommand(target.cliPath, plannedCliArgs);

    if (ctx.dryRun) {
      return {
        target: 'wx',
        dryRun: true,
        success: true,
        summary: `Would upload WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci (${effectiveMode})`,
        plannedCommands: [plannedCommand],
        details: {
          mode: effectiveMode,
          uploadMode: target.uploadMode,
          appid,
          projectPath,
          privateKeySource,
          version: ctx.version,
          desc: ctx.desc,
          robot: target.robot,
          ignores: target.ignores,
          setting: effectiveSetting,
          ...(effectiveMode === 'cli' ? { cliPath: target.cliPath, args: plannedCliArgs } : {}),
        },
      };
    }

    const inheritStdio = ctx.inheritStdio ?? true;

    const executeUploadWithKeyFile = async (actualKeyPath: string): Promise<DeployResult> => {
      if (effectiveMode === 'sdk') {
        const capturedLogs: string[] = [];
        const origLog = console.log;
        const origInfo = console.info;
        const origWarn = console.warn;
        if (!inheritStdio) {
          const capture = (...args: unknown[]) => {
            capturedLogs.push(args.map((a) => String(a)).join(' '));
          };
          console.log = capture;
          console.info = capture;
          console.warn = capture;
        }
        try {
          const ci = await loadMiniprogramCi(ctx.configPath);
          const project = new ci.Project({
            appid,
            type: 'miniGame',
            projectPath,
            privateKeyPath: actualKeyPath,
            ignores: target.ignores,
          });
          await ci.upload({
            project,
            version: ctx.version,
            desc: ctx.desc,
            robot: target.robot,
            setting: effectiveSetting,
          });
        } finally {
          if (!inheritStdio) {
            console.log = origLog;
            console.info = origInfo;
            console.warn = origWarn;
          }
        }
        return {
          target: 'wx',
          dryRun: false,
          success: true,
          summary: `Uploaded WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci SDK`,
          plannedCommands: [plannedCommand],
          details: {
            mode: 'sdk',
            privateKeySource,
            ignores: target.ignores,
            ...(!inheritStdio && capturedLogs.length > 0
              ? { stdout: capturedLogs.join('\n') }
              : {}),
          },
        };
      }

      const liveCliArgs = buildMiniprogramCiArgs({
        projectPath,
        privateKeyPath: actualKeyPath,
        appid,
        version: ctx.version,
        desc: ctx.desc,
        robot: target.robot,
        ignores: target.ignores,
        setting: effectiveSetting,
      });

      const result = await ctx.runner.exec(target.cliPath, liveCliArgs, {
        cwd: ctx.configDir,
        inheritStdio,
      });
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim();
        throw new Error(
          `miniprogram-ci upload exited with code ${result.exitCode}${detail ? `: ${detail}` : ''}`,
        );
      }

      return {
        target: 'wx',
        dryRun: false,
        success: true,
        summary: `Uploaded WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci CLI`,
        plannedCommands: [plannedCommand],
        details: {
          mode: 'cli',
          privateKeySource,
          ignores: target.ignores,
          ...(!inheritStdio && (result.stdout.trim() || result.stderr.trim())
            ? { stdout: result.stdout.trim(), stderr: result.stderr.trim() }
            : {}),
        },
      };
    };

    if (resolvedKey.kind === 'env') {
      return withTempPrivateKeyFile(resolvedKey.value, executeUploadWithKeyFile);
    }

    return executeUploadWithKeyFile(resolvedKey.filePath);
  },
};
