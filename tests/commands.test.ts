import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runBuild } from '../src/commands/build.js';
import { runDeploy } from '../src/commands/deploy.js';
import { runInit } from '../src/commands/init.js';
import { loadConfig } from '../src/config/loader.js';
import { runCli } from '../src/program.js';
import { isFile } from '../src/utils/fs.js';
import { createFullFixture, createStubRunner, createTempDir } from './helpers.js';

describe('CLI command orchestration', () => {
  it('init creates a valid starter config and refuses to overwrite without --force', async () => {
    const { dir, cleanup } = await createTempDir();

    try {
      const first = await runInit({ dir, name: 'star-hopper' });
      expect(first.overwritten).toBe(false);
      expect(await isFile(first.configPath)).toBe(true);

      const loaded = await loadConfig(first.configPath);
      expect(loaded.config.name).toBe('star-hopper');
      expect(loaded.config.targets.wx).toBeDefined();
      expect(loaded.config.targets.douyin).toBeDefined();
      expect(loaded.config.targets.itch).toBeDefined();
      expect(loaded.config.targets.web).toBeDefined();

      // Refuses overwrite without force
      await expect(runInit({ dir })).rejects.toThrow(/already exists/i);

      // Overwrites with force
      const second = await runInit({ dir, name: 'star-hopper-v2', force: true });
      expect(second.overwritten).toBe(true);
      const reloaded = await loadConfig(second.configPath);
      expect(reloaded.config.name).toBe('star-hopper-v2');
    } finally {
      await cleanup();
    }
  });

  it('build runs configured build commands and injects configured appid into project.config.json', async () => {
    const fixture = await createFullFixture({
      wxAppId: 'wx9988776655443322',
      wxProjectConfigAppId: 'touristappid',
      extraConfig: {
        build: {
          command: 'echo building-game',
          cwd: '.',
        },
      },
    });
    const runner = createStubRunner();

    try {
      const result = await runBuild({
        configPath: fixture.configPath,
        targets: ['wx'],
        runner,
      });

      expect(runner.shellCalls).toEqual(['echo building-game']);
      expect(result.results).toHaveLength(1);
      expect(result.results[0]?.actions[0]).toContain('wx9988776655443322');

      const projectConfigRaw = await readFile(
        path.join(fixture.dir, 'dist', 'wx', 'project.config.json'),
        'utf8',
      );
      const projectConfig = JSON.parse(projectConfigRaw) as Record<string, unknown>;
      expect(projectConfig.appid).toBe('wx9988776655443322');
      expect(projectConfig.compileType).toBe('game');
      expect(projectConfig.setting).toEqual({ es6: true });
    } finally {
      await fixture.cleanup();
    }
  });

  it('deploy --dry-run orchestrates preflight and returns exact upload plans across all 4 adapters without external execution', async () => {
    const fixture = await createFullFixture();
    const runner = createStubRunner();

    try {
      const result = await runDeploy({
        configPath: fixture.configPath,
        version: '2.0.1',
        desc: 'Release v2.0.1',
        dryRun: true,
        runner,
      });

      expect(result.ok).toBe(true);
      expect(result.dryRun).toBe(true);
      expect(result.preflightPassed).toBe(true);
      expect(runner.execCalls).toHaveLength(0);
      expect(result.results).toHaveLength(4);

      const byTarget = new Map(result.results.map((r) => [r.target, r]));

      expect(byTarget.get('wx')?.plannedCommands[0]).toContain('miniprogram-ci upload');
      expect(byTarget.get('wx')?.plannedCommands[0]).toContain('--appid wx1234567890abcdef');
      expect(byTarget.get('wx')?.plannedCommands[0]).toContain('--uv 2.0.1');

      expect(byTarget.get('douyin')?.plannedCommands[0]).toContain('tmg upload');
      expect(byTarget.get('douyin')?.plannedCommands[0]).toContain('-v 2.0.1');

      expect(byTarget.get('itch')?.plannedCommands[0]).toContain('butler push');
      expect(byTarget.get('itch')?.plannedCommands[0]).toContain('stungyep/fixture-game:html5');

      expect(byTarget.get('web')?.plannedCommands[0]).toContain('wrangler pages deploy');
      expect(byTarget.get('web')?.plannedCommands[0]).toContain('--project-name fixture-game');
    } finally {
      await fixture.cleanup();
    }
  });

  it('deploy aborts before adapter execution when preflight checks fail', async () => {
    const fixture = await createFullFixture({
      wxAppId: 'touristappid',
      wxProjectConfigAppId: 'touristappid',
    });
    const runner = createStubRunner();

    try {
      const result = await runDeploy({
        configPath: fixture.configPath,
        targets: ['wx'],
        dryRun: true,
        runner,
      });

      expect(result.ok).toBe(false);
      expect(result.preflightPassed).toBe(false);
      expect(result.results).toHaveLength(0);
      expect(runner.execCalls).toHaveLength(0);
    } finally {
      await fixture.cleanup();
    }
  });

  it('web adapter zip provider plans without writing in dry-run and writes a valid zip archive in live mode', async () => {
    const fixture = await createFullFixture({ webProvider: 'zip' });
    const runner = createStubRunner();
    const expectedZipPath = path.join(fixture.dir, 'dist', 'fixture-game-web.zip');

    try {
      const dryResult = await runDeploy({
        configPath: fixture.configPath,
        targets: ['web'],
        dryRun: true,
        runner,
      });
      expect(dryResult.ok).toBe(true);
      expect(dryResult.results[0]?.plannedCommands[0]).toContain('zip');
      expect(await isFile(expectedZipPath)).toBe(false);

      const liveResult = await runDeploy({
        configPath: fixture.configPath,
        targets: ['web'],
        dryRun: false,
        runner,
      });
      expect(liveResult.ok).toBe(true);
      expect(await isFile(expectedZipPath)).toBe(true);

      const bytes = await readFile(expectedZipPath);
      // Verify PKZIP local file header magic bytes: PK\x03\x04
      expect(bytes[0]).toBe(0x50);
      expect(bytes[1]).toBe(0x4b);
      expect(bytes[2]).toBe(0x03);
      expect(bytes[3]).toBe(0x04);
      expect(bytes.toString('utf8')).toContain('index.html');
    } finally {
      await fixture.cleanup();
    }
  });

  it('CLI routes deploy --version and --desc to deploy subcommand instead of root --version', async () => {
    const fixture = await createFullFixture();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;

    try {
      await runCli([
        'node',
        'minigame-ship',
        'deploy',
        '--config',
        fixture.configPath,
        '--version',
        '3.4.5',
        '--desc',
        'CLI option test',
        '--dry-run',
        '--json',
      ]);

      expect(process.exitCode ?? 0).toBe(0);
      const output = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
      const parsed = JSON.parse(output) as {
        ok: boolean;
        dryRun: boolean;
        version: string;
        desc: string;
        results: { target: string }[];
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.dryRun).toBe(true);
      expect(parsed.version).toBe('3.4.5');
      expect(parsed.desc).toBe('CLI option test');
      expect(parsed.results.map((r) => r.target)).toEqual(['wx', 'douyin', 'itch', 'web']);
    } finally {
      logSpy.mockRestore();
      process.exitCode = prevExitCode;
      await fixture.cleanup();
    }
  });
});
