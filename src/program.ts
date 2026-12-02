import { createRequire } from 'node:module';
import { Command } from 'commander';
import pc from 'picocolors';
import { runBuild } from './commands/build.js';
import { runDeploy } from './commands/deploy.js';
import { runDoctor } from './commands/doctor.js';
import { runInit } from './commands/init.js';
import { parseTargetsOption } from './config/loader.js';
import { formatBuildReport, formatDeployReport, formatDoctorReport } from './utils/reporter.js';

function getPackageVersion(): string {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req('../package.json') as { version?: string };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name('minigame-ship')
    .description(
      'One-command multi-platform build, preflight check, and deploy CLI for indie HTML5 / WeChat / Douyin / itch.io mini-games.',
    )
    .enablePositionalOptions()
    .version(getPackageVersion(), '-V, --version', 'Display CLI version');

  program
    .command('init')
    .description('Create a starter minigame-ship.config.json in the target directory')
    .argument('[dir]', 'Target directory (defaults to current working directory)')
    .option('-c, --config <path>', 'Custom config file path')
    .option('-n, --name <name>', 'Project name to use in starter config')
    .option('-f, --force', 'Overwrite existing config file', false)
    .action(async (dir: string | undefined, opts: { config?: string; name?: string; force?: boolean }) => {
      const result = await runInit({
        dir,
        configPath: opts.config,
        name: opts.name,
        force: opts.force,
      });
      const verb = result.overwritten ? 'Overwrote' : 'Created';
      console.log(pc.green(`${verb} ${result.configPath}`));
      console.log(pc.dim('Next step: edit your AppIDs/paths and run "minigame-ship doctor".'));
      console.log(
        pc.dim(
          'Security tip: keep WeChat private keys outside your Git repo or pass them via the WX_PRIVATE_KEY env var.',
        ),
      );
    });

  program
    .command('doctor')
    .description('Run preflight checks across configured mini-game platforms')
    .option('-c, --config <path>', 'Path to minigame-ship.config.json')
    .option('-t, --targets <targets>', 'Comma-separated targets (wx,douyin,itch,web)')
    .option('--strict', 'Treat warnings as blocking errors', false)
    .option('--json', 'Output machine-readable JSON report', false)
    .action(
      async (opts: { config?: string; targets?: string; strict?: boolean; json?: boolean }) => {
        const targets = parseTargetsOption(opts.targets);
        const report = await runDoctor({
          configPath: opts.config,
          targets,
          strict: opts.strict,
        });

        if (opts.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(formatDoctorReport(report.results));
        }

        if (!report.ok) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command('build')
    .description('Run configured build command(s) and prepare platform artifacts')
    .option('-c, --config <path>', 'Path to minigame-ship.config.json')
    .option('-t, --targets <targets>', 'Comma-separated targets (wx,douyin,itch,web)')
    .action(async (opts: { config?: string; targets?: string }) => {
      const targets = parseTargetsOption(opts.targets);
      const result = await runBuild({
        configPath: opts.config,
        targets,
        inheritStdio: true,
        log: (msg) => console.log(pc.dim(msg)),
      });
      console.log('');
      console.log(formatBuildReport(result.results));
    });

  program
    .command('deploy')
    .description('Run preflight checks and deploy to selected mini-game platforms')
    .option('-c, --config <path>', 'Path to minigame-ship.config.json')
    .option('-t, --targets <targets>', 'Comma-separated targets (wx,douyin,itch,web)')
    .option('--version <ver>', 'Release version string (overrides config version)')
    .option('-d, --desc <desc>', 'Release description / changelog')
    .option('--dry-run', 'Print upload plan/commands without performing external uploads', false)
    .option('--fail-fast', 'Stop deploying remaining targets after the first failure', false)
    .option('--json', 'Output machine-readable JSON result', false)
    .action(
      async (opts: {
        config?: string;
        targets?: string;
        version?: string;
        desc?: string;
        dryRun?: boolean;
        failFast?: boolean;
        json?: boolean;
      }) => {
        const targets = parseTargetsOption(opts.targets);
        const result = await runDeploy({
          configPath: opts.config,
          targets,
          version: opts.version,
          desc: opts.desc,
          dryRun: opts.dryRun,
          failFast: opts.failFast,
          inheritStdio: !opts.json,
          log: (msg) => {
            if (!opts.json) {
              console.log(pc.dim(msg));
            }
          },
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(formatDoctorReport(result.checks));
          console.log('');
          if (!result.preflightPassed) {
            console.error(pc.red('Deploy aborted: preflight checks found blocking errors.'));
          } else {
            console.log(formatDeployReport(result.results, result.dryRun));
          }
        }

        if (!result.ok) {
          process.exitCode = 1;
        }
      },
    );

  return program;
}

export async function runCli(argv = process.argv): Promise<void> {
  const program = createProgram();
  try {
    await program.parseAsync(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(pc.red(`Error: ${message}`));
    process.exitCode = 1;
  }
}
