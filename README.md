# minigame-ship

> One-command multi-platform build, preflight check, and deploy CLI for indie HTML5 / WeChat / Douyin / itch.io mini-games.
>
> 面向独立 HTML5 / 微信小游戏 / 抖音小游戏 / itch.io 的一键多平台构建、发布前检查与部署 CLI。

[![CI](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml/badge.svg)](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## Why `minigame-ship`? / 为什么使用？

Shipping a single HTML5 mini-game to WeChat, Douyin, itch.io, and Web usually means juggling 4 different CLIs, remembering WeChat's 4 MB main-package / 4 MB independent-subpackage / 30 MB total limits, patching `project.config.json` to strip `touristappid`, and praying nothing breaks right before release.

`minigame-ship` unifies the workflow into four predictable commands: `init`, `doctor`, `build`, and `deploy`.

> **Scope / 定位说明**: `minigame-ship` is an **artifact orchestration, preflight-check, and deployment CLI** using built-in platform adapters (`wx`, `douyin`, `itch`, `web`). It runs your project's own build scripts and validates/uploads the resulting platform-ready artifacts — it is **not** a game engine or runtime transpiler.
>
> `minigame-ship` 定位为**多平台产物编排、发布前体检与自动化部署 CLI**，通过内置适配器衔接你现有的构建命令与平台官方上传工具，**并非**游戏引擎或跨端运行时转译器。

---

## Quickstart / 快速开始

```bash
# Install locally or run with npx
npm install -D minigame-ship

# 1. Generate a starter minigame-ship.config.json / 生成初始配置文件
npx minigame-ship init

# 2. Build artifacts & inject AppIDs / 构建产物并自动注入 AppID
npx minigame-ship build

# 3. Run preflight checks / 执行发布前体检（体积、必要文件、AppID、密钥与 CLI）
npx minigame-ship doctor

# 4. Preview exact upload commands safely / 演练发布计划（不执行外部上传）
npx minigame-ship deploy --version 1.0.0 --desc "Initial release" --dry-run

# 5. Deploy to selected targets (stop on first failure with --fail-fast) / 正式发布
npx minigame-ship deploy --targets wx,itch,web --version 1.0.0 --desc "Initial release" --fail-fast
```

---

## Configuration / 配置示例 (`minigame-ship.config.json`)

```json
{
  "name": "my-minigame",
  "version": "0.1.0",
  "build": {
    "command": "npm run build",
    "cwd": "."
  },
  "targets": {
    "wx": {
      "enabled": true,
      "outDir": "dist/wx",
      "appid": "wx1234567890abcdef",
      "privateKeyEnv": "WX_PRIVATE_KEY",
      "maxMainPackageSizeMB": 4,
      "maxTotalPackageSizeMB": 30,
      "maxIndependentSubpackageSizeMB": 4,
      "robot": 1,
      "ignores": ["node_modules/**/*"]
    },
    "douyin": {
      "enabled": true,
      "outDir": "dist/douyin",
      "appid": "tt1234567890abcdef",
      "cliPath": "tmg"
    },
    "itch": {
      "enabled": true,
      "outDir": "dist/web",
      "target": "your-username/my-minigame:html5",
      "butlerPath": "butler"
    },
    "web": {
      "enabled": true,
      "outDir": "dist/web",
      "provider": "cloudflare-pages",
      "projectName": "my-minigame",
      "branch": "main"
    }
  }
}
```

> **Security Tip / 私钥安全提示**:
> - **Never commit WeChat private keys to Git.** Prefer `"privateKeyEnv": "WX_PRIVATE_KEY"` (in CI secrets or local env) — `minigame-ship` writes it to a temporary `0600` file for upload and deletes it automatically in `finally`.
> - If you use `"privateKeyPath"` locally, store the `.key` file **outside your Git repository** (e.g. `~/.secrets/private.wx.key`) or ensure it is ignored by `.gitignore`. `minigame-ship doctor` warns if a key file inside a Git repo is tracked or not ignored.
> - Set `"provider": "zip"` under `targets.web` (with optional `"zipOutputPath"`) to generate a cross-platform `.zip` archive directly in Node.js with zero external binaries.
> - `targets.wechat` is accepted as an alias for `targets.wx`; `--targets wechat,itch` works identically to `--targets wx,itch`.

### Real-World Example: `minigame-studio` Workspace / `minigame-studio` 实战配置

For a monorepo structured like [`StungYep/minigame-studio`](https://github.com/StungYep/minigame-studio) (where `games/starter-demo` outputs pre-built Web and WeChat artifacts to `games/starter-demo/dist/web` and `games/starter-demo/dist/wx`):

```json
{
  "name": "starter-demo",
  "version": "0.1.0",
  "targets": {
    "wx": {
      "enabled": true,
      "outDir": "games/starter-demo/dist/wx",
      "buildCommand": "npm run build:wx --workspace=@minigame/starter-demo",
      "appid": "wx1234567890abcdef",
      "privateKeyEnv": "WX_PRIVATE_KEY",
      "uploadMode": "auto",
      "maxMainPackageSizeMB": 4,
      "robot": 1,
      "ignores": ["node_modules/**/*"]
    },
    "itch": {
      "enabled": true,
      "outDir": "games/starter-demo/dist/web",
      "buildCommand": "npm run build:web --workspace=@minigame/starter-demo",
      "target": "stungyep/starter-demo:html5",
      "butlerPath": "butler"
    },
    "web": {
      "enabled": true,
      "outDir": "games/starter-demo/dist/web",
      "provider": "zip",
      "zipOutputPath": "games/starter-demo/dist/starter-demo-web.zip"
    }
  }
}
```

---

## Supported Platforms / 支持平台

| Target ID | Alias | Platform / 平台 | Integration / 集成方式 | Preflight Checks / 发布前检查 |
| --- | --- | --- | --- | --- |
| `wx` | `wechat` | WeChat Mini Game (微信小游戏) | `miniprogram-ci` (SDK or CLI `--project-type miniGame`) | `game.json`, `project.config.json`, pre-compile size estimates (4 MB main / 4 MB independent subpackage / 30 MB total), `touristappid` block, `privateKeyEnv` / `privateKeyPath` + Git ignore hygiene, CLI/SDK check |
| `douyin` | `tt`, `bytedance` | Douyin Mini Game (抖音小游戏) | `tt-minigame-ide-cli` (`tmg upload`) | Artifact dir, `game.json`, `project.config.json`, placeholder AppID, `tmg` availability |
| `itch` | `itch.io` | itch.io | `butler push <dir> <user/game:channel>` | Artifact dir, `index.html`, `user/game:channel` format, `butler` availability |
| `web` | `html5` | Web / Static Hosting | `wrangler pages deploy` or built-in ZIP packager | Artifact dir, `index.html`, Cloudflare project name / ZIP path, `wrangler` availability |

---

## CLI Reference / 命令说明

- `minigame-ship init [dir] [--config <path>] [--name <name>] [--force]` — Scaffold `minigame-ship.config.json` using `WX_PRIVATE_KEY` by default (refuses to overwrite unless `--force`).
- `minigame-ship doctor [--config <path>] [--targets wx,douyin,itch,web] [--strict] [--json]` — Run preflight checks and exit non-zero on blocking errors.
- `minigame-ship build [--config <path>] [--targets ...]` — Run configured build command(s) and prepare platform artifacts (injecting `appid` into `project.config.json`).
- `minigame-ship deploy [--config <path>] [--targets ...] [--version <ver>] [--desc <desc>] [--dry-run] [--fail-fast] [--json]` — Run preflight checks (fail-closed on missing required CLI/SDK in live mode) then deploy each target (`--dry-run` prints exact plans/commands without network uploads; `--json` isolates child process output so stdout stays valid JSON).

---

## Plugin Architecture / 插件架构

Every platform implements the `PlatformAdapter` interface (`src/adapters/types.ts`) and registers via `AdapterRegistry`:

```ts
export interface PlatformAdapter {
  readonly id: TargetId;
  readonly aliases?: readonly string[];
  readonly name: string;
  check(ctx: AdapterContext): Promise<CheckResult[]>;
  prepare(ctx: AdapterContext): Promise<PrepareResult>;
  deploy(ctx: AdapterContext): Promise<DeployResult>;
}
```

---

## Roadmap / 路线图

- [x] Core CLI (`init`, `doctor`, `build`, `deploy --dry-run`)
- [x] Built-in adapters for WeChat (`wx`), Douyin (`douyin`), itch.io (`itch`), and Web (Cloudflare Pages + ZIP)
- [ ] WeChat preview QR code generation (`minigame-ship preview`)
- [ ] Engine presets for Cocos Creator, LayaAir, Vite, and Phaser
- [ ] External plugin loading from `minigame-ship.config.json` (`plugins: [...]`)
- [ ] Steam / Poki / CrazyGames / TapTap adapters

---

## License

[MIT](LICENSE) © 2026 StungYep

