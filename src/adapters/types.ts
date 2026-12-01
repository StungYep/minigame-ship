import type { AdapterContext, CheckResult, DeployResult, PrepareResult, TargetId } from '../types.js';

export interface PlatformAdapter {
  readonly id: TargetId;
  readonly aliases?: readonly string[];
  readonly name: string;
  check(ctx: AdapterContext): Promise<CheckResult[]>;
  prepare(ctx: AdapterContext): Promise<PrepareResult>;
  deploy(ctx: AdapterContext): Promise<DeployResult>;
}
