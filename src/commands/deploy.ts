import { AdapterRegistry, createDefaultRegistry } from '../adapters/registry.js';
import { loadConfig, selectTargets } from '../config/loader.js';
import type {
  AdapterContext,
  CheckResult,
  CommandRunner,
  DeployResult,
  TargetId,
} from '../types.js';
import { createDefaultCommandRunner } from '../utils/process.js';

export interface DeployOptions {
  configPath?: string;
  targets?: TargetId[];
  version?: string;
  desc?: string;
  dryRun?: boolean;
  cwd?: string;
  registry?: AdapterRegistry;
  runner?: CommandRunner;
  log?: (message: string) => void;
}

export interface DeployRunResult {
  ok: boolean;
  dryRun: boolean;
  preflightPassed: boolean;
  configPath: string;
  targets: TargetId[];
  version: string;
  desc: string;
  checks: CheckResult[];
  results: DeployResult[];
}

export async function runDeploy(options: DeployOptions = {}): Promise<DeployRunResult> {
  const registry = options.registry ?? createDefaultRegistry();
  const runner = options.runner ?? createDefaultCommandRunner();
  const log = options.log ?? (() => {});
  const dryRun = Boolean(options.dryRun);

  const loaded = await loadConfig(options.configPath, options.cwd);
  const selectedTargets = selectTargets(loaded.config, options.targets);

  const version = options.version?.trim() || loaded.config.version;
  const desc = options.desc?.trim() || loaded.config.desc || `Deploy ${loaded.config.name} v${version}`;

  const checks: CheckResult[] = [
    {
      target: 'config',
      code: 'config.valid',
      status: 'pass',
      message: `Loaded valid configuration for "${loaded.config.name}" (${loaded.configPath}).`,
    },
  ];

  for (const targetId of selectedTargets) {
    const adapter = registry.get(targetId);
    if (!adapter) {
      checks.push({
        target: targetId,
        code: 'adapter.missing',
        status: 'error',
        message: `No adapter registered for target "${targetId}".`,
      });
      continue;
    }

    const ctx: AdapterContext = {
      config: loaded.config,
      configPath: loaded.configPath,
      configDir: loaded.configDir,
      targetId,
      version,
      desc,
      dryRun,
      runner,
      log,
    };

    const targetChecks = await adapter.check(ctx);
    checks.push(...targetChecks);
  }

  const hasBlockingError = checks.some((c) => c.status === 'error');
  if (hasBlockingError) {
    return {
      ok: false,
      dryRun,
      preflightPassed: false,
      configPath: loaded.configPath,
      targets: selectedTargets,
      version,
      desc,
      checks,
      results: [],
    };
  }

  const results: DeployResult[] = [];
  let allSucceeded = true;

  for (const targetId of selectedTargets) {
    const adapter = registry.get(targetId)!;
    const ctx: AdapterContext = {
      config: loaded.config,
      configPath: loaded.configPath,
      configDir: loaded.configDir,
      targetId,
      version,
      desc,
      dryRun,
      runner,
      log,
    };

    try {
      const deployResult = await adapter.deploy(ctx);
      results.push(deployResult);
      if (!deployResult.success) {
        allSucceeded = false;
      }
    } catch (err) {
      allSucceeded = false;
      results.push({
        target: targetId,
        dryRun,
        success: false,
        summary: (err as Error).message,
        plannedCommands: [],
      });
    }
  }

  return {
    ok: allSucceeded,
    dryRun,
    preflightPassed: true,
    configPath: loaded.configPath,
    targets: selectedTargets,
    version,
    desc,
    checks,
    results,
  };
}
