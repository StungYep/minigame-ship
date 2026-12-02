import pc from 'picocolors';
import type { CheckResult, DeployResult, PrepareResult } from '../types.js';

export function formatDoctorReport(results: CheckResult[]): string {
  const lines: string[] = [];
  const grouped = new Map<string, CheckResult[]>();

  for (const result of results) {
    const existing = grouped.get(result.target) ?? [];
    existing.push(result);
    grouped.set(result.target, existing);
  }

  lines.push(pc.bold('minigame-ship doctor — Preflight Report'));
  lines.push('');

  for (const [target, targetChecks] of grouped.entries()) {
    lines.push(pc.bold(pc.cyan(`[${target}]`)));
    for (const check of targetChecks) {
      const badge =
        check.status === 'pass'
          ? pc.green('PASS')
          : check.status === 'warn'
            ? pc.yellow('WARN')
            : pc.red('FAIL');
      lines.push(`  ${badge}  ${pc.dim(check.code)}  ${check.message}`);
      if (check.hint) {
        lines.push(`        ${pc.dim(`Hint: ${check.hint}`)}`);
      }
    }
    lines.push('');
  }

  const passCount = results.filter((r) => r.status === 'pass').length;
  const warnCount = results.filter((r) => r.status === 'warn').length;
  const errorCount = results.filter((r) => r.status === 'error').length;

  const summaryParts = [
    pc.green(`${passCount} passed`),
    warnCount > 0 ? pc.yellow(`${warnCount} warning(s)`) : pc.dim('0 warnings'),
    errorCount > 0 ? pc.red(`${errorCount} error(s)`) : pc.dim('0 errors'),
  ];
  lines.push(`Summary: ${summaryParts.join(', ')}`);

  return lines.join('\n');
}

export function formatBuildReport(results: PrepareResult[]): string {
  const lines: string[] = [];
  lines.push(pc.bold('minigame-ship build — Summary'));
  lines.push('');

  for (const res of results) {
    lines.push(pc.bold(pc.cyan(`[${res.target}]`)) + ` ${pc.dim(res.outDir)}`);
    for (const action of res.actions) {
      lines.push(`  ${pc.green('OK')}  ${action}`);
    }
  }

  return lines.join('\n');
}

export function formatDeployReport(results: DeployResult[], dryRun: boolean): string {
  const lines: string[] = [];
  const title = dryRun
    ? 'minigame-ship deploy — Dry-Run Plan (no external uploads performed)'
    : 'minigame-ship deploy — Summary';

  lines.push(pc.bold(title));
  lines.push('');

  for (const res of results) {
    const statusLabel = res.skipped
      ? pc.yellow('SKIP')
      : res.success
        ? dryRun
          ? pc.cyan('PLAN')
          : pc.green('DONE')
        : pc.red('FAIL');
    lines.push(`${statusLabel}  ${pc.bold(`[${res.target}]`)}  ${res.summary}`);
    for (const cmd of res.plannedCommands) {
      lines.push(`      ${pc.dim('$')} ${cmd}`);
    }
  }

  const succeeded = results.filter((r) => r.success).map((r) => r.target);
  const failed = results.filter((r) => !r.success && !r.skipped).map((r) => r.target);
  const skipped = results.filter((r) => r.skipped).map((r) => r.target);

  if (!dryRun || failed.length > 0 || skipped.length > 0) {
    lines.push('');
    const parts: string[] = [];
    if (succeeded.length > 0) {
      parts.push(pc.green(`${succeeded.length} succeeded (${succeeded.join(', ')})`));
    }
    if (failed.length > 0) {
      parts.push(pc.red(`${failed.length} failed (${failed.join(', ')})`));
    }
    if (skipped.length > 0) {
      parts.push(pc.yellow(`${skipped.length} skipped (${skipped.join(', ')})`));
    }
    lines.push(`Outcome: ${parts.join(', ')}`);
  }

  return lines.join('\n');
}
