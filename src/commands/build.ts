import path from 'node:path';
import { AdapterRegistry, createDefaultRegistry } from '../adapters/registry.js';
import { loadConfig, selectTargets } from '../config/loader.js';
import type { AdapterContext, CommandRunner, PrepareResult, TargetId } from '../types.js';
import { createDefaultCommandRunner } from '../utils/process.js';

export interface BuildOptions {
  configPath?: string;
  targets?: TargetId[];
  cwd?: string;
  registry?: AdapterRegistry;
  runner?: CommandRunner;
  inheritStdio?: boolean;
  log?: (message: string) => void;
}

export interface BuildResult {
  configPath: string;
  targets: TargetId[];
  executedCommands: string[];
  results: PrepareResult[];
}

export async function runBuild(options: BuildOptions = {}): Promise<BuildResult> {
  const registry = options.registry ?? createDefaultRegistry();
  const runner = options.runner ?? createDefaultCommandRunner();
  const log = options.log ?? (() => {});
  const inheritStdio = options.inheritStdio ?? false;

  const loaded = await loadConfig(options.configPath, options.cwd);
  const selectedTargets = selectTargets(loaded.config, options.targets);
  const executedCommands: string[] = [];

  const globalCommands: string[] = [];
  if (loaded.config.build?.command) {
    globalCommands.push(loaded.config.build.command);
  }
  if (loaded.config.build?.commands) {
    globalCommands.push(...loaded.config.build.commands);
  }

  const buildCwd = path.resolve(loaded.configDir, loaded.config.build?.cwd ?? '.');

  for (const cmd of globalCommands) {
    log(`Running build command: ${cmd}`);
    const execRes = await runner.execShell(cmd, { cwd: buildCwd, inheritStdio });
    executedCommands.push(cmd);
    if (execRes.exitCode !== 0) {
      const detail = execRes.stderr.trim() || execRes.stdout.trim();
      throw new Error(
        `Build command failed (exit code ${execRes.exitCode}): ${cmd}${detail ? `\n${detail}` : ''}`,
      );
    }
  }

  const results: PrepareResult[] = [];
  const version = loaded.config.version;
  const desc = loaded.config.desc ?? `Deploy ${loaded.config.name} v${version}`;

  for (const targetId of selectedTargets) {
    const adapter = registry.get(targetId);
    if (!adapter) {
      throw new Error(`No adapter registered for target "${targetId}".`);
    }

    const targetConfig = loaded.config.targets[targetId];
    if (targetConfig?.buildCommand) {
      log(`Running [${targetId}] build command: ${targetConfig.buildCommand}`);
      const execRes = await runner.execShell(targetConfig.buildCommand, {
        cwd: loaded.configDir,
        inheritStdio,
      });
      executedCommands.push(targetConfig.buildCommand);
      if (execRes.exitCode !== 0) {
        const detail = execRes.stderr.trim() || execRes.stdout.trim();
        throw new Error(
          `Build command for target "${targetId}" failed (exit code ${execRes.exitCode}): ${targetConfig.buildCommand}${detail ? `\n${detail}` : ''}`,
        );
      }
    }

    const ctx: AdapterContext = {
      config: loaded.config,
      configPath: loaded.configPath,
      configDir: loaded.configDir,
      targetId,
      version,
      desc,
      dryRun: false,
      runner,
      log,
    };

    const prepared = await adapter.prepare(ctx);
    results.push(prepared);
  }

  return {
    configPath: loaded.configPath,
    targets: selectedTargets,
    executedCommands,
    results,
  };
}
