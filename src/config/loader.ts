import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ZodError } from 'zod';
import { ALL_TARGET_IDS, type TargetId } from '../types.js';
import {
  DEFAULT_CONFIG_FILENAME,
  RawConfigSchema,
  type NormalizedConfig,
  type NormalizedTargetsConfig,
} from './schema.js';

export class ConfigError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export interface LoadedConfig {
  config: NormalizedConfig;
  configPath: string;
  configDir: string;
}

const TARGET_ALIASES: Record<string, TargetId> = {
  wx: 'wx',
  wechat: 'wx',
  douyin: 'douyin',
  tt: 'douyin',
  bytedance: 'douyin',
  itch: 'itch',
  'itch.io': 'itch',
  web: 'web',
  html5: 'web',
};

export function resolveTargetAlias(raw: string): TargetId | null {
  const key = raw.trim().toLowerCase();
  return TARGET_ALIASES[key] ?? null;
}

export function parseTargetsOption(raw?: string | string[]): TargetId[] | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const tokens = (Array.isArray(raw) ? raw : [raw])
    .flatMap((part) => part.split(','))
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (tokens.length === 0) {
    return undefined;
  }

  const resolved: TargetId[] = [];
  const unknown: string[] = [];

  for (const token of tokens) {
    const targetId = resolveTargetAlias(token);
    if (!targetId) {
      unknown.push(token);
      continue;
    }
    if (!resolved.includes(targetId)) {
      resolved.push(targetId);
    }
  }

  if (unknown.length > 0) {
    throw new ConfigError(
      `Unknown target(s): ${unknown.join(', ')}. Supported targets: ${ALL_TARGET_IDS.join(', ')} (alias: wechat -> wx).`,
      unknown.map((u) => `Unknown target "${u}"`),
    );
  }

  return resolved;
}

function formatZodIssues(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const loc = issue.path.length > 0 ? issue.path.join('.') : '<root>';
    return `${loc}: ${issue.message}`;
  });
}

export function validateConfigData(raw: unknown): NormalizedConfig {
  const parsed = RawConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error);
    throw new ConfigError(`Invalid configuration:\n  - ${issues.join('\n  - ')}`, issues);
  }

  const { targets: rawTargets, ...rest } = parsed.data;
  const targets: NormalizedTargetsConfig = {
    wx: rawTargets.wx ?? rawTargets.wechat,
    douyin: rawTargets.douyin,
    itch: rawTargets.itch,
    web: rawTargets.web,
  };

  return {
    ...rest,
    targets,
  };
}

export async function loadConfig(configPath?: string, cwd = process.cwd()): Promise<LoadedConfig> {
  const resolvedPath = configPath
    ? path.resolve(cwd, configPath)
    : path.resolve(cwd, DEFAULT_CONFIG_FILENAME);

  let rawText: string;
  try {
    rawText = await readFile(resolvedPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new ConfigError(
        `Config file not found at ${resolvedPath}. Run "minigame-ship init" to create one.`,
        [`Missing config file: ${resolvedPath}`],
      );
    }
    throw new ConfigError(
      `Failed to read config file ${resolvedPath}: ${(err as Error).message}`,
      [(err as Error).message],
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new ConfigError(
      `Config file ${resolvedPath} contains invalid JSON: ${(err as Error).message}`,
      [`Invalid JSON: ${(err as Error).message}`],
    );
  }

  const config = validateConfigData(parsedJson);
  return {
    config,
    configPath: resolvedPath,
    configDir: path.dirname(resolvedPath),
  };
}

export function selectTargets(config: NormalizedConfig, requested?: TargetId[]): TargetId[] {
  if (requested && requested.length > 0) {
    const missing = requested.filter((id) => !config.targets[id]);
    if (missing.length > 0) {
      throw new ConfigError(
        `Requested target(s) not configured in minigame-ship config: ${missing.join(', ')}.`,
        missing.map((id) => `Target "${id}" is not defined under "targets"`),
      );
    }
    return requested;
  }

  const enabled = ALL_TARGET_IDS.filter((id) => {
    const target = config.targets[id];
    return target !== undefined && target.enabled !== false;
  });

  if (enabled.length === 0) {
    throw new ConfigError(
      'No enabled targets found in configuration. Enable at least one target or pass --targets.',
      ['No enabled targets'],
    );
  }

  return enabled;
}
