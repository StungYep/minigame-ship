# minigame-ship

> One-command multi-platform build, preflight check, and deploy CLI for indie HTML5 / WeChat / Douyin / itch.io mini-games.
>
> 面向独立 HTML5 / 微信小游戏 / 抖音小游戏 / itch.io 的一键多平台构建、发布前检查与部署 CLI。

[![CI](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml/badge.svg)](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## Why `minigame-ship`? / 为什么使用？

Shipping a single HTML5 mini-game to WeChat, Douyin, itch.io, and Web usually means juggling 4 different CLIs, remembering the 4 MB WeChat main-package limit, patching `project.config.json` to strip `touristappid`, and praying nothing breaks right before release.

`minigame-ship` unifies the workflow into four predictable commands: `init`, `doctor`, `build`, and `deploy`.

独立小游戏同时发布到微信、抖音、itch.io 与 Web 时，往往需要反复切换多套 CLI、手动替换 `touristappid`、排查微信 4MB 主包体积上限。`minigame-ship` 通过统一配置与插件化适配器，把整套发布流程收敛为 4 条命令。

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

# 5. Deploy to selected targets / 正式发布到指定平台
npx minigame-ship deploy --targets wx,itch,web --version 1.0.0 --desc "Initial release"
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
      "privateKeyPath": "./private.wx.key",
      "maxMainPackageSizeMB": 4,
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

> **Tip / 提示**:
> - Set `"provider": "zip"` under `targets.web` (with optional `"zipOutputPath"`) to generate a cross-platform `.zip` archive directly in Node.js with zero external binaries.
> - `targets.wechat` is accepted as an alias for `targets.wx`; `--targets wechat,itch` works identically to `--targets wx,itch`.

---

## Supported Platforms / 支持平台

| Target ID | Alias | Platform / 平台 | Integration / 集成方式 | Preflight Checks / 发布前检查 |
| --- | --- | --- | --- | --- |
| `wx` | `wechat` | WeChat Mini Game (微信小游戏) | `miniprogram-ci` (SDK or CLI) | `game.json`, `project.config.json`, 4 MB main-package limit (excluding `subpackages`), `touristappid` block, `privateKeyPath`, CLI/SDK check |
| `douyin` | `tt`, `bytedance` | Douyin Mini Game (抖音小游戏) | `tt-ide-cli` (`tmg upload`) | Artifact dir, `game.json`, placeholder AppID, `tmg` / `tt-ide-cli` availability |
| `itch` | `itch.io` | itch.io | `butler push <dir> <user/game:channel>` | Artifact dir, `index.html`, `user/game:channel` format, `butler` availability |
| `web` | `html5` | Web / Static Hosting | `wrangler pages deploy` or built-in ZIP packager | Artifact dir, `index.html`, Cloudflare project name / ZIP path, `wrangler` availability |

---

## CLI Reference / 命令说明

- `minigame-ship init [dir] [--config <path>] [--name <name>] [--force]` — Scaffold `minigame-ship.config.json` (refuses to overwrite unless `--force`).
- `minigame-ship doctor [--config <path>] [--targets wx,douyin,itch,web] [--strict] [--json]` — Run preflight checks and exit non-zero on blocking errors.
- `minigame-ship build [--config <path>] [--targets ...]` — Run configured build command(s) and prepare platform artifacts (injecting `appid` into `project.config.json`).
- `minigame-ship deploy [--config <path>] [--targets ...] [--version <ver>] [--desc <desc>] [--dry-run] [--json]` — Run preflight checks then deploy each target (`--dry-run` prints exact plans/commands without network uploads).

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

