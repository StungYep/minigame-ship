import type { NormalizedConfig } from './config/schema.js';

export type TargetId = 'wx' | 'douyin' | 'itch' | 'web';

export const ALL_TARGET_IDS: readonly TargetId[] = ['wx', 'douyin', 'itch', 'web'] as const;

export type CheckSeverity = 'pass' | 'warn' | 'error';

export interface CheckResult {
  target: TargetId | 'config';
  code: string;
  status: CheckSeverity;
  message: string;
  hint?: string;
  details?: Record<string, unknown>;
}

export interface PrepareResult {
  target: TargetId;
  outDir: string;
  actions: string[];
}

export interface DeployResult {
  target: TargetId;
  dryRun: boolean;
  success: boolean;
  skipped?: boolean;
  summary: string;
  plannedCommands: string[];
  details?: Record<string, unknown>;
}

export interface ExecCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  inheritStdio?: boolean;
}

export interface WhichOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  exec(command: string, args: string[], options?: ExecCommandOptions): Promise<ExecCommandResult>;
  execShell(command: string, options?: ExecCommandOptions): Promise<ExecCommandResult>;
  which(executable: string, options?: WhichOptions): Promise<string | null>;
}

export interface AdapterContext {
  config: NormalizedConfig;
  configPath: string;
  configDir: string;
  targetId: TargetId;
  version: string;
  desc: string;
  dryRun: boolean;
  inheritStdio?: boolean;
  runner: CommandRunner;
  log: (message: string) => void;
}
