import path from 'node:path';
import type { AdapterContext, CheckResult, DeployResult, PrepareResult } from '../types.js';
import { isDirectory, isFile, readJsonFile, writeJsonFile } from '../utils/fs.js';
import { formatCommand } from '../utils/process.js';
import type { PlatformAdapter } from './types.js';

export const douyinAdapter: PlatformAdapter = {
  id: 'douyin',
  aliases: ['tt', 'bytedance'],
  name: 'Douyin Mini Game',

  async check(ctx: AdapterContext): Promise<CheckResult[]> {
    const target = ctx.config.targets.douyin;
    if (!target) {
      return [
        {
          target: 'douyin',
          code: 'douyin.config',
          status: 'error',
          message: 'Douyin target (targets.douyin) is not configured.',
        },
      ];
    }

    const results: CheckResult[] = [];
    const outDir = path.resolve(ctx.configDir, target.outDir);
    let fileAppId: string | undefined;

    if (!(await isDirectory(outDir))) {
      results.push({
        target: 'douyin',
        code: 'douyin.out-dir',
        status: 'error',
        message: `Artifact directory not found: ${outDir}`,
        hint: 'Run "minigame-ship build --targets douyin" or verify targets.douyin.outDir.',
      });
    } else {
      results.push({
        target: 'douyin',
        code: 'douyin.out-dir',
        status: 'pass',
        message: `Artifact directory exists: ${outDir}`,
      });

      const gameJsonPath = path.join(outDir, 'game.json');
      if (!(await isFile(gameJsonPath))) {
        results.push({
          target: 'douyin',
          code: 'douyin.game-json',
          status: 'error',
          message: `Required file missing: ${gameJsonPath}`,
          hint: 'Douyin Mini Games require a game.json manifest in the artifact directory.',
        });
      } else {
        const parsed = await readJsonFile<Record<string, unknown>>(gameJsonPath);
        if (!parsed.ok || typeof parsed.data !== 'object' || parsed.data === null) {
          results.push({
            target: 'douyin',
            code: 'douyin.game-json',
            status: 'error',
            message: `Invalid JSON in ${gameJsonPath}: ${parsed.ok ? 'root must be an object' : parsed.error}`,
          });
        } else {
          results.push({
            target: 'douyin',
            code: 'douyin.game-json',
            status: 'pass',
            message: 'Found valid game.json.',
          });
        }
      }

      const projectConfigPath = path.join(outDir, 'project.config.json');
      if (!(await isFile(projectConfigPath))) {
        results.push({
          target: 'douyin',
          code: 'douyin.project-config',
          status: 'error',
          message: `Required file missing: ${projectConfigPath}`,
          hint: 'Add project.config.json to the Douyin artifact root or run "minigame-ship build --targets douyin" with targets.douyin.appid configured.',
        });
      } else {
        const parsed = await readJsonFile<Record<string, unknown>>(projectConfigPath);
        if (!parsed.ok || typeof parsed.data !== 'object' || parsed.data === null) {
          results.push({
            target: 'douyin',
            code: 'douyin.project-config',
            status: 'error',
            message: `Invalid JSON in ${projectConfigPath}: ${parsed.ok ? 'root must be an object' : parsed.error}`,
          });
        } else {
          if (typeof parsed.data.appid === 'string') {
            fileAppId = parsed.data.appid.trim();
          }
          results.push({
            target: 'douyin',
            code: 'douyin.project-config',
            status: 'pass',
            message: 'Found valid project.config.json.',
          });
        }
      }
    }

    const configAppId = target.appid?.trim();
    const effectiveAppId = configAppId || fileAppId;
    if (effectiveAppId) {
      if (/^touristappid$/i.test(effectiveAppId)) {
        results.push({
          target: 'douyin',
          code: 'douyin.appid',
          status: 'error',
          message: `Placeholder appid "${effectiveAppId}" detected for Douyin target.`,
          hint: 'Set your real Douyin Mini Game AppID from developer.open-douyin.com.',
        });
      } else if (/^tt0+$/i.test(effectiveAppId)) {
        results.push({
          target: 'douyin',
          code: 'douyin.appid',
          status: 'warn',
          message: `Douyin appid "${effectiveAppId}" looks like a placeholder.`,
          hint: 'Set your real Douyin Mini Game AppID from developer.open-douyin.com.',
        });
      } else if (configAppId && fileAppId && configAppId !== fileAppId) {
        results.push({
          target: 'douyin',
          code: 'douyin.appid',
          status: 'warn',
          message: `Config appid (${configAppId}) differs from project.config.json (${fileAppId}).`,
          hint: 'Run "minigame-ship build --targets douyin" to sync project.config.json.',
        });
      } else {
        results.push({
          target: 'douyin',
          code: 'douyin.appid',
          status: 'pass',
          message: `Douyin appid "${effectiveAppId}" is configured.`,
        });
      }
    }

    const cliFound = await ctx.runner.which(target.cliPath, { cwd: ctx.configDir });

    if (cliFound) {
      results.push({
        target: 'douyin',
        code: 'douyin.cli',
        status: 'pass',
        message: `Douyin CLI available at ${cliFound}.`,
      });
    } else {
      results.push({
        target: 'douyin',
        code: 'douyin.cli',
        status: ctx.dryRun ? 'warn' : 'error',
        message: `Douyin CLI "${target.cliPath}" (from tt-minigame-ide-cli) not found on PATH.`,
        hint: 'Install with "npm i -g tt-minigame-ide-cli" and log in via "tmg login" before live deploy.',
      });
    }

    return results;
  },

  async prepare(ctx: AdapterContext): Promise<PrepareResult> {
    const target = ctx.config.targets.douyin;
    if (!target) {
      throw new Error('Douyin target (targets.douyin) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);
    if (!(await isDirectory(outDir))) {
      throw new Error(`Douyin artifact directory not found: ${outDir}`);
    }

    const actions: string[] = [];
    const configuredAppId = target.appid?.trim();
    const projectConfigPath = path.join(outDir, 'project.config.json');

    if (configuredAppId) {
      let existing: Record<string, unknown> = {};
      if (await isFile(projectConfigPath)) {
        const parsed = await readJsonFile<Record<string, unknown>>(projectConfigPath);
        if (!parsed.ok) {
          throw new Error(`Cannot parse ${projectConfigPath}: ${parsed.error}`);
        }
        existing = parsed.data;
      } else {
        existing = {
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
      actions.push(`Verified Douyin artifact directory ${outDir}`);
    }

    return {
      target: 'douyin',
      outDir,
      actions,
    };
  },

  async deploy(ctx: AdapterContext): Promise<DeployResult> {
    const target = ctx.config.targets.douyin;
    if (!target) {
      throw new Error('Douyin target (targets.douyin) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);
    const args = ['upload', outDir, '-v', ctx.version, '-c', ctx.desc];

    if (target.qrcodeOutput) {
      args.push('-o', path.resolve(ctx.configDir, target.qrcodeOutput));
    }

    const plannedCommand = formatCommand(target.cliPath, args);

    if (ctx.dryRun) {
      return {
        target: 'douyin',
        dryRun: true,
        success: true,
        summary: `Would upload Douyin Mini Game v${ctx.version} via tt-minigame-ide-cli (${target.cliPath})`,
        plannedCommands: [plannedCommand],
        details: {
          outDir,
          version: ctx.version,
          desc: ctx.desc,
          ...(target.qrcodeOutput
            ? { qrcodeOutput: path.resolve(ctx.configDir, target.qrcodeOutput) }
            : {}),
        },
      };
    }

    const inheritStdio = ctx.inheritStdio ?? true;
    const result = await ctx.runner.exec(target.cliPath, args, {
      cwd: ctx.configDir,
      inheritStdio,
    });
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new Error(
        `${target.cliPath} upload exited with code ${result.exitCode}${detail ? `: ${detail}` : ''}`,
      );
    }

    return {
      target: 'douyin',
      dryRun: false,
      success: true,
      summary: `Uploaded Douyin Mini Game v${ctx.version} via ${target.cliPath}`,
      plannedCommands: [plannedCommand],
      ...(!inheritStdio && (result.stdout.trim() || result.stderr.trim())
        ? { details: { stdout: result.stdout.trim(), stderr: result.stderr.trim() } }
        : {}),
    };
  },
};
