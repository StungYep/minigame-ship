import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CommandRunner, ExecCommandResult } from '../src/types.js';

export interface TempFixture {
  dir: string;
  configPath: string;
  cleanup: () => Promise<void>;
}

export async function createTempDir(prefix = 'minigame-ship-test-'): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export async function createFullFixture(
  overrides: {
    wxAppId?: string;
    wxProjectConfigAppId?: string;
    wxGameJson?: Record<string, unknown>;
    wxConfig?: Record<string, unknown>;
    douyinConfig?: Record<string, unknown>;
    itchConfig?: Record<string, unknown>;
    webProvider?: 'cloudflare-pages' | 'zip';
    extraConfig?: Record<string, unknown>;
  } = {},
): Promise<TempFixture> {
  const { dir, cleanup } = await createTempDir();

  const wxDir = path.join(dir, 'dist', 'wx');
  const douyinDir = path.join(dir, 'dist', 'douyin');
  const webDir = path.join(dir, 'dist', 'web');

  await mkdir(wxDir, { recursive: true });
  await mkdir(douyinDir, { recursive: true });
  await mkdir(webDir, { recursive: true });

  await writeFile(
    path.join(wxDir, 'game.json'),
    JSON.stringify(overrides.wxGameJson ?? { deviceOrientation: 'portrait' }, null, 2),
    'utf8',
  );
  await writeFile(
    path.join(wxDir, 'project.config.json'),
    JSON.stringify(
      {
        compileType: 'game',
        projectname: 'fixture-game',
        appid: overrides.wxProjectConfigAppId ?? overrides.wxAppId ?? 'wx-test-fixture-id',
        setting: { es6: true },
      },
      null,
      2,
    ),
    'utf8',
  );
  await writeFile(path.join(wxDir, 'game.js'), 'console.log("hello wechat");\n', 'utf8');
  await writeFile(path.join(dir, 'private.wx.key'), 'DUMMY-PRIVATE-KEY\n', 'utf8');

  await writeFile(
    path.join(douyinDir, 'game.json'),
    JSON.stringify({ deviceOrientation: 'portrait' }, null, 2),
    'utf8',
  );
  await writeFile(
    path.join(douyinDir, 'project.config.json'),
    JSON.stringify(
      {
        projectname: 'fixture-game',
        appid: 'tt-test-fixture-id',
      },
      null,
      2,
    ),
    'utf8',
  );
  await writeFile(path.join(douyinDir, 'game.js'), 'console.log("hello douyin");\n', 'utf8');

  await writeFile(
    path.join(webDir, 'index.html'),
    '<!doctype html><html><body><canvas id="game"></canvas></body></html>\n',
    'utf8',
  );
  await writeFile(path.join(webDir, 'main.js'), 'console.log("hello web");\n', 'utf8');

  const configPath = path.join(dir, 'minigame-ship.config.json');
  const config = {
    name: 'fixture-game',
    version: '1.2.0',
    targets: {
      wx: {
        enabled: true,
        outDir: 'dist/wx',
        appid: overrides.wxAppId ?? 'wx-test-fixture-id',
        privateKeyPath: './private.wx.key',
        maxMainPackageSizeMB: 4,
        robot: 1,
        ignores: ['node_modules/**/*'],
        ...(overrides.wxConfig ?? {}),
      },
      douyin: {
        enabled: true,
        outDir: 'dist/douyin',
        appid: 'tt-test-fixture-id',
        cliPath: 'tmg',
        ...(overrides.douyinConfig ?? {}),
      },
      itch: {
        enabled: true,
        outDir: 'dist/web',
        target: 'stungyep/fixture-game:html5',
        butlerPath: 'butler',
        ...(overrides.itchConfig ?? {}),
      },
      web:
        overrides.webProvider === 'zip'
          ? {
              enabled: true,
              outDir: 'dist/web',
              provider: 'zip',
              zipOutputPath: 'dist/fixture-game-web.zip',
            }
          : {
              enabled: true,
              outDir: 'dist/web',
              provider: 'cloudflare-pages',
              projectName: 'fixture-game',
              branch: 'main',
              wranglerPath: 'wrangler',
            },
    },
    ...(overrides.extraConfig ?? {}),
  };

  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  return { dir, configPath, cleanup };
}

export function createStubRunner(
  availableTools: string[] = [],
  options: {
    execHandler?: (
      command: string,
      args: string[],
      execOpts?: { cwd?: string; inheritStdio?: boolean },
    ) => Promise<ExecCommandResult> | ExecCommandResult;
  } = {},
): CommandRunner & {
  execCalls: { command: string; args: string[]; cwd?: string; inheritStdio?: boolean }[];
  shellCalls: string[];
} {
  const execCalls: { command: string; args: string[]; cwd?: string; inheritStdio?: boolean }[] = [];
  const shellCalls: string[] = [];
  const toolSet = new Set(availableTools);

  return {
    execCalls,
    shellCalls,
    async exec(command: string, args: string[], execOpts = {}): Promise<ExecCommandResult> {
      execCalls.push({
        command,
        args,
        cwd: execOpts.cwd,
        inheritStdio: execOpts.inheritStdio,
      });
      if (options.execHandler) {
        return options.execHandler(command, args, execOpts);
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async execShell(command: string): Promise<ExecCommandResult> {
      shellCalls.push(command);
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async which(executable: string): Promise<string | null> {
      return toolSet.has(executable) ? `/usr/local/bin/${executable}` : null;
    },
  };
}
