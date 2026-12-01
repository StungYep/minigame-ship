import { createRequire } from 'node:module';
import path from 'node:path';
import type { AdapterContext, CheckResult, DeployResult, PrepareResult } from '../types.js';
import {
  calculateDirectorySize,
  formatBytes,
  isDirectory,
  isFile,
  readJsonFile,
  writeJsonFile,
} from '../utils/fs.js';
import { formatCommand } from '../utils/process.js';
import type { PlatformAdapter } from './types.js';

const BYTES_PER_MB = 1024 * 1024;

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

function extractSubpackageRoots(gameJson: Record<string, unknown>): string[] {
  const rawList = gameJson.subpackages ?? gameJson.subPackages;
  if (!Array.isArray(rawList)) {
    return [];
  }
  const roots: string[] = [];
  for (const item of rawList) {
    if (item && typeof item === 'object' && 'root' in item && typeof item.root === 'string') {
      const trimmed = item.root.trim();
      if (trimmed.length > 0) {
        roots.push(trimmed);
      }
    }
  }
  return roots;
}

function isTouristAppId(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'touristappid';
}

function isTemplateAppId(value: string): boolean {
  return /^wx0+$/i.test(value) || /^your[_-]?appid$/i.test(value);
}

function buildMiniprogramCiArgs(params: {
  projectPath: string;
  privateKeyPath: string;
  appid: string;
  version: string;
  desc: string;
  robot: number;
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
    '--type',
    'miniGame',
  ];

  if (params.setting?.es6) {
    args.push('--enable-es6', 'true');
  }
  if (params.setting?.minify) {
    args.push('--enable-minify', 'true');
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

    let subpackageRoots: string[] = [];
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
          subpackageRoots = extractSubpackageRoots(gameJson.data);
          results.push({
            target: 'wx',
            code: 'wx.game-json',
            status: 'pass',
            message: `Found valid game.json${subpackageRoots.length > 0 ? ` (${subpackageRoots.length} subpackage(s))` : ''}.`,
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
        excludePrefixes: subpackageRoots,
        ignores: target.ignores,
      });
      const maxBytes = Math.floor(target.maxMainPackageSizeMB * BYTES_PER_MB);
      const subNote =
        size.subpackageBytes > 0
          ? ` (excluding ${formatBytes(size.subpackageBytes)} in subpackages)`
          : '';

      if (size.mainPackageBytes > maxBytes) {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'error',
          message: `Main package size ${formatBytes(size.mainPackageBytes)} exceeds WeChat ${target.maxMainPackageSizeMB} MB limit (${formatBytes(maxBytes)})${subNote}.`,
          hint: 'Move large assets/levels into WeChat subpackages or remote CDN bundles.',
          details: {
            mainPackageBytes: size.mainPackageBytes,
            maxBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
      } else if (size.mainPackageBytes > maxBytes * 0.9) {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'warn',
          message: `Main package size ${formatBytes(size.mainPackageBytes)} is approaching the ${target.maxMainPackageSizeMB} MB limit${subNote}.`,
          details: {
            mainPackageBytes: size.mainPackageBytes,
            maxBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.package-size',
          status: 'pass',
          message: `Main package size ${formatBytes(size.mainPackageBytes)} / ${target.maxMainPackageSizeMB} MB limit${subNote}.`,
          details: {
            mainPackageBytes: size.mainPackageBytes,
            maxBytes,
            totalBytes: size.totalBytes,
            subpackageBytes: size.subpackageBytes,
          },
        });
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

    if (!target.privateKeyPath) {
      results.push({
        target: 'wx',
        code: 'wx.private-key',
        status: 'error',
        message: 'targets.wx.privateKeyPath is not configured.',
        hint: 'Download your upload private key from mp.weixin.qq.com and set targets.wx.privateKeyPath.',
      });
    } else {
      const keyPath = path.resolve(ctx.configDir, target.privateKeyPath);
      if (!(await isFile(keyPath))) {
        results.push({
          target: 'wx',
          code: 'wx.private-key',
          status: 'error',
          message: `WeChat private key file not found: ${keyPath}`,
          hint: 'Verify targets.wx.privateKeyPath points to a valid .key file.',
        });
      } else {
        results.push({
          target: 'wx',
          code: 'wx.private-key',
          status: 'pass',
          message: `Found private key: ${keyPath}`,
        });
      }
    }

    const sdkPath = tryResolveMiniprogramCi(ctx.configPath);
    const cliPath = await ctx.runner.which(target.cliPath);
    if (sdkPath || cliPath) {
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
        status: 'warn',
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
    if (!target.privateKeyPath) {
      throw new Error('WeChat privateKeyPath is required for deployment.');
    }

    const privateKeyPath = path.resolve(ctx.configDir, target.privateKeyPath);
    const cliArgs = buildMiniprogramCiArgs({
      projectPath,
      privateKeyPath,
      appid,
      version: ctx.version,
      desc: ctx.desc,
      robot: target.robot,
      setting: target.setting,
    });
    const plannedCommand = formatCommand(target.cliPath, cliArgs);

    const sdkAvailable = tryResolveMiniprogramCi(ctx.configPath) !== null;
    const effectiveMode =
      target.uploadMode === 'auto' ? (sdkAvailable ? 'sdk' : 'cli') : target.uploadMode;

    if (ctx.dryRun) {
      return {
        target: 'wx',
        dryRun: true,
        success: true,
        summary: `Would upload WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci (${effectiveMode})`,
        plannedCommands: [plannedCommand],
        details: {
          mode: effectiveMode,
          appid,
          projectPath,
          privateKeyPath,
          version: ctx.version,
          desc: ctx.desc,
          robot: target.robot,
          ignores: target.ignores,
        },
      };
    }

    if (effectiveMode === 'sdk') {
      const ci = await loadMiniprogramCi(ctx.configPath);
      const project = new ci.Project({
        appid,
        type: 'miniGame',
        projectPath,
        privateKeyPath,
        ignores: target.ignores,
      });
      await ci.upload({
        project,
        version: ctx.version,
        desc: ctx.desc,
        robot: target.robot,
        setting: target.setting ?? { es6: true },
      });
      return {
        target: 'wx',
        dryRun: false,
        success: true,
        summary: `Uploaded WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci SDK`,
        plannedCommands: [plannedCommand],
      };
    }

    const result = await ctx.runner.exec(target.cliPath, cliArgs, {
      cwd: ctx.configDir,
      inheritStdio: true,
    });
    if (result.exitCode !== 0) {
      throw new Error(`miniprogram-ci upload exited with code ${result.exitCode}`);
    }

    return {
      target: 'wx',
      dryRun: false,
      success: true,
      summary: `Uploaded WeChat Mini Game (${appid}) v${ctx.version} via miniprogram-ci CLI`,
      plannedCommands: [plannedCommand],
    };
  },
};
