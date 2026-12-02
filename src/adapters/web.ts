import path from 'node:path';
import type { AdapterContext, CheckResult, DeployResult, PrepareResult } from '../types.js';
import { calculateDirectorySize, formatBytes, isDirectory, isFile } from '../utils/fs.js';
import { formatCommand } from '../utils/process.js';
import { createZipArchive } from '../utils/zip.js';
import type { PlatformAdapter } from './types.js';

export const webAdapter: PlatformAdapter = {
  id: 'web',
  aliases: ['html5'],
  name: 'Web (Cloudflare Pages / ZIP)',

  async check(ctx: AdapterContext): Promise<CheckResult[]> {
    const target = ctx.config.targets.web;
    if (!target) {
      return [
        {
          target: 'web',
          code: 'web.config',
          status: 'error',
          message: 'Web target (targets.web) is not configured.',
        },
      ];
    }

    const results: CheckResult[] = [];
    const outDir = path.resolve(ctx.configDir, target.outDir);

    if (!(await isDirectory(outDir))) {
      results.push({
        target: 'web',
        code: 'web.out-dir',
        status: 'error',
        message: `Artifact directory not found: ${outDir}`,
        hint: 'Run "minigame-ship build --targets web" or verify targets.web.outDir.',
      });
    } else {
      results.push({
        target: 'web',
        code: 'web.out-dir',
        status: 'pass',
        message: `Artifact directory exists: ${outDir}`,
      });

      const indexPath = path.join(outDir, 'index.html');
      if (!(await isFile(indexPath))) {
        results.push({
          target: 'web',
          code: 'web.index-html',
          status: 'error',
          message: `Required file missing: ${indexPath}`,
          hint: 'Static web deployments require an index.html entry file.',
        });
      } else {
        results.push({
          target: 'web',
          code: 'web.index-html',
          status: 'pass',
          message: 'Found index.html entry file.',
        });
      }
    }

    if (target.provider === 'cloudflare-pages') {
      if (!target.projectName) {
        results.push({
          target: 'web',
          code: 'web.project-name',
          status: 'error',
          message: 'targets.web.projectName is required when provider is "cloudflare-pages".',
          hint: 'Set targets.web.projectName to your Cloudflare Pages project name.',
        });
      } else {
        results.push({
          target: 'web',
          code: 'web.project-name',
          status: 'pass',
          message: `Cloudflare Pages project "${target.projectName}" is configured.`,
        });
      }

      const wranglerFound = await ctx.runner.which(target.wranglerPath, { cwd: ctx.configDir });
      if (wranglerFound) {
        results.push({
          target: 'web',
          code: 'web.cli',
          status: 'pass',
          message: `wrangler CLI available at ${wranglerFound}.`,
        });
      } else {
        results.push({
          target: 'web',
          code: 'web.cli',
          status: ctx.dryRun ? 'warn' : 'error',
          message: `wrangler CLI "${target.wranglerPath}" not found on PATH.`,
          hint: 'Install with "npm i -D wrangler" and authenticate via "wrangler login".',
        });
      }
    } else {
      const zipPath = path.resolve(
        ctx.configDir,
        target.zipOutputPath ?? path.join('dist', `${ctx.config.name}-web.zip`),
      );
      if (!zipPath.toLowerCase().endsWith('.zip')) {
        results.push({
          target: 'web',
          code: 'web.zip-output',
          status: 'warn',
          message: `ZIP output path "${zipPath}" does not end with .zip.`,
        });
      } else {
        results.push({
          target: 'web',
          code: 'web.zip-output',
          status: 'pass',
          message: `ZIP packaging enabled -> ${zipPath}`,
        });
      }
    }

    return results;
  },

  async prepare(ctx: AdapterContext): Promise<PrepareResult> {
    const target = ctx.config.targets.web;
    if (!target) {
      throw new Error('Web target (targets.web) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);
    if (!(await isDirectory(outDir))) {
      throw new Error(`Web artifact directory not found: ${outDir}`);
    }
    const indexPath = path.join(outDir, 'index.html');
    if (!(await isFile(indexPath))) {
      throw new Error(`Web artifact directory is missing index.html: ${indexPath}`);
    }

    return {
      target: 'web',
      outDir,
      actions: [`Verified static web artifact at ${outDir}`],
    };
  },

  async deploy(ctx: AdapterContext): Promise<DeployResult> {
    const target = ctx.config.targets.web;
    if (!target) {
      throw new Error('Web target (targets.web) is not configured.');
    }

    const outDir = path.resolve(ctx.configDir, target.outDir);

    if (target.provider === 'zip') {
      const zipPath = path.resolve(
        ctx.configDir,
        target.zipOutputPath ?? path.join('dist', `${ctx.config.name}-web.zip`),
      );
      const plannedCommand = `zip "${outDir}" -> "${zipPath}"`;

      if (ctx.dryRun) {
        const stats = await calculateDirectorySize(outDir);
        return {
          target: 'web',
          dryRun: true,
          success: true,
          summary: `Would package ${stats.fileCount} file(s) (${formatBytes(stats.totalBytes)}) into ${zipPath}`,
          plannedCommands: [plannedCommand],
          details: {
            provider: 'zip',
            outDir,
            zipPath,
            fileCount: stats.fileCount,
            totalBytes: stats.totalBytes,
          },
        };
      }

      const archive = await createZipArchive(outDir, zipPath);
      return {
        target: 'web',
        dryRun: false,
        success: true,
        summary: `Packaged ${archive.fileCount} file(s) (${formatBytes(archive.compressedBytes)}) into ${archive.outputPath}`,
        plannedCommands: [plannedCommand],
        details: {
          provider: 'zip',
          outDir,
          zipPath: archive.outputPath,
          fileCount: archive.fileCount,
          uncompressedBytes: archive.uncompressedBytes,
          compressedBytes: archive.compressedBytes,
        },
      };
    }

    if (!target.projectName) {
      throw new Error('targets.web.projectName is required for Cloudflare Pages deployment.');
    }

    const args = ['pages', 'deploy', outDir, '--project-name', target.projectName];
    if (target.branch) {
      args.push('--branch', target.branch);
    }
    if (ctx.desc) {
      args.push('--commit-message', ctx.desc);
    }

    const plannedCommand = formatCommand(target.wranglerPath, args);

    if (ctx.dryRun) {
      return {
        target: 'web',
        dryRun: true,
        success: true,
        summary: `Would deploy ${outDir} to Cloudflare Pages project "${target.projectName}"`,
        plannedCommands: [plannedCommand],
        details: {
          provider: 'cloudflare-pages',
          outDir,
          projectName: target.projectName,
          branch: target.branch,
        },
      };
    }

    const inheritStdio = ctx.inheritStdio ?? true;
    const result = await ctx.runner.exec(target.wranglerPath, args, {
      cwd: ctx.configDir,
      inheritStdio,
    });
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new Error(
        `wrangler pages deploy exited with code ${result.exitCode}${detail ? `: ${detail}` : ''}`,
      );
    }

    return {
      target: 'web',
      dryRun: false,
      success: true,
      summary: `Deployed ${outDir} to Cloudflare Pages project "${target.projectName}"`,
      plannedCommands: [plannedCommand],
      ...(!inheritStdio && (result.stdout.trim() || result.stderr.trim())
        ? { details: { stdout: result.stdout.trim(), stderr: result.stderr.trim() } }
        : {}),
    };
  },
};
