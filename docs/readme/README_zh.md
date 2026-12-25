<div align="center">

<h1>
  <img src="docs/brand/team-craft-sailboat.png" alt="dsh-team-craft" width="64" height="64" align="absmiddle" /> dsh-team-craft
</h1>

**把 DeepSeek Harness 变成你的专属 Agent 团队、使你能够指挥并协同多款主流 Agent 一起完成软件研发、数据分析、文档撰写与日常办公。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)
[![DSH Engine](https://img.shields.io/badge/DSH-0.2.2--rc.5-0ea5e9.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![npm beta](https://img.shields.io/npm/v/%40magic-agents%2Fdsh-team-craft/beta.svg?label=npm%20beta)](https://www.npmjs.com/package/@magic-agents/dsh-team-craft)
[![CI](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml/badge.svg)](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml)

[English](../../README.md) | 简体中文

</div>

***

`@magic-agents/dsh-team-craft` 是为 **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)** 打造的开源多运行时 Agent Team 编排插件。它允许你在同一个项目内组建跨运行时的常驻 Agent 协作团队，让 **DSH 原生会话**、**Codex CLI**、**Antigravity (`agy acp`)**、**Claude Code** 与 **Qoder CLI** 作为对等团队成员协同工作，并提供项目级 RolePack、零污染 Git Worktree 隔离、项目自包含 SQLite WAL 账本、会话级 MCP 协作桥接和完整的 Web UI。

## 核心特性

- **打破主流 Agent 壁垒，组建跨运行时常驻团队**
  不再受限于单一模型或单一 harness，你可以将 **DSH 原生会话**、**Codex CLI**、**Antigravity**、**Claude Code** 与 **Qoder CLI** 混编进同一支常驻团队，让擅长不同任务的 Agent 优势互补、平等协作。成员可在同一项目频道内 `@` 提及讨论、发起一对一私聊、拆解认领任务并有序交接成果，彻底告别在不同工具间来回复制粘贴上下文。
- **内置协作范式与「三元契约」质量门禁，让你只管拍板**
  - 同时适配 **代码研发** 与 **日常办公** 场景，开箱提供「自由网状协作」与「三元契约（规划审核 / 构建实现 / 对抗验收）」工作流，也支持沉淀并跨项目复用你自己的团队 SOP。
  - **屏蔽过程噪音，只保留关键决策**：在三元契约模式下，你只需在「前期需求契约确认」与「附带实测验证证据的最终验收」两个节点拍板；中间由验证角色独立审查边界条件、补充测试并保留客观验证结果，不达标自动打回修改，大幅提升交付确定性。
  - 配套 **团队共享黑板（Blackboard）**，关键接口变更、决策结论与避坑经验可主动广播给全体队友，减少长流程协作中的信息错位。
- **24 个开箱即用的跨领域专业角色（RolePack），支持分层定制**
  - 覆盖 **软件研发**（团队负责人、架构师、高级开发、UI 设计师、QA 测试、微信小程序开发）、**数据与投研**（数据团队负责人、数据工程师、统计分析师、行业洞察、市场分析、权益研究）、**办公与创作**（产品经理、PPT/课件设计、视觉叙事、论文导师、教学设计、企业合规法务）以及 **三元契约专属角色**。
  - 支持「全局角色库 + 项目级覆盖」，每个角色自带清晰的职责章程、专属技能与工具配置，还可按成员灵活指定模型与专属头像，快速拼出最贴合当前任务的专属班底。
- **多 Agent 并行干活不打架，零污染守护工作区**
  - 面向代码仓库，成员天然隔离并行开发，成果交接与合入走独立评审任务，杜绝作者自审；插件自身运行产物对项目完全透明，**绝不修改你的 `.gitignore`**，也不会把无关文件混入提交记录。
  - 面向非 Git 的文档与办公目录，自动协调并发写入权限，防止多个 Agent 同时编辑同一份方案或报表时互相覆盖。
- **项目级自包含团队与记忆，文件夹拷走团队跟着走**
  团队对话流、任务看板、成员长期记忆与角色快照全部随项目沉淀，不散落在全局配置中。无论是换目录、换电脑还是把项目分享给同事，整支 Agent 团队的上下文、进度与默契都能完整带走、无缝续接。
- **一站式多项目工作台，团队全局一目了然**
  深度融入 DSH 侧边栏，支持多项目快速切换，提供 **对话流（Stream）**、**任务看板（Tasks）**、**工作流（Workflow）**、**团队管理（成员 / 角色 / 运行记录）**、**审批中心（Approvals）** 与 **设置与健康检查（Settings）** 六大视图；从需求派发、进度追踪到成果审批全程可视化，外部 Agent 成员安全接入、开箱即用。

## 支持的运行时

| 运行时 | 支持的运行时版本 | 会话创建方式 | 隔离方式 |
| --- | --- | --- | --- |
| **DSH 原生** | DeepSeek Harness `>= 0.2.2-rc.5 < 0.2.3` | 宿主直接创建并持久化 DSH 原生会话，支持多轮续接与按成员覆盖模型 | 私有 Preset 注册表 + 成员专属技能隔离组 + 角色能力白名单限制工具权限 + 独立 Git Worktree / 文件租约 |
| **Codex CLI** | Codex CLI（需支持 `app-server --stdio`） | 通过 `codex app-server --stdio` 常驻进程，以 `thread/start` 与 `thread/resume` 创建及恢复多轮会话 | 独立 Git Worktree / 文件租约；成员技能物化至 `.agents/skills` 并经 `.git/info/exclude` 隐形隔离，叠加沙箱与审批策略 |
| **Antigravity** | Antigravity CLI（`agy`，需支持 `acp` 与 `--add-dir`） | 通过 `agy acp` 建立标准 ACP 会话，以 `session/new` / `session/resume` 维持多轮上下文 | 角色规范与技能写入独立外部运行时目录并通过 `--add-dir` 挂载，零污染工作区，配合 Git Worktree / 文件租约与审批控制 |
| **Claude Code** | Claude Code CLI `>= 2.1.356` | 以双向 `stream-json` 模式启动，通过 `--session-id` / `--resume` 持久化多轮会话 | `--strict-mcp-config` 严格限定成员 MCP + 外部目录 `--add-dir` 挂载角色上下文 + Git Worktree / 文件租约与权限模式控制 |
| **Qoder CLI** | Qoder CN CLI（`qoderclicn`）`>= 1.1.108` | 通过 `qoderclicn --acp` 建立标准 ACP 会话，以 `session/new` / `session/resume` 持续多轮对话 | 角色规范与技能写入独立外部目录并通过 `--add-dir` 挂载，零污染工作区，配合 Git Worktree / 文件租约与角色级权限审批 |

## 安装指南

### 环境要求

- **DeepSeek Harness**：`>= 0.2.2-rc.5 < 0.2.3`
- **Node.js**：`>= 22.13.0`
- **pnpm**：`11.x`（从源码构建时需要）

### 方式一：DSH 桌面端安装（推荐）

1. 打开 **DeepSeek Harness 桌面端**。
2. 左侧进入 **Plugins（插件）** → 点击 **Add plugin（添加插件）** / **Install a third-party plugin（安装第三方插件）**。
3. 输入包名 `@magic-agents/dsh-team-craft@beta`（公测版；正式版发布后可直接用 `@magic-agents/dsh-team-craft`，或输入本地构建后的项目根目录绝对路径），点击 **Install**。
4. 如提示批准依赖构建脚本，按提示允许并重启 DSH 桌面端即可生效。

> **注意**：`desktop` profile 由 DSH Electron 应用独占管理，请始终通过桌面端 UI 安装/卸载，不要使用 `dsh plugin --profile desktop` 命令行修改。

### 方式二：DSH CLI 安装（适用于 `web` 等非桌面端 profile）

```bash
# 从 npm 安装公测版
dsh plugin --profile web add @magic-agents/dsh-team-craft@beta

# 或链接本地已构建目录
dsh plugin --profile web add link:/absolute/path/to/dsh-team-craft
```

### 方式三：从源码构建

```bash
git clone https://github.com/xp-dls/dsh-team-craft.git
cd dsh-team-craft
pnpm install
pnpm run build
pnpm run check:artifact
pnpm run validate:roles
```

构建完成后，将克隆目录的根路径按方式一或方式二安装进 DSH 即可。

## 架构概览

```mermaid
flowchart LR
  UI["DSH Web 客户端 UI<br/>(packages/client)"] <-->|Typert RPC / Remote| Host["Team Craft 宿主引擎<br/>(packages/host + SQLite WAL)"]
  Host --> DSH["DSH 适配器<br/>(原生 tc_* 工具)"]
  Host --> Bridge["回环 MCP Bridge<br/>(127.0.0.1 + 会话 Token)"]
  Bridge <--> Ext["外部 CLI 适配器<br/>Codex / Antigravity / Claude / Qoder"]
  Host --> Roles["分层 RolePack 存储<br/>(全局 + .team-craft/roles)"]
  Host --> WT["Worktree 与文件租约管理<br/>(.git/info/exclude 零污染隔离)"]
```

## 安全说明

`dsh-team-craft` 编排的本地 Agent 具备读写工作区与执行命令的能力。使用高权限模式或第三方 RolePack 前请阅读 [SECURITY.md](../../SECURITY.md)；如发现安全漏洞，请通过 GitHub Security Advisories 私密上报。

## 参与贡献

- 提交 PR 前请先阅读 [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [AGENTS.md](../../AGENTS.md)。
- 社区互动请遵守 [CODE\_OF\_CONDUCT.md](../../CODE_OF_CONDUCT.md)。
- 版本变更与 DSH 引擎兼容范围见 [CHANGELOG\_zh.md](../changelog/CHANGELOG_zh.md)。

## 开源协议

本项目基于 [MIT License](../../LICENSE) 开源。
