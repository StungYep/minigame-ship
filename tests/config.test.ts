import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  loadConfig,
  parseTargetsOption,
  selectTargets,
  validateConfigData,
} from '../src/config/loader.js';
import { createTempDir } from './helpers.js';

describe('config loading & schema validation', () => {
  it('loads a valid config and normalizes targets.wechat alias to targets.wx', async () => {
    const { dir, cleanup } = await createTempDir();
    try {
      const configPath = path.join(dir, 'minigame-ship.config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          name: 'pixel-quest',
          version: '0.5.0',
          targets: {
            wechat: {
              outDir: 'dist/wx',
              appid: 'wx1234567890abcdef',
              privateKeyPath: './private.wx.key',
            },
          },
        }),
        'utf8',
      );

      const loaded = await loadConfig(configPath);
      expect(loaded.config.name).toBe('pixel-quest');
      expect(loaded.config.version).toBe('0.5.0');
      expect(loaded.config.targets.wx).toBeDefined();
      expect(loaded.config.targets.wx?.outDir).toBe('dist/wx');
      expect(loaded.config.targets.wx?.maxMainPackageSizeMB).toBe(4);
      expect(loaded.config.targets.wx?.robot).toBe(1);
    } finally {
      await cleanup();
    }
  });

  it('throws ConfigError when config file does not exist', async () => {
    const { dir, cleanup } = await createTempDir();
    try {
      await expect(loadConfig(path.join(dir, 'missing.json'))).rejects.toThrow(ConfigError);
    } finally {
      await cleanup();
    }
  });

  it('throws ConfigError on invalid JSON', async () => {
    const { dir, cleanup } = await createTempDir();
    try {
      const brokenPath = path.join(dir, 'broken.json');
      await writeFile(brokenPath, '{ invalid json', 'utf8');
      await expect(loadConfig(brokenPath)).rejects.toThrow(/invalid JSON/i);
    } finally {
      await cleanup();
    }
  });

  it('rejects schema validation errors with clear issue paths', () => {
    expect(() =>
      validateConfigData({
        name: 'empty-targets',
        targets: {},
      }),
    ).toThrow(/At least one target/);

    expect(() =>
      validateConfigData({
        name: 'duplicate-wx',
        targets: {
          wx: { outDir: 'dist/wx' },
          wechat: { outDir: 'dist/wx' },
        },
      }),
    ).toThrow(/not both/);

    expect(() =>
      validateConfigData({
        name: 'bad-fields',
        unknownField: true,
        targets: {
          wx: {
            outDir: 'dist/wx',
            robot: 99,
            maxMainPackageSizeMB: -1,
          },
        },
      }),
    ).toThrow(ConfigError);
  });

  it('parses target lists with aliases and rejects unknown targets', () => {
    expect(parseTargetsOption('wechat,douyin,itch.io,html5,wx')).toEqual([
      'wx',
      'douyin',
      'itch',
      'web',
    ]);
    expect(() => parseTargetsOption('wx,steam')).toThrow(/Unknown target/);
  });

  it('selects enabled targets by default and errors when requesting unconfigured targets', () => {
    const config = validateConfigData({
      name: 'demo',
      targets: {
        wx: { enabled: true, outDir: 'dist/wx' },
        web: { enabled: false, outDir: 'dist/web', provider: 'zip' },
      },
    });

    expect(selectTargets(config)).toEqual(['wx']);
    expect(selectTargets(config, ['web'])).toEqual(['web']);
    expect(() => selectTargets(config, ['itch'])).toThrow(/not configured/);
  });

  it('rejects unverified targets.douyin.channel and accepts WeChat privateKeyEnv & package limit fields', () => {
    expect(() =>
      validateConfigData({
        name: 'bad-douyin',
        targets: {
          douyin: {
            outDir: 'dist/douyin',
            channel: 'beta',
          },
        },
      }),
    ).toThrow(ConfigError);

    const valid = validateConfigData({
      name: 'wx-env-config',
      targets: {
        wx: {
          outDir: 'dist/wx',
          appid: 'wx1234567890abcdef',
          privateKeyEnv: 'WX_PRIVATE_KEY',
        },
      },
    });
    expect(valid.targets.wx?.privateKeyEnv).toBe('WX_PRIVATE_KEY');
    expect(valid.targets.wx?.maxMainPackageSizeMB).toBe(4);
    expect(valid.targets.wx?.maxTotalPackageSizeMB).toBe(30);
    expect(valid.targets.wx?.maxIndependentSubpackageSizeMB).toBe(4);
  });
});
