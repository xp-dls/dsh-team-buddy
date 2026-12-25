# 更新日志

[English](CHANGELOG.md) | 简体中文

本文件记录 `@magic-agents/dsh-team-craft` 的所有重要变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本（Semantic Versioning）](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0-beta.1] - 2026-12-24

`@magic-agents/dsh-team-craft` 首个公开测试版，面向 DeepSeek Harness（`>=0.2.2-rc.5 <0.2.3`）。

### 新增

- **多运行时 Agent 团队编排**：支持 **DSH 原生会话**、**Codex CLI**、**Antigravity（`agy acp`）**、**Claude Code** 与 **Qoder CLI** 作为对等常驻团队成员协同工作。
- **项目自包含存储（`<workspace>/.team-craft/`）**：单一 SQLite（WAL）权威账本（`ledger_ops` + 可重建投影表 + 独立 `run_events`）、成员记忆与角色快照，支持跨目录与跨机器迁移。
- **全局 + 项目分层 RolePack**：支持全局（`$DSH_HOME/team-craft/roles/`）与项目级（`<workspace>/.team-craft/roles/`）RolePack，内置 24 个通用角色，统一 `.agents/skills/<skill>/SKILL.md` 技能发现与 `mcp.json` 配置。
- **零污染工作区隔离**：通过 `.git/info/exclude` 实现 Git Worktree 隔离（不污染仓库 `.gitignore`），内置 Windows NTFS 路径清洗、提交前暂存护栏，以及面向非 Git 目录的文件租约（File Lease）并发协调。
- **统一 `tc_*` 协作工具与会话级回环 MCP Bridge**：DSH 原生成员通过原生 `tc_*` 工具配合 `tools.restrict()` / `tools.guard()` 协作；外部运行时通过 stdio `team-bridge` MCP 接入，并采用绑定 RuntimeSession 生命周期的 256-bit Bearer Token 仅在 `127.0.0.1` 回环通信。
- **完整中英双语 Web UI**：支持多项目侧边栏，内置 `Stream`（对话流）、`Tasks`（任务看板）、`Workflow`（工作流，含 Triad Contract 验收与人工审批闸门）、`Team Management`（成员 / 角色 / 运行记录）、`Approvals`（审批中心）与 `Settings / Health`（设置与健康检查）页面。
- **开源规范与自动化工作流**：提供 MIT 协议、中英双语文档、安全策略、贡献指南、`AGENTS.md` 以及 GitHub Actions CI/Release 工作流。
