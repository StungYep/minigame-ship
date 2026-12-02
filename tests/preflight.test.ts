import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDoctor } from '../src/commands/doctor.js';
import { createFullFixture, createStubRunner } from './helpers.js';

const MB = 1024 * 1024;

describe('preflight checks (doctor)', () => {
  it('passes all checks on a valid multi-platform fixture', async () => {
    const fixture = await createFullFixture();
    const runner = createStubRunner(['miniprogram-ci', 'tmg', 'butler', 'wrangler']);

    try {
      const report = await runDoctor({ configPath: fixture.configPath, runner });
      expect(report.ok).toBe(true);
      expect(report.errorCount).toBe(0);
      expect(report.warnCount).toBe(0);
      expect(report.targets).toEqual(['wx', 'douyin', 'itch', 'web']);
    } finally {
      await fixture.cleanup();
    }
  });

  it('enforces WeChat 4MB main-package size limit (pass under limit, fail over limit)', async () => {
    const fixture = await createFullFixture();
    const runner = createStubRunner(['miniprogram-ci']);

    try {
      const wxDir = path.join(fixture.dir, 'dist', 'wx');
      const assetPath = path.join(wxDir, 'bundle.bin');

      // Under 4MB -> pass
      await writeFile(assetPath, Buffer.alloc(1 * MB));
      const passReport = await runDoctor({
        configPath: fixture.configPath,
        targets: ['wx'],
        runner,
      });
      const passSizeCheck = passReport.results.find((r) => r.code === 'wx.package-size');
      expect(passReport.ok).toBe(true);
      expect(passSizeCheck?.status).toBe('pass');

      // Over 4MB -> error
      await writeFile(assetPath, Buffer.alloc(4 * MB + 1024));
      const failReport = await runDoctor({
        configPath: fixture.configPath,
        targets: ['wx'],
        runner,
      });
      const failSizeCheck = failReport.results.find((r) => r.code === 'wx.package-size');
      expect(failReport.ok).toBe(false);
      expect(failSizeCheck?.status).toBe('error');
      expect(failSizeCheck?.message).toMatch(/exceeds WeChat 4 MB limit/);
    } finally {
      await fixture.cleanup();
    }
  });

  it('excludes declared WeChat subpackages from the 4MB main-package calculation', async () => {
    const fixture = await createFullFixture({
      wxGameJson: {
        deviceOrientation: 'portrait',
        subpackages: [{ name: 'level2', root: 'subpackages/level2' }],
      },
    });
    const runner = createStubRunner(['miniprogram-ci']);

    try {
      const wxDir = path.join(fixture.dir, 'dist', 'wx');
      const subDir = path.join(wxDir, 'subpackages', 'level2');
      await mkdir(subDir, { recursive: true });

      // 2MB main + 3MB subpackage = 5MB total, but only 2MB main -> passes 4MB main limit
      await writeFile(path.join(wxDir, 'main.bin'), Buffer.alloc(2 * MB));
      await writeFile(path.join(subDir, 'assets.bin'), Buffer.alloc(3 * MB));

      const report = await runDoctor({
        configPath: fixture.configPath,
        targets: ['wx'],
        runner,
      });
      const sizeCheck = report.results.find((r) => r.code === 'wx.package-size');
      expect(report.ok).toBe(true);
      expect(sizeCheck?.status).toBe('pass');
      expect(sizeCheck?.message).toMatch(/excluding .* in subpackages/);
    } finally {
      await fixture.cleanup();
    }
  });

  it('detects placeholder touristappid in config or project.config.json', async () => {
    const fixtureConfig = await createFullFixture({
      wxAppId: 'touristappid',
      wxProjectConfigAppId: 'touristappid',
    });
    const fixtureProjectFile = await createFullFixture({
      wxAppId: 'wx1234567890abcdef',
      wxProjectConfigAppId: 'touristappid',
    });
    const runner = createStubRunner(['miniprogram-ci']);

    try {
      const r1 = await runDoctor({
        configPath: fixtureConfig.configPath,
        targets: ['wx'],
        runner,
      });
      expect(r1.ok).toBe(false);
      expect(r1.results.find((r) => r.code === 'wx.appid')?.status).toBe('error');
      expect(r1.results.find((r) => r.code === 'wx.appid')?.message).toContain('touristappid');

      const r2 = await runDoctor({
        configPath: fixtureProjectFile.configPath,
        targets: ['wx'],
        runner,
      });
      expect(r2.ok).toBe(false);
      expect(r2.results.find((r) => r.code === 'wx.appid')?.status).toBe('error');
      expect(r2.results.find((r) => r.code === 'wx.appid')?.hint).toContain('minigame-ship build');
    } finally {
      await fixtureConfig.cleanup();
      await fixtureProjectFile.cleanup();
    }
  });

  it('reports blocking errors when required platform files or keys are missing', async () => {
    const fixture = await createFullFixture();
    const runner = createStubRunner();

    try {
      await rm(path.join(fixture.dir, 'dist', 'wx', 'game.json'));
      await rm(path.join(fixture.dir, 'dist', 'wx', 'project.config.json'));
      await rm(path.join(fixture.dir, 'private.wx.key'));
      await rm(path.join(fixture.dir, 'dist', 'douyin', 'game.json'));
      await rm(path.join(fixture.dir, 'dist', 'web', 'index.html'));

      const report = await runDoctor({ configPath: fixture.configPath, runner });
      expect(report.ok).toBe(false);

      const errorCodes = new Set(
        report.results.filter((r) => r.status === 'error').map((r) => r.code),
      );
      expect(errorCodes.has('wx.game-json')).toBe(true);
      expect(errorCodes.has('wx.project-config')).toBe(true);
      expect(errorCodes.has('wx.private-key')).toBe(true);
      expect(errorCodes.has('douyin.game-json')).toBe(true);
      expect(errorCodes.has('itch.index-html')).toBe(true);
      expect(errorCodes.has('web.index-html')).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });

  it('normalizes WeChat subpackage roots (./ and /) and enforces 30MB total & 4MB independent subpackage limits as pre-compile estimates', async () => {
    const fixture = await createFullFixture({
      wxGameJson: {
        deviceOrientation: 'portrait',
        subpackages: [
          { name: 'stage1', root: './subpackages/stage1/' },
          { name: 'indep1', root: '/subpackages/indep1', independent: true },
        ],
      },
      wxConfig: {
        maxMainPackageSizeMB: 4,
        maxTotalPackageSizeMB: 6,
        maxIndependentSubpackageSizeMB: 2,
      },
    });
    const runner = createStubRunner(['miniprogram-ci']);

    try {
      const wxDir = path.join(fixture.dir, 'dist', 'wx');
      const stage1Dir = path.join(wxDir, 'subpackages', 'stage1');
      const indepDir = path.join(wxDir, 'subpackages', 'indep1');
      await mkdir(stage1Dir, { recursive: true });
      await mkdir(indepDir, { recursive: true });

      // Main: 1MB (under 4MB), stage1: 3.5MB, indep1: 2.5MB (over 2MB independent limit), total: 7MB (over 6MB total limit)
      await writeFile(path.join(wxDir, 'main.bin'), Buffer.alloc(1 * MB));
      await writeFile(path.join(stage1Dir, 'level.bin'), Buffer.alloc(3.5 * MB));
      await writeFile(path.join(indepDir, 'indep.bin'), Buffer.alloc(2.5 * MB));

      const report = await runDoctor({
        configPath: fixture.configPath,
        targets: ['wx'],
        runner,
      });

      const mainCheck = report.results.find((r) => r.code === 'wx.package-size');
      const totalCheck = report.results.find((r) => r.code === 'wx.total-package-size');
      const indepCheck = report.results.find((r) => r.code === 'wx.independent-subpackage-size');

      expect(mainCheck?.status).toBe('pass');
      expect(mainCheck?.message).toMatch(/pre-compile estimate/i);
      expect(mainCheck?.message).toMatch(/excluding .* in subpackages/);

      expect(totalCheck?.status).toBe('error');
      expect(totalCheck?.message).toMatch(/pre-compile estimate/i);
      expect(totalCheck?.message).toMatch(/exceeds WeChat 6 MB total limit/);

      expect(indepCheck?.status).toBe('error');
      expect(indepCheck?.message).toMatch(/pre-compile estimate/i);
      expect(indepCheck?.message).toMatch(/Independent subpackage "indep1"/);
    } finally {
      await fixture.cleanup();
    }
  });

  it('requires project.config.json for Douyin and recommends tt-minigame-ide-cli when tmg is missing', async () => {
    const fixture = await createFullFixture();
    const runner = createStubRunner();

    try {
      await rm(path.join(fixture.dir, 'dist', 'douyin', 'project.config.json'));

      const report = await runDoctor({
        configPath: fixture.configPath,
        targets: ['douyin'],
        runner,
      });
      expect(report.ok).toBe(false);

      const projConfigCheck = report.results.find((r) => r.code === 'douyin.project-config');
      expect(projConfigCheck?.status).toBe('error');
      expect(projConfigCheck?.message).toContain('project.config.json');

      const cliCheck = report.results.find((r) => r.code === 'douyin.cli');
      expect(cliCheck?.status).toBe('warn');
      expect(cliCheck?.message).toContain('tt-minigame-ide-cli');
      expect(cliCheck?.hint).toContain('npm i -g tt-minigame-ide-cli');
      expect(cliCheck?.hint).not.toContain('npm i -g tt-ide-cli');
    } finally {
      await fixture.cleanup();
    }
  });

  it('supports WeChat privateKeyEnv and warns when privateKeyPath is inside a Git repo and unignored or tracked', async () => {
    const envVar = 'MINIGAME_SHIP_TEST_WX_KEY';
    const prevEnv = process.env[envVar];
    process.env[envVar] = '-----BEGIN RSA PRIVATE KEY-----\nTEST\n-----END RSA PRIVATE KEY-----';

    const envFixture = await createFullFixture({
      wxConfig: {
        privateKeyPath: undefined,
        privateKeyEnv: envVar,
      },
    });

    const gitFixture = await createFullFixture();
    const stubRunner = createStubRunner(['miniprogram-ci']);

    try {
      // 1. privateKeyEnv passes without needing privateKeyPath
      const envReport = await runDoctor({
        configPath: envFixture.configPath,
        targets: ['wx'],
        runner: stubRunner,
      });
      expect(envReport.ok).toBe(true);
      expect(envReport.results.find((r) => r.code === 'wx.private-key')?.status).toBe('pass');
      expect(envReport.results.find((r) => r.code === 'wx.private-key')?.message).toContain(envVar);
      expect(envReport.results.find((r) => r.code === 'wx.private-key-security')).toBeUndefined();

      // 2. Real git repo with unignored private.wx.key -> emits security warning
      const { createDefaultCommandRunner } = await import('../src/utils/process.js');
      const realRunner = createDefaultCommandRunner();
      const gitBin = await realRunner.which('git');
      if (gitBin) {
        await realRunner.exec(gitBin, ['init'], { cwd: gitFixture.dir });
      } else {
        await mkdir(path.join(gitFixture.dir, '.git'), { recursive: true });
      }

      const unignoredReport = await runDoctor({
        configPath: gitFixture.configPath,
        targets: ['wx'],
        runner: stubRunner,
      });
      const unignoredSec = unignoredReport.results.find((r) => r.code === 'wx.private-key-security');
      expect(unignoredSec?.status).toBe('warn');
      expect(unignoredSec?.message).toMatch(/not ignored by \.gitignore/i);

      // 3. Adding private.wx.key to .gitignore clears the warning
      await writeFile(path.join(gitFixture.dir, '.gitignore'), 'private.wx.key\n', 'utf8');
      const ignoredReport = await runDoctor({
        configPath: gitFixture.configPath,
        targets: ['wx'],
        runner: stubRunner,
      });
      expect(
        ignoredReport.results.find((r) => r.code === 'wx.private-key-security'),
      ).toBeUndefined();

      // 4. Force-tracked key in Git still triggers security warning
      if (gitBin) {
        await realRunner.exec(gitBin, ['add', '-f', 'private.wx.key'], { cwd: gitFixture.dir });
        const trackedReport = await runDoctor({
          configPath: gitFixture.configPath,
          targets: ['wx'],
          runner: stubRunner,
        });
        const trackedSec = trackedReport.results.find((r) => r.code === 'wx.private-key-security');
        expect(trackedSec?.status).toBe('warn');
        expect(trackedSec?.message).toMatch(/tracked by Git/i);
      }
    } finally {
      if (prevEnv === undefined) {
        delete process.env[envVar];
      } else {
        process.env[envVar] = prevEnv;
      }
      await envFixture.cleanup();
      await gitFixture.cleanup();
    }
  });
});
