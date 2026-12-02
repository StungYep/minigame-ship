import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runBuild } from '../src/commands/build.js';
import { runDeploy } from '../src/commands/deploy.js';
import { runInit } from '../src/commands/init.js';
import { loadConfig } from '../src/config/loader.js';
import { runCli } from '../src/program.js';
import { isFile } from '../src/utils/fs.js';
import { formatDeployReport } from '../src/utils/reporter.js';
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
      expect(loaded.config.targets.wx?.privateKeyEnv).toBe('WX_PRIVATE_KEY');
      expect(loaded.config.targets.wx?.privateKeyPath).toBeUndefined();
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
      expect(byTarget.get('wx')?.plannedCommands[0]).toContain('--project-type miniGame');
      expect(byTarget.get('wx')?.plannedCommands[0]).not.toContain('--type miniGame');
      expect(byTarget.get('wx')?.plannedCommands[0]).toContain(
        '--project-ignores "node_modules/**/*"',
      );

      expect(byTarget.get('douyin')?.plannedCommands[0]).toContain('tmg upload');
      expect(byTarget.get('douyin')?.plannedCommands[0]).toContain('-v 2.0.1');
      expect(byTarget.get('douyin')?.plannedCommands[0]).not.toContain('--channel');
      expect(byTarget.get('douyin')?.summary).toContain('tt-minigame-ide-cli');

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

  it('WeChat dry-run accurately reflects uploadMode sdk vs cli including ignores and effective args', async () => {
    const sdkFixture = await createFullFixture({
      wxConfig: {
        uploadMode: 'sdk',
        ignores: ['node_modules/**/*', '**/*.map'],
        setting: { es6: true, minify: true },
      },
    });
    const cliFixture = await createFullFixture({
      wxConfig: {
        uploadMode: 'cli',
        ignores: ['node_modules/**/*', '**/*.map'],
        setting: { es6: true, minify: true },
      },
    });
    const runner = createStubRunner();

    try {
      const sdkRes = await runDeploy({
        configPath: sdkFixture.configPath,
        targets: ['wx'],
        dryRun: true,
        runner,
      });
      expect(sdkRes.ok).toBe(true);
      expect(sdkRes.results[0]?.summary).toContain('(sdk)');
      expect(sdkRes.results[0]?.plannedCommands[0]).toContain('miniprogram-ci SDK:');
      expect(sdkRes.results[0]?.plannedCommands[0]).toContain('**/*.map');
      expect(sdkRes.results[0]?.details?.mode).toBe('sdk');
      expect(sdkRes.results[0]?.details?.ignores).toEqual(['node_modules/**/*', '**/*.map']);

      const cliRes = await runDeploy({
        configPath: cliFixture.configPath,
        targets: ['wx'],
        dryRun: true,
        runner,
      });
      expect(cliRes.ok).toBe(true);
      expect(cliRes.results[0]?.summary).toContain('(cli)');
      expect(cliRes.results[0]?.plannedCommands[0]).toContain('--project-type miniGame');
      expect(cliRes.results[0]?.plannedCommands[0]).toContain(
        '--project-ignores "node_modules/**/*"',
      );
      expect(cliRes.results[0]?.plannedCommands[0]).toContain('--project-ignores "**/*.map"');
      expect(cliRes.results[0]?.plannedCommands[0]).toContain('--enable-minify true');
      expect(cliRes.results[0]?.details?.mode).toBe('cli');
    } finally {
      await sdkFixture.cleanup();
      await cliFixture.cleanup();
    }
  });

  it('WeChat privateKeyEnv writes a 0600 temp file during live deploy and cleans it up in finally (on success and error)', async () => {
    const envVar = 'MINIGAME_SHIP_TEST_LIVE_KEY';
    const prevEnv = process.env[envVar];
    process.env[envVar] = '-----BEGIN RSA PRIVATE KEY-----\\nSECRET-KEY-LINE\\n-----END RSA PRIVATE KEY-----';

    const fixture = await createFullFixture({
      wxConfig: {
        privateKeyPath: undefined,
        privateKeyEnv: envVar,
        uploadMode: 'cli',
      },
    });

    try {
      let seenKeyPath = '';
      let seenKeyContents = '';
      let seenKeyMode = 0;

      const okRunner = createStubRunner(['miniprogram-ci'], {
        async execHandler(_cmd, args) {
          const pkpIndex = args.indexOf('--pkp');
          seenKeyPath = args[pkpIndex + 1] ?? '';
          seenKeyContents = await readFile(seenKeyPath, 'utf8');
          seenKeyMode = (await stat(seenKeyPath)).mode & 0o777;
          return { exitCode: 0, stdout: 'uploaded', stderr: '' };
        },
      });

      const okRes = await runDeploy({
        configPath: fixture.configPath,
        targets: ['wx'],
        dryRun: false,
        runner: okRunner,
      });
      expect(okRes.ok).toBe(true);
      expect(seenKeyPath).not.toBe('');
      expect(seenKeyContents).toBe(
        '-----BEGIN RSA PRIVATE KEY-----\nSECRET-KEY-LINE\n-----END RSA PRIVATE KEY-----',
      );
      if (process.platform !== 'win32') {
        expect(seenKeyMode).toBe(0o600);
      }
      // Temp key file must be removed after upload completes
      expect(await isFile(seenKeyPath)).toBe(false);
      // Planned command must not leak raw key material
      expect(okRes.results[0]?.plannedCommands[0]).not.toContain('SECRET-KEY-LINE');
      expect(okRes.results[0]?.plannedCommands[0]).toContain(`<temp-file-from-env:${envVar}>`);

      // Also verify cleanup when upload fails
      let failedKeyPath = '';
      const failRunner = createStubRunner(['miniprogram-ci'], {
        async execHandler(_cmd, args) {
          const pkpIndex = args.indexOf('--pkp');
          failedKeyPath = args[pkpIndex + 1] ?? '';
          expect(await isFile(failedKeyPath)).toBe(true);
          return { exitCode: 1, stdout: '', stderr: 'auth failed' };
        },
      });

      const failRes = await runDeploy({
        configPath: fixture.configPath,
        targets: ['wx'],
        dryRun: false,
        runner: failRunner,
      });
      expect(failRes.ok).toBe(false);
      expect(failedKeyPath).not.toBe('');
      expect(await isFile(failedKeyPath)).toBe(false);
    } finally {
      if (prevEnv === undefined) {
        delete process.env[envVar];
      } else {
        process.env[envVar] = prevEnv;
      }
      await fixture.cleanup();
    }
  });

  it('live deploy fails closed BEFORE uploading any target when required CLI or SDK is missing', async () => {
    const cliFixture = await createFullFixture({
      wxConfig: { uploadMode: 'cli' },
    });
    const sdkFixture = await createFullFixture({
      wxConfig: { uploadMode: 'sdk' },
    });

    try {
      // Missing miniprogram-ci CLI blocks even though itch/douyin/web CLIs exist
      const runnerMissingWxCli = createStubRunner(['tmg', 'butler', 'wrangler']);
      const res1 = await runDeploy({
        configPath: cliFixture.configPath,
        dryRun: false,
        runner: runnerMissingWxCli,
      });
      expect(res1.ok).toBe(false);
      expect(res1.preflightPassed).toBe(false);
      expect(res1.results).toHaveLength(0);
      expect(runnerMissingWxCli.execCalls).toHaveLength(0);
      expect(res1.checks.find((c) => c.code === 'wx.ci-tool')?.status).toBe('error');

      // Missing miniprogram-ci SDK package blocks even if CLI is present
      const runnerMissingWxSdk = createStubRunner(['miniprogram-ci', 'tmg', 'butler', 'wrangler']);
      const res2 = await runDeploy({
        configPath: sdkFixture.configPath,
        targets: ['wx', 'itch'],
        dryRun: false,
        runner: runnerMissingWxSdk,
      });
      expect(res2.ok).toBe(false);
      expect(res2.preflightPassed).toBe(false);
      expect(res2.results).toHaveLength(0);
      expect(runnerMissingWxSdk.execCalls).toHaveLength(0);
      expect(res2.checks.find((c) => c.code === 'wx.ci-tool')?.status).toBe('error');

      // Missing wrangler blocks live deploy before running itch
      const runnerMissingWrangler = createStubRunner(['butler']);
      const res3 = await runDeploy({
        configPath: cliFixture.configPath,
        targets: ['itch', 'web'],
        dryRun: false,
        runner: runnerMissingWrangler,
      });
      expect(res3.ok).toBe(false);
      expect(res3.preflightPassed).toBe(false);
      expect(runnerMissingWrangler.execCalls).toHaveLength(0);
      expect(res3.checks.find((c) => c.code === 'web.cli')?.status).toBe('error');
    } finally {
      await cliFixture.cleanup();
      await sdkFixture.cleanup();
    }
  });

  it('deploy --fail-fast stops remaining targets on first failure and reports per-target outcomes', async () => {
    const fixture = await createFullFixture();

    try {
      const makeRunner = () =>
        createStubRunner(['miniprogram-ci', 'tmg', 'butler', 'wrangler'], {
          execHandler(command) {
            if (command === 'tmg') {
              return { exitCode: 2, stdout: '', stderr: 'network timeout' };
            }
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          },
        });

      // With --fail-fast: wx succeeds, douyin fails, itch & web are skipped and never executed
      const ffRunner = makeRunner();
      const ffRes = await runDeploy({
        configPath: fixture.configPath,
        targets: ['wx', 'douyin', 'itch', 'web'],
        dryRun: false,
        failFast: true,
        runner: ffRunner,
      });
      expect(ffRes.ok).toBe(false);
      expect(ffRes.failFast).toBe(true);
      expect(ffRes.skippedTargets).toEqual(['itch', 'web']);
      expect(ffRunner.execCalls.map((c) => c.command)).toEqual(['miniprogram-ci', 'tmg']);
      expect(ffRes.results.map((r) => ({ t: r.target, ok: r.success, skip: Boolean(r.skipped) }))).toEqual([
        { t: 'wx', ok: true, skip: false },
        { t: 'douyin', ok: false, skip: false },
        { t: 'itch', ok: false, skip: true },
        { t: 'web', ok: false, skip: true },
      ]);
      const reportText = formatDeployReport(ffRes.results, false);
      expect(reportText).toContain('1 succeeded (wx)');
      expect(reportText).toContain('1 failed (douyin)');
      expect(reportText).toContain('2 skipped (itch, web)');

      // Without --fail-fast: continues to itch and web after douyin fails
      const continueRunner = makeRunner();
      const continueRes = await runDeploy({
        configPath: fixture.configPath,
        targets: ['wx', 'douyin', 'itch', 'web'],
        dryRun: false,
        failFast: false,
        runner: continueRunner,
      });
      expect(continueRes.ok).toBe(false);
      expect(continueRes.skippedTargets).toEqual([]);
      expect(continueRunner.execCalls.map((c) => c.command)).toEqual([
        'miniprogram-ci',
        'tmg',
        'butler',
        'wrangler',
      ]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('deploy --json isolates noisy child-process stdout/stderr so real process stdout stays valid JSON', async () => {
    const isWin = process.platform === 'win32';
    const toolsSubdir = 'fake-tools';
    const fixture = await createFullFixture({
      itchConfig: {
        butlerPath: `./${toolsSubdir}/noisy-butler`,
      },
    });

    try {
      const toolsDir = path.join(fixture.dir, toolsSubdir);
      await mkdir(toolsDir, { recursive: true });
      const scriptPath = path.join(toolsDir, 'noisy.mjs');
      await writeFile(
        scriptPath,
        'console.log("NOISY STDOUT BANNER NOT JSON");\nconsole.error("NOISY STDERR WARNING");\n',
        'utf8',
      );

      if (isWin) {
        await writeFile(
          path.join(toolsDir, 'noisy-butler.cmd'),
          `@ECHO off\r\n"${process.execPath}" "%~dp0\\noisy.mjs" %*\r\n`,
          'utf8',
        );
      } else {
        const shPath = path.join(toolsDir, 'noisy-butler');
        await writeFile(
          shPath,
          `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
          'utf8',
        );
        await chmod(shPath, 0o755);
      }

      // Spawn the real CLI as a separate process so OS fd 1 (stdout) is verified end-to-end
      const { createDefaultCommandRunner } = await import('../src/utils/process.js');
      const realRunner = createDefaultCommandRunner();
      const repoRoot = path.resolve(process.cwd());
      const cliRes = await realRunner.exec(
        './node_modules/.bin/tsx',
        [
          'src/cli.ts',
          'deploy',
          '--config',
          fixture.configPath,
          '--targets',
          'itch',
          '--json',
        ],
        { cwd: repoRoot },
      );

      expect(cliRes.exitCode).toBe(0);
      expect(cliRes.stderr.trim()).toBe('');
      // Must parse strictly as valid JSON with zero leading/trailing banner pollution
      const parsed = JSON.parse(cliRes.stdout) as {
        ok: boolean;
        results: { target: string; success: boolean; details?: { stdout?: string; stderr?: string } }[];
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.results).toHaveLength(1);
      expect(parsed.results[0]?.target).toBe('itch');
      expect(parsed.results[0]?.details?.stdout).toContain('NOISY STDOUT BANNER NOT JSON');
      expect(parsed.results[0]?.details?.stderr).toContain('NOISY STDERR WARNING');
    } finally {
      await fixture.cleanup();
    }
  });
});
