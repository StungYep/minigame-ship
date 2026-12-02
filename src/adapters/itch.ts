import path from 'node:path';
import type { AdapterContext, CheckResult, DeployResult, PrepareResult } from '../types.js';
import { isDirectory, isFile } from '../utils/fs.js';
import { formatCommand } from '../utils/process.js';
import type { PlatformAdapter } from './types.js';

const ITCH_TARGET_PATTERN = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+:[a-zA-Z0-9._-]+$/;

export const itchAdapter: PlatformAdapter = {
  id: 'itch',
  aliases: ['itch.io'],
  name: 'itch.io',

  async check(ctx: AdapterContext): Promise<CheckResult[]> {
    const target = ctx.config.targets.itch;
    if (!target) {
      return [
        {
          target: 'itch',
          code: 'itch.config',
          status: 'error',
          message: 'itch.io target (targets.itch) is not configured.',
        },
      ];
    }

    const results: CheckResult[] = [];
    const outDir = path.resolve(ctx.configDir, target.outDir);

    if (!(await isDirectory(outDir))) {
      results.push({
        target: 'itch',
        code: 'itch.out-dir',
        status: 'error',
        message: `Artifact directory not found: ${outDir}`,
        hint: 'Run "minigame-ship build --targets itch" or verify targets.itch.outDir.',
      });
    } else {
      results.push({
        target: 'itch',
        code: 'itch.out-dir',
        status: 'pass',
        message: `Artifact directory exists: ${outDir}`,
      });

      const indexPath = path.join(outDir, 'index.html');
      if (!(await isFile(indexPath))) {
        results.push({
          target: 'itch',
          code: 'itch.index-html',
          status: 'error',
          message: `Required file missing: ${indexPath}`,
          hint: 'HTML5 builds uploaded to itch.io require an index.html entry file.',
        });
      } else {
        results.push({
          target: 'itch',
          code: 'itch.index-html',
          status: 'pass',
          message: 'Found index.html entry file.',
        });
      }
    }

    if (!ITCH_TARGET_PATTERN.test(target.target)) {
      results.push({
        target: 'itch',
        code: 'itch.target',
        status: 'error',
        message: `Invalid itch.io target "${target.target}". Expected format "user/game:channel".`,
        hint: 'Example: "stungyep/space-runner:html5".',
      });
    } else if (target.target.startsWith('your-username/')) {
      results.push({
        target: 'itch',
        code: 'itch.target',
        status: 'warn',
        message: `itch.io target "${target.target}" uses a placeholder username.`,
        hint: 'Update targets.itch.target with your actual itch.io username and game slug.',
      });
    } else {
      results.push({
        target: 'itch',
        code: 'itch.target',
        status: 'pass',
        message: `itch.io target "${target.target}" is valid.`,
      });
    }

    const butlerFound = await ctx.runner.which(target.butlerPath, { cwd: ctx.configDir });
    if (butlerFound) {
      results.push({
        target: 'itch',
        code: 'itch.cli',
        status: 'pass',
        message: `butler CLI available at ${butlerFound}.`,
      });
    } else {
      results.push({
        target: 'itch',
        code: 'itch.cli',
        status: ctx.dryRun ? 'warn' : 'error',
        message: `butler CLI "${target.butlerPath}" not found on PATH.`,
        hint: 'Install butler from https://itch.io/docs/butler/ and run "butler login".',
      });
    }

    return results;
  },

  async prepare(ctx: AdapterContext): Promise<PrepareResult> {
    const target = ctx.config.targets.itch;
    if (!target) {
      throw new Error('itch.io target (targets.itch) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);
    if (!(await isDirectory(outDir))) {
      throw new Error(`itch.io artifact directory not found: ${outDir}`);
    }
    const indexPath = path.join(outDir, 'index.html');
    if (!(await isFile(indexPath))) {
      throw new Error(`itch.io artifact directory is missing index.html: ${indexPath}`);
    }

    return {
      target: 'itch',
      outDir,
      actions: [`Verified itch.io HTML5 artifact at ${outDir}`],
    };
  },

  async deploy(ctx: AdapterContext): Promise<DeployResult> {
    const target = ctx.config.targets.itch;
    if (!target) {
      throw new Error('itch.io target (targets.itch) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);
    const userVersion = target.userVersion ?? ctx.version;
    const args = ['push', outDir, target.target, '--userversion', userVersion, ...target.extraArgs];
    const plannedCommand = formatCommand(target.butlerPath, args);

    if (ctx.dryRun) {
      return {
        target: 'itch',
        dryRun: true,
        success: true,
        summary: `Would push ${outDir} to itch.io (${target.target}) v${userVersion}`,
        plannedCommands: [plannedCommand],
        details: {
          outDir,
          target: target.target,
          userVersion,
        },
      };
    }

    const inheritStdio = ctx.inheritStdio ?? true;
    const result = await ctx.runner.exec(target.butlerPath, args, {
      cwd: ctx.configDir,
      inheritStdio,
    });
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new Error(
        `butler push exited with code ${result.exitCode}${detail ? `: ${detail}` : ''}`,
      );
    }

    return {
      target: 'itch',
      dryRun: false,
      success: true,
      summary: `Pushed ${outDir} to itch.io (${target.target}) v${userVersion}`,
      plannedCommands: [plannedCommand],
      ...(!inheritStdio && (result.stdout.trim() || result.stderr.trim())
        ? { details: { stdout: result.stdout.trim(), stderr: result.stderr.trim() } }
        : {}),
    };
  },
};
