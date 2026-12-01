import { AdapterRegistry, createDefaultRegistry } from '../adapters/registry.js';
import { ConfigError, loadConfig, selectTargets } from '../config/loader.js';
import type { AdapterContext, CheckResult, CommandRunner, TargetId } from '../types.js';
import { createDefaultCommandRunner } from '../utils/process.js';

export interface DoctorOptions {
  configPath?: string;
  targets?: TargetId[];
  cwd?: string;
  strict?: boolean;
  registry?: AdapterRegistry;
  runner?: CommandRunner;
  log?: (message: string) => void;
}

export interface DoctorResult {
  ok: boolean;
  configPath?: string;
  targets: TargetId[];
  results: CheckResult[];
  passCount: number;
  warnCount: number;
  errorCount: number;
}

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorResult> {
  const registry = options.registry ?? createDefaultRegistry();
  const runner = options.runner ?? createDefaultCommandRunner();
  const log = options.log ?? (() => {});
  const results: CheckResult[] = [];

  let loaded;
  try {
    loaded = await loadConfig(options.configPath, options.cwd);
  } catch (err) {
    if (err instanceof ConfigError) {
      const issues = err.issues.length > 0 ? err.issues : [err.message];
      for (const issue of issues) {
        results.push({
          target: 'config',
          code: 'config.valid',
          status: 'error',
          message: issue,
        });
      }
      return {
        ok: false,
        targets: [],
        results,
        passCount: 0,
        warnCount: 0,
        errorCount: results.length,
      };
    }
    throw err;
  }

  results.push({
    target: 'config',
    code: 'config.valid',
    status: 'pass',
    message: `Loaded valid configuration for "${loaded.config.name}" (${loaded.configPath}).`,
  });

  let selectedTargets: TargetId[];
  try {
    selectedTargets = selectTargets(loaded.config, options.targets);
  } catch (err) {
    if (err instanceof ConfigError) {
      results.push({
        target: 'config',
        code: 'config.targets',
        status: 'error',
        message: err.message,
      });
      return {
        ok: false,
        configPath: loaded.configPath,
        targets: [],
        results,
        passCount: 1,
        warnCount: 0,
        errorCount: 1,
      };
    }
    throw err;
  }

  const version = loaded.config.version;
  const desc = loaded.config.desc ?? `Deploy ${loaded.config.name} v${version}`;

  for (const targetId of selectedTargets) {
    const adapter = registry.get(targetId);
    if (!adapter) {
      results.push({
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
      dryRun: true,
      runner,
      log,
    };

    const targetResults = await adapter.check(ctx);
    results.push(...targetResults);
  }

  const passCount = results.filter((r) => r.status === 'pass').length;
  const warnCount = results.filter((r) => r.status === 'warn').length;
  const errorCount = results.filter((r) => r.status === 'error').length;
  const ok = errorCount === 0 && (!options.strict || warnCount === 0);

  return {
    ok,
    configPath: loaded.configPath,
    targets: selectedTargets,
    results,
    passCount,
    warnCount,
    errorCount,
  };
}
