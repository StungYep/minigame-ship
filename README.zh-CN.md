# minigame-ship

[English](./README.md) | **简体中文**

> 面向独立 HTML5 / 微信小游戏 / 抖音小游戏 / itch.io 的一键多平台构建、发布前检查与部署 CLI。

[![CI](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml/badge.svg)](https://github.com/StungYep/minigame-ship/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## 为什么使用 `minigame-ship`？

独立小游戏同时发布到微信、抖音、itch.io 与 Web 时，往往需要反复切换多套 CLI、手动替换 `project.config.json` 里的 `touristappid`、排查微信 4 MB 主包 / 4 MB 独立分包 / 30 MB 总包体上限，并在上线前反复确认是否漏掉必需文件。

`minigame-ship` 通过统一配置与内置平台适配器，把整套发布流程收敛为 4 条可预测命令：`init`、`doctor`、`build`、`deploy`。

> **定位说明**：`minigame-ship` 定位为**多平台产物编排、发布前体检与自动化部署 CLI**，内置微信（`wx`）、抖音（`douyin`）、itch.io（`itch`）与 Web（`web`）适配器。它负责执行你项目自身的构建脚本，并校验、上传已构建好的平台产物——它**并非**游戏引擎或跨端运行时转译器。

---

## 快速开始

```bash
# 本地安装，或直接使用 npx 运行
npm install -D minigame-ship

# 1. 生成初始配置文件 minigame-ship.config.json
npx minigame-ship init

# 2. 执行构建命令并自动注入各平台 AppID
npx minigame-ship build

# 3. 执行发布前体检（包体估算、必需文件、AppID、私钥安全与 CLI 检查）
npx minigame-ship doctor

# 4. 演练发布计划（打印实际命令，不执行外部上传）
npx minigame-ship deploy --version 1.0.0 --desc "Initial release" --dry-run

# 5. 正式发布到指定平台（传入 --fail-fast 可在首个失败后立即中止后续平台）
npx minigame-ship deploy --targets wx,itch,web --version 1.0.0 --desc "Initial release" --fail-fast
```

---

## 配置示例 (`minigame-ship.config.json`)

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
      "appid": "wx_example_appid",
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
      "appid": "tt_example_appid",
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

> **私钥安全与实用提示**：
> - **严禁将微信上传私钥提交到 Git 仓库。** 推荐通过环境变量 `"privateKeyEnv": "WX_PRIVATE_KEY"`（CI Secret 或本地环境变量）注入——`minigame-ship` 会在上传时将其写入权限为 `0600` 的临时文件，并在 `finally` 中自动清理。
> - 如需在本地使用 `"privateKeyPath"`，请将 `.key` 文件放在 **Git 仓库目录之外**（如 `~/.secrets/private.wx.key`），或确认已写入 `.gitignore`。若私钥文件位于 Git 仓库内且已被跟踪或未被忽略，`minigame-ship doctor` 会给出明确安全告警。
> - 在 `targets.web` 下设置 `"provider": "zip"`（可选配 `"zipOutputPath"`）即可在纯 Node.js 环境下直接生成跨平台 `.zip` 压缩包，无需外部压缩工具。
> - 配置与命令行均支持将 `wechat` 作为 `wx` 的别名（例如 `targets.wechat` 或 `--targets wechat,itch`）。

### 实战示例：`minigame-studio` Workspace 仓库

以 [`StungYep/minigame-studio`](https://github.com/StungYep/minigame-studio) 这样的 monorepo 为例（`games/starter-demo` 分别输出 Web 与微信产物到 `games/starter-demo/dist/web` 和 `games/starter-demo/dist/wx`）：

```json
{
  "name": "starter-demo",
  "version": "0.1.0",
  "targets": {
    "wx": {
      "enabled": true,
      "outDir": "games/starter-demo/dist/wx",
      "buildCommand": "npm run build:wx --workspace=@minigame/starter-demo",
      "appid": "wx_example_appid",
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

## 支持平台

| Target ID | 别名 | 平台 | 集成方式 | 发布前检查 |
| --- | --- | --- | --- | --- |
| `wx` | `wechat` | 微信小游戏 | `miniprogram-ci`（SDK 或 CLI `--project-type miniGame`） | `game.json`、`project.config.json`、预编译包体估算（4 MB 主包 / 4 MB 独立分包 / 30 MB 总包）、拦截 `touristappid`、`privateKeyEnv` / `privateKeyPath` 与 Git 忽略检查、CLI/SDK 可用性 |
| `douyin` | `tt`, `bytedance` | 抖音小游戏 | `tt-minigame-ide-cli`（`tmg upload`） | 产物目录、`game.json`、`project.config.json`、占位 AppID 检查、`tmg` 可用性 |
| `itch` | `itch.io` | itch.io | `butler push <dir> <user/game:channel>` | 产物目录、`index.html`、`user/game:channel` 格式校验、`butler` 可用性 |
| `web` | `html5` | Web / 静态托管 | `wrangler pages deploy` 或内置纯 Node ZIP 打包 | 产物目录、`index.html`、Cloudflare 项目名 / ZIP 输出路径、`wrangler` 可用性 |

---

## 命令说明

- `minigame-ship init [dir] [--config <path>] [--name <name>] [--force]` — 生成默认使用 `WX_PRIVATE_KEY` 的初始 `minigame-ship.config.json`（已存在时需传入 `--force` 才会覆盖）。
- `minigame-ship doctor [--config <path>] [--targets wx,douyin,itch,web] [--strict] [--json]` — 执行发布前体检，存在阻塞错误时返回非零退出码（`--strict` 会将警告也视为错误）。
- `minigame-ship build [--config <path>] [--targets ...]` — 执行配置的构建命令并准备平台产物（自动将配置的 `appid` 写入 `project.config.json`）。
- `minigame-ship deploy [--config <path>] [--targets ...] [--version <ver>] [--desc <desc>] [--dry-run] [--fail-fast] [--json]` — 先执行发布前检查（正式发布模式下缺失必需 CLI/SDK 会直接 fail-closed 拦截），再依次发布目标平台（`--dry-run` 仅输出发布计划不联网；`--fail-fast` 遇错立即跳过剩余平台；`--json` 会隔离外部 CLI 输出以保证标准输出始终为合法 JSON）。

---

## 插件架构

所有平台适配器均实现统一的 `PlatformAdapter` 接口（`src/adapters/types.ts`）并通过 `AdapterRegistry` 注册：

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

## 路线图

- [x] 核心 CLI（`init`、`doctor`、`build`、`deploy --dry-run`）
- [x] 微信（`wx`）、抖音（`douyin`）、itch.io（`itch`）与 Web（Cloudflare Pages + ZIP）内置适配器
- [ ] 微信预览二维码生成（`minigame-ship preview`）
- [ ] Cocos Creator、LayaAir、Vite 与 Phaser 引擎预设
- [ ] 从 `minigame-ship.config.json` 动态加载外部插件（`plugins: [...]`）
- [ ] Steam / Poki / CrazyGames / TapTap 适配器

---

## 开源协议

[MIT](LICENSE) © 2026 StungYep
