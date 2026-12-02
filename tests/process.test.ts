import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultCommandRunner, findExecutable } from '../src/utils/process.js';
import { createTempDir } from './helpers.js';

const IS_WIN = process.platform === 'win32';

describe('cross-platform process execution & command injection defense', () => {
  it('resolves and executes a real platform shim from PATH without ENOENT and preserves adversarial arguments literally', async () => {
    const { dir, cleanup } = await createTempDir('minigame-ship-proc-');
    const runner = createDefaultCommandRunner();

    try {
      const binDir = path.join(dir, 'bin with spaces');
      await mkdir(binDir, { recursive: true });

      const scriptPath = path.join(binDir, 'echo-argv.mjs');
      await writeFile(
        scriptPath,
        'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
        'utf8',
      );

      const adversarialArgs = [
        'simple',
        'hello world with spaces',
        'v1.0 & echo INJECTED',
        'odd" & echo INJECTED',
        'pipe | echo INJECTED',
        'hello "quoted" value',
        '--flag=foo,bar;baz',
        IS_WIN ? '%COMSPEC%' : '$PATH',
      ];

      if (IS_WIN) {
        // 1. Standard npm cmd-shim + sibling extensionless POSIX shim (must resolve to .cmd, not POSIX script)
        const npmPosixShim = path.join(binDir, 'fake-npm-cli');
        const npmCmdShim = path.join(binDir, 'fake-npm-cli.cmd');
        await writeFile(npmPosixShim, '#!/bin/sh\necho SHOULD_NOT_RUN\n', 'utf8');
        await writeFile(
          npmCmdShim,
          [
            '@ECHO off',
            'GOTO start',
            ':find_dp0',
            'SET dp0=%~dp0',
            'EXIT /b',
            ':start',
            'SETLOCAL',
            'CALL :find_dp0',
            'SET "_prog=node"',
            'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\echo-argv.mjs" %*',
            '',
          ].join('\r\n'),
          'utf8',
        );

        // 2. Non-npm custom batch .cmd shim (exercises safe cmd.exe double-escaping path)
        const customCmdShim = path.join(binDir, 'fake-batch-cli.cmd');
        await writeFile(
          customCmdShim,
          [
            '@ECHO off',
            'SETLOCAL',
            'SET "TARGET=%~dp0\\echo-argv.mjs"',
            `"${process.execPath}" "%TARGET%" %*`,
            '',
          ].join('\r\n'),
          'utf8',
        );

        const customEnv: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}`,
        };

        // Bare command lookup must resolve .cmd, never the extensionless POSIX shim
        const foundNpm = await runner.which('fake-npm-cli', { env: customEnv });
        expect(foundNpm?.toLowerCase()).toBe(npmCmdShim.toLowerCase());

        const npmRes = await runner.exec('fake-npm-cli', adversarialArgs, { env: customEnv });
        expect(npmRes.exitCode).toBe(0);
        expect(JSON.parse(npmRes.stdout)).toEqual(adversarialArgs);

        const foundBatch = await runner.which('fake-batch-cli', { env: customEnv });
        expect(foundBatch?.toLowerCase()).toBe(customCmdShim.toLowerCase());

        const batchRes = await runner.exec('fake-batch-cli', adversarialArgs, { env: customEnv });
        expect(batchRes.exitCode).toBe(0);
        expect(JSON.parse(batchRes.stdout)).toEqual(adversarialArgs);
      } else {
        const shPath = path.join(binDir, 'fake-cli');
        await writeFile(
          shPath,
          `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
          'utf8',
        );
        await chmod(shPath, 0o755);

        const customEnv: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
        };

        const found = await runner.which('fake-cli', { env: customEnv });
        expect(found).toBe(shPath);

        const res = await runner.exec('fake-cli', adversarialArgs, { env: customEnv });
        expect(res.exitCode).toBe(0);
        expect(JSON.parse(res.stdout)).toEqual(adversarialArgs);
      }
    } finally {
      await cleanup();
    }
  });

  it('resolves CLI paths with separators consistently relative to options.cwd in both which() and exec()', async () => {
    const { dir, cleanup } = await createTempDir('minigame-ship-relpath-');
    const runner = createDefaultCommandRunner();

    try {
      const toolsDir = path.join(dir, 'tools');
      await mkdir(toolsDir, { recursive: true });
      const scriptPath = path.join(toolsDir, 'tool.mjs');
      await writeFile(
        scriptPath,
        'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
        'utf8',
      );

      if (IS_WIN) {
        await writeFile(
          path.join(toolsDir, 'my-tool.cmd'),
          `@ECHO off\r\n"${process.execPath}" "%~dp0\\tool.mjs" %*\r\n`,
          'utf8',
        );
      } else {
        const binPath = path.join(toolsDir, 'my-tool');
        await writeFile(
          binPath,
          `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
          'utf8',
        );
        await chmod(binPath, 0o755);
      }

      const found = await findExecutable('./tools/my-tool', { cwd: dir });
      expect(found).not.toBeNull();
      expect(found).toContain('my-tool');

      const execRes = await runner.exec('./tools/my-tool', ['arg 1', 'arg & 2'], { cwd: dir });
      expect(execRes.exitCode).toBe(0);
      expect(JSON.parse(execRes.stdout)).toEqual(['arg 1', 'arg & 2']);
    } finally {
      await cleanup();
    }
  });

  it.runIf(IS_WIN)('resolves and runs real npm on Windows without ENOENT', async () => {
    const runner = createDefaultCommandRunner();
    const npmPath = await runner.which('npm');
    expect(npmPath).not.toBeNull();
    expect(npmPath?.toLowerCase()).toMatch(/\.cmd$/);

    const res = await runner.exec('npm', ['--version']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it.runIf(IS_WIN)(
    'rejects newline characters passed to non-unwrapped Windows batch scripts',
    async () => {
      const { dir, cleanup } = await createTempDir('minigame-ship-newline-');
      const runner = createDefaultCommandRunner();

      try {
        const batPath = path.join(dir, 'echo.bat');
        await writeFile(batPath, '@ECHO off\r\necho %1\r\n', 'utf8');

        await expect(
          runner.exec(batPath, ['safe\r\necho INJECTED']),
        ).rejects.toThrow(/NUL or newline/i);
      } finally {
        await cleanup();
      }
    },
  );
});
