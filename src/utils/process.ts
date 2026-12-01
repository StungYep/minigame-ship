import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import type { CommandRunner, ExecCommandOptions, ExecCommandResult } from '../types.js';

export function formatCommand(command: string, args: string[]): string {
  const quoteArg = (value: string): string => {
    if (value.length === 0) {
      return '""';
    }
    if (/^[a-zA-Z0-9_./:\\=+-]+$/.test(value)) {
      return value;
    }
    return `"${value.replace(/"/g, '\\"')}"`;
  };
  return [quoteArg(command), ...args.map(quoteArg)].join(' ');
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    await access(
      candidate,
      process.platform === 'win32' ? constants.F_OK : constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

export async function findExecutable(executable: string): Promise<string | null> {
  if (!executable.trim()) {
    return null;
  }

  const isWin = process.platform === 'win32';
  const pathExts = isWin
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .filter(Boolean)
        .map((ext) => ext.toLowerCase())
    : [''];

  const hasSeparator = executable.includes('/') || executable.includes('\\');
  if (hasSeparator) {
    if (await isExecutableFile(executable)) {
      return path.resolve(executable);
    }
    if (isWin && !path.extname(executable)) {
      for (const ext of pathExts) {
        const withExt = `${executable}${ext}`;
        if (await isExecutableFile(withExt)) {
          return path.resolve(withExt);
        }
      }
    }
    return null;
  }

  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const hasExt = path.extname(executable).length > 0;

  for (const dir of dirs) {
    const candidates = isWin && !hasExt
      ? [path.join(dir, executable), ...pathExts.map((ext) => path.join(dir, `${executable}${ext}`))]
      : [path.join(dir, executable)];

    for (const candidate of candidates) {
      if (await isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

export function createDefaultCommandRunner(): CommandRunner {
  return {
    exec(
      command: string,
      args: string[],
      options: ExecCommandOptions = {},
    ): Promise<ExecCommandResult> {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env ?? process.env,
          stdio: options.inheritStdio ? 'inherit' : 'pipe',
          shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(command),
        });

        let stdout = '';
        let stderr = '';

        child.stdout?.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });

        child.on('error', (err) => {
          reject(err);
        });

        child.on('close', (code) => {
          resolve({
            exitCode: code ?? 1,
            stdout,
            stderr,
          });
        });
      });
    },

    execShell(command: string, options: ExecCommandOptions = {}): Promise<ExecCommandResult> {
      return new Promise((resolve, reject) => {
        const child = spawn(command, {
          cwd: options.cwd,
          env: options.env ?? process.env,
          stdio: options.inheritStdio ? 'inherit' : 'pipe',
          shell: true,
        });

        let stdout = '';
        let stderr = '';

        child.stdout?.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });

        child.on('error', (err) => {
          reject(err);
        });

        child.on('close', (code) => {
          resolve({
            exitCode: code ?? 1,
            stdout,
            stderr,
          });
        });
      });
    },

    which(executable: string): Promise<string | null> {
      return findExecutable(executable);
    },
  };
}
