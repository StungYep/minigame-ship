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
});
