import { spawn } from 'node:child_process';
import { access, constants, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CommandRunner, ExecCommandOptions, ExecCommandResult, WhichOptions } from '../types.js';

const WINDOWS_CMD_META_RE = /([()[\]%!^"`<>&|;, *?=])/g;
const WINDOWS_BATCH_EXT_RE = /\.(cmd|bat)$/i;
const CONTROL_CHAR_RE = /[\0\r\n]/;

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

function getEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (key in env) {
    return env[key];
  }
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const stats = await stat(candidate);
    if (!stats.isFile()) {
      return false;
    }
    await access(
      candidate,
      process.platform === 'win32' ? constants.F_OK : constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

function getWindowsPathExts(env: NodeJS.ProcessEnv): string[] {
  const raw = getEnvValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD';
  const exts = raw
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith('.') && ext.length > 1);
  return exts.length > 0 ? exts : ['.com', '.exe', '.bat', '.cmd'];
}

export async function findExecutable(
  executable: string,
  options: WhichOptions = {},
): Promise<string | null> {
  const trimmed = executable.trim();
  if (!trimmed) {
    return null;
  }

  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const isWin = process.platform === 'win32';
  const pathExts = isWin ? getWindowsPathExts(env) : [''];
  const ext = path.extname(trimmed).toLowerCase();
  const hasKnownWinExt = isWin && ext.length > 0 && pathExts.includes(ext);

  const hasSeparator =
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    (isWin && /^[a-zA-Z]:/.test(trimmed));

  if (hasSeparator) {
    const resolvedBase = path.resolve(cwd, trimmed);
    const candidates =
      isWin && !hasKnownWinExt
        ? pathExts.map((pathExt) => `${resolvedBase}${pathExt}`)
        : [resolvedBase];

    for (const candidate of candidates) {
      if (await isExecutableFile(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  const pathEnv = getEnvValue(env, 'PATH') ?? '';
  const dirs = pathEnv
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  for (const dir of dirs) {
    const candidates =
      isWin && !hasKnownWinExt
        ? pathExts.map((pathExt) => path.join(dir, `${trimmed}${pathExt}`))
        : [path.join(dir, trimmed)];

    for (const candidate of candidates) {
      if (await isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * Unwraps standard npm/pnpm Node.js `.cmd` shims to their target JS entrypoint so
 * they can be executed directly with `process.execPath` and `shell: false`,
 * completely bypassing `cmd.exe` parsing and metacharacter hazards.
 */
async function unwrapNodeCmdShim(cmdFilePath: string): Promise<string | null> {
  let content: string;
  try {
    const fileStat = await stat(cmdFilePath);
    if (!fileStat.isFile() || fileStat.size > 16 * 1024) {
      return null;
    }
    content = await readFile(cmdFilePath, 'utf8');
  } catch {
    return null;
  }

  const shimDir = path.dirname(cmdFilePath);

  // Standard npm/pnpm cmd-shim format:
  // endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\..\pkg\bin.js" %*
  if (content.includes('endLocal & goto #_undefined_#')) {
    const match = content.match(/"%_prog%"\s+"%dp0%\\?([^"\r\n]+\.(?:[cm]?js))"\s+%\*\s*$/im);
    if (match?.[1]) {
      const target = path.resolve(shimDir, match[1]);
      if (await isExecutableFile(target)) {
        return target;
      }
    }
  }

  // Minimal wrapper shim containing only boilerplate directives and a single node invocation
  const significantLines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^@?echo\s+off$/i.test(line) &&
        !/^rem(?:\s|$)/i.test(line) &&
        !line.startsWith('::') &&
        !/^setlocal$/i.test(line) &&
        !/^endlocal$/i.test(line),
    );

  if (significantLines.length === 1) {
    const line = significantLines[0]!;
    const match = line.match(
      /^(?:"?node(?:\.exe)?"?|"%~dp0\\?node\.exe")\s+"%~dp0\\?([^"\r\n]+\.(?:[cm]?js))"\s+%\*\s*$/i,
    );
    if (match?.[1]) {
      const target = path.resolve(shimDir, match[1]);
      if (await isExecutableFile(target)) {
        return target;
      }
    }
  }

  return null;
}

function escapeCmdCommand(cmdPath: string): string {
  return cmdPath.replace(WINDOWS_CMD_META_RE, '^$1');
}

function escapeCmdBatchArg(arg: string): string {
  // 1. Escape backslashes and double quotes for Windows CommandLineToArgvW.
  let escaped = arg.replace(/(\\*)"/g, '$1$1\\"');
  escaped = escaped.replace(/(\\*)$/, '$1$1');
  escaped = `"${escaped}"`;
  // 2. Double-escape cmd.exe metacharacters so both the outer `cmd /c` parser
  //    and inner batch `%*` expansion preserve literal values without execution.
  escaped = escaped.replace(WINDOWS_CMD_META_RE, '^$1');
  escaped = escaped.replace(WINDOWS_CMD_META_RE, '^$1');
  return escaped;
}

function spawnAndCollect(
  executable: string,
  args: string[],
  spawnOptions: {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    inheritStdio?: boolean;
    shell?: boolean;
    windowsVerbatimArguments?: boolean;
  },
): Promise<ExecCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: spawnOptions.cwd,
      env: spawnOptions.env,
      stdio: spawnOptions.inheritStdio ? 'inherit' : 'pipe',
      shell: spawnOptions.shell ?? false,
      windowsVerbatimArguments: spawnOptions.windowsVerbatimArguments,
      windowsHide: true,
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
}

export function createDefaultCommandRunner(): CommandRunner {
  return {
    async exec(
      command: string,
      args: string[],
      options: ExecCommandOptions = {},
    ): Promise<ExecCommandResult> {
      const env = options.env ?? process.env;
      const resolved = await findExecutable(command, { cwd: options.cwd, env });
      const executable = resolved ?? command;

      if (process.platform === 'win32' && WINDOWS_BATCH_EXT_RE.test(executable)) {
        const unwrappedScript = await unwrapNodeCmdShim(executable);
        if (unwrappedScript) {
          return spawnAndCollect(process.execPath, [unwrappedScript, ...args], {
            cwd: options.cwd,
            env,
            inheritStdio: options.inheritStdio,
            shell: false,
          });
        }

        if (CONTROL_CHAR_RE.test(executable) || args.some((arg) => CONTROL_CHAR_RE.test(arg))) {
          throw new Error(
            'Arguments containing NUL or newline characters cannot be safely executed via Windows batch scripts.',
          );
        }

        const comspec = getEnvValue(env, 'ComSpec') || 'cmd.exe';
        const cmdLine = [escapeCmdCommand(executable), ...args.map(escapeCmdBatchArg)].join(' ');
        return spawnAndCollect(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
          cwd: options.cwd,
          env,
          inheritStdio: options.inheritStdio,
          shell: false,
          windowsVerbatimArguments: true,
        });
      }

      return spawnAndCollect(executable, args, {
        cwd: options.cwd,
        env,
        inheritStdio: options.inheritStdio,
        shell: false,
      });
    },

    execShell(command: string, options: ExecCommandOptions = {}): Promise<ExecCommandResult> {
      const env = options.env ?? process.env;
      return new Promise((resolve, reject) => {
        const child = spawn(command, {
          cwd: options.cwd,
          env,
          stdio: options.inheritStdio ? 'inherit' : 'pipe',
          shell: true,
          windowsHide: true,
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

    which(executable: string, options?: WhichOptions): Promise<string | null> {
      return findExecutable(executable, options);
    },
  };
}
