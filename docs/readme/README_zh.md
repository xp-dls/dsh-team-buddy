<div align="center">

# `dsh-team-craft`

**把 DeepSeek Harness 变成你的专属 AI 公司——组建并指挥一支跨运行时 AI Agent 团队，协同搞定代码开发、文档撰写与日常办公，你来拍板。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)
[![DSH Engine](https://img.shields.io/badge/DSH-0.2.2--rc.5-0ea5e9.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![npm beta](https://img.shields.io/npm/v/%40magic-agents%2Fdsh-team-craft/beta.svg?label=npm%20beta)](https://www.npmjs.com/package/@magic-agents/dsh-team-craft)
[![CI](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml/badge.svg)](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml)

[English](../../README.md) | 简体中文

</div>

---

`@magic-agents/dsh-team-craft` 是为 **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)** 打造的开源多运行时 Agent Team 编排插件。它允许你在同一个项目内组建跨运行时的常驻 AI 协作团队，让 **DSH 原生会话**、**Codex CLI**、**Antigravity (`agy acp`)**、**Claude Code** 与 **Qoder CLI** 作为对等团队成员协同工作，并提供项目级 RolePack、零污染 Git Worktree 隔离、项目自包含 SQLite WAL 账本、会话级 MCP 协作桥接和完整的 Web UI。

## 核心特性

- **5 大 Agent 运行时同台协作**：支持将 DSH 原生会话、Codex CLI、Antigravity ACP、Claude Code、Qoder CLI 混编为常驻团队成员，共享项目主/子对话流、任务看板、私聊与交接流程。
- **项目自包含存储（`<workspace>/.team-craft/`）**：权威 SQLite（WAL）账本（`ledger_ops` + 可重建投影表 + 独立 `run_events`）、成员记忆与角色快照全部下沉至项目目录，支持跨目录、跨机器直接迁移。
- **全局 + 项目分层 RolePack（内置 24 个通用角色）**：
  - 全局角色：`$DSH_HOME/team-craft/roles/<role-id>/`
  - 项目覆盖：`<workspace>/.team-craft/roles/<role-id>/`
  - 统一目录结构：`role.yaml`、`AGENTS.md`、`mcp.json` 与 `.agents/skills/<skill>/SKILL.md` 技能发现。
- **零污染工作区隔离**：
  - Git Worktree 隔离内置 Windows NTFS 路径清洗（`member:<uuid>` → `member-<uuid>`）与路径穿越防护。
  - 通过 `git rev-parse --git-path info/exclude` 隐藏托管文件（绝不污染仓库 `.gitignore`），配备提交前暂存护栏；非 Git 目录提供文件租约（File Lease）并发协调。
- **统一 `tc_*` 协作工具与会话级回环 MCP Bridge**：
  - 独立 `tc_*` 命名空间（`tc_context`、`tc_inbox`、`tc_post`、`tc_reply`、`tc_dm`、`tc_task_list`、`tc_task_claim`、`tc_task_update`、`tc_handoff`、`tc_status` 等），避免与 DSH 内置 agent-team 工具冲突。
  - DSH 原生成员直接调用原生 `tc_*` 工具并受 `tools.restrict()` / `tools.guard()` 约束。
  - 外部 CLI 成员通过 `team-bridge` stdio MCP 接入，使用绑定 **RuntimeSession** 生命周期的 256-bit Bearer Token 仅在 `127.0.0.1` 回环通信，多轮运行持续有效并在 `dispose()` 时立即吊销。
- **完整中英双语 Web UI**：支持多项目侧边栏，内置 **对话流（Stream）**、**任务看板（Tasks）**、**工作流（Workflow，含 Triad Contract 验收与人工审批闸门）**、**团队管理（成员 / 角色 / 运行记录）**、**审批中心（Approvals）** 与 **设置与健康检查（Settings）**。

## 支持的运行时

| 运行时 | 集成方式 | 协作通道 | 工作区与上下文隔离 |
| --- | --- | --- | --- |
| **DSH 原生** | 私有 Cordis Preset 注册表 | 原生 `tc_*` 工具 + `tools.guard()` | 动态成员 Preset 与隔离 Skills |
| **Codex CLI** | 子进程适配器 | `team-bridge` stdio MCP（`127.0.0.1` Token） | 托管 Worktree / 隔离 `.agents/skills` |
| **Antigravity** | `agy acp` 适配器 | `team-bridge` stdio MCP（`127.0.0.1` Token） | 零污染外部运行时目录 |
| **Claude Code** | Claude CLI 适配器 | `team-bridge` stdio MCP（`127.0.0.1` Token） | 托管 Worktree / 隔离 RolePack 上下文 |
| **Qoder CLI** | Qoder CLI 适配器 | `team-bridge` stdio MCP（`127.0.0.1` Token） | 托管 Worktree / 隔离 RolePack 上下文 |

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

### 目录结构

| 路径 | 职责说明 |
| --- | --- |
| `packages/shared` | 共享领域类型、Zod Schema、错误定义与协议常量 |
| `packages/host` | 核心编排引擎、SQLite WAL 账本、RolePack 加载器、Worktree/文件租约、队列调度、Typert RPC 与 Bridge 服务端 |
| `packages/tools` | DSH 原生 `tc_*` 协作工具与权限护栏 |
| `packages/bridge` | 面向外部运行时的 stdio MCP `team-bridge` CLI 与鉴权回环客户端 |
| `packages/adapters/*` | 适配器契约（`contract`）及 5 个运行时实现（`dsh`、`codex`、`antigravity`、`claude`、`qoder`） |
| `packages/client` | 接入 DSH 插槽、侧边栏、布局与多语言的 React Web UI |
| `roles/` | 24 个开箱即用、运行环境无关的内置 RolePack（`role.yaml`、`AGENTS.md`、`mcp.json`） |
| `scripts/` | TypeScript + Vite 客户端构建、产物 ESM 导出校验、RolePack 校验脚本 |
| `tests/` | Vitest 测试套件（账本存储、RolePack、Worktree、适配器/Bridge 与 Web UI） |

## 自定义 RolePack

在 `$DSH_HOME/team-craft/roles/<role-id>/`（全局）或 `<workspace>/.team-craft/roles/<role-id>/`（项目覆盖）下新建目录即可：

```text
my-reviewer/
├── role.yaml       # 角色元数据、默认/允许的运行时、权限能力、工作区模式与预算
├── AGENTS.md       # 角色章程、工作流程与交付规范
├── mcp.json        # 可选：该角色专属外部 MCP 服务配置
└── skills/         # 可选：角色隔离技能（<skill>/SKILL.md）
```

修改或新增内置角色后，执行以下命令校验：

```bash
pnpm run validate:roles
```

## 常用开发命令

```bash
pnpm install              # 安装依赖
pnpm run typecheck        # TypeScript 类型检查
pnpm run build            # 清理 + 编译所有后端/共享包 + 构建 Web 客户端
pnpm run check:artifact   # 校验 package.json exports、ESM 导入、Typert 清单与 cordis.patch.yml
pnpm run validate:roles   # 校验 roles/ 下所有内置 RolePack
pnpm test                 # 运行 Vitest 测试套件
```

## 安全说明

`dsh-team-craft` 编排的本地 Agent 具备读写工作区与执行命令的能力。使用高权限模式或第三方 RolePack 前请阅读 [SECURITY.md](../../SECURITY.md)；如发现安全漏洞，请通过 GitHub Security Advisories 私密上报。

## 参与贡献

- 提交 PR 前请先阅读 [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [AGENTS.md](../../AGENTS.md)。
- 社区互动请遵守 [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md)。
- 版本变更与 DSH 引擎兼容范围见 [CHANGELOG_zh.md](../changelog/CHANGELOG_zh.md)。

## 开源协议

本项目基于 [MIT License](../../LICENSE) 开源。
