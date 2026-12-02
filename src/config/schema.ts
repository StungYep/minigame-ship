import { z } from 'zod';

export const DEFAULT_CONFIG_FILENAME = 'minigame-ship.config.json';

export const BuildConfigSchema = z
  .object({
    command: z.string().trim().min(1, 'build.command must not be empty').optional(),
    commands: z.array(z.string().trim().min(1, 'build.commands entries must not be empty')).optional(),
    cwd: z.string().trim().min(1).default('.'),
  })
  .strict();

const BaseTargetSchema = z.object({
  enabled: z.boolean().default(true),
  outDir: z.string().trim().min(1, 'outDir is required'),
  buildCommand: z.string().trim().min(1).optional(),
});

export const WeChatTargetSchema = BaseTargetSchema.extend({
  appid: z.string().trim().optional(),
  privateKeyPath: z.string().trim().optional(),
  privateKeyEnv: z.string().trim().min(1, 'privateKeyEnv must not be empty').optional(),
  projectPath: z.string().trim().min(1).optional(),
  maxMainPackageSizeMB: z.number().positive('maxMainPackageSizeMB must be > 0').default(4),
  maxTotalPackageSizeMB: z.number().positive('maxTotalPackageSizeMB must be > 0').default(30),
  maxIndependentSubpackageSizeMB: z
    .number()
    .positive('maxIndependentSubpackageSizeMB must be > 0')
    .default(4),
  robot: z.number().int().min(1).max(30).default(1),
  ignores: z.array(z.string().min(1)).default(['node_modules/**/*']),
  uploadMode: z.enum(['auto', 'sdk', 'cli']).default('auto'),
  cliPath: z.string().trim().min(1).default('miniprogram-ci'),
  setting: z.record(z.boolean()).optional(),
}).strict();

export const DouyinTargetSchema = BaseTargetSchema.extend({
  appid: z.string().trim().optional(),
  cliPath: z.string().trim().min(1).default('tmg'),
  qrcodeOutput: z.string().trim().min(1).optional(),
}).strict();

export const ItchTargetSchema = BaseTargetSchema.extend({
  target: z.string().trim().min(1, 'itch target (user/game:channel) is required'),
  butlerPath: z.string().trim().min(1).default('butler'),
  userVersion: z.string().trim().min(1).optional(),
  extraArgs: z.array(z.string()).default([]),
}).strict();

export const WebTargetSchema = BaseTargetSchema.extend({
  provider: z.enum(['cloudflare-pages', 'zip']).default('cloudflare-pages'),
  projectName: z.string().trim().min(1).optional(),
  branch: z.string().trim().min(1).optional(),
  zipOutputPath: z.string().trim().min(1).optional(),
  wranglerPath: z.string().trim().min(1).default('wrangler'),
}).strict();

export const RawTargetsSchema = z
  .object({
    wx: WeChatTargetSchema.optional(),
    wechat: WeChatTargetSchema.optional(),
    douyin: DouyinTargetSchema.optional(),
    itch: ItchTargetSchema.optional(),
    web: WebTargetSchema.optional(),
  })
  .strict()
  .superRefine((targets, ctx) => {
    if (targets.wx && targets.wechat) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['wechat'],
        message: 'Specify either "targets.wx" or "targets.wechat", not both',
      });
    }
    if (!targets.wx && !targets.wechat && !targets.douyin && !targets.itch && !targets.web) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'At least one target (wx, douyin, itch, web) must be configured',
      });
    }
  });

export const RawConfigSchema = z
  .object({
    $schema: z.string().optional(),
    name: z.string().trim().min(1, 'Project name is required'),
    version: z.string().trim().min(1, 'Version must not be empty').default('0.1.0'),
    desc: z.string().trim().optional(),
    build: BuildConfigSchema.optional(),
    targets: RawTargetsSchema,
  })
  .strict();

export type BuildConfig = z.infer<typeof BuildConfigSchema>;
export type WeChatTargetConfig = z.infer<typeof WeChatTargetSchema>;
export type DouyinTargetConfig = z.infer<typeof DouyinTargetSchema>;
export type ItchTargetConfig = z.infer<typeof ItchTargetSchema>;
export type WebTargetConfig = z.infer<typeof WebTargetSchema>;
export type RawConfig = z.infer<typeof RawConfigSchema>;

export interface NormalizedTargetsConfig {
  wx?: WeChatTargetConfig;
  douyin?: DouyinTargetConfig;
  itch?: ItchTargetConfig;
  web?: WebTargetConfig;
}

export interface NormalizedConfig {
  $schema?: string;
  name: string;
  version: string;
  desc?: string;
  build?: BuildConfig;
  targets: NormalizedTargetsConfig;
}

export function createStarterConfig(projectName = 'my-minigame'): Record<string, unknown> {
  return {
    name: projectName,
    version: '0.1.0',
    build: {
      command: 'npm run build',
      cwd: '.',
    },
    targets: {
      wx: {
        enabled: true,
        outDir: 'dist/wx',
        appid: 'wx0000000000000000',
        privateKeyEnv: 'WX_PRIVATE_KEY',
        maxMainPackageSizeMB: 4,
        robot: 1,
        ignores: ['node_modules/**/*'],
      },
      douyin: {
        enabled: true,
        outDir: 'dist/douyin',
        appid: 'tt0000000000000000',
        cliPath: 'tmg',
      },
      itch: {
        enabled: true,
        outDir: 'dist/web',
        target: `your-username/${projectName}:html5`,
        butlerPath: 'butler',
      },
      web: {
        enabled: true,
        outDir: 'dist/web',
        provider: 'cloudflare-pages',
        projectName,
        branch: 'main',
      },
    },
  };
}
