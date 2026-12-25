# Changelog

English | [简体中文](CHANGELOG_zh.md)

All notable changes to `@magic-agents/dsh-team-craft` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0-beta.1] - 2026-12-24

Initial public beta release of `@magic-agents/dsh-team-craft` for DeepSeek Harness (`>=0.2.2-rc.5 <0.2.3`).

### Added

- **Multi-Runtime Agent Team Orchestration**: Peer standing team member adapters for **DSH Native Sessions**, **Codex CLI**, **Antigravity (`agy acp`)**, **Claude Code**, and **Qoder CLI**.
- **Project-Autonomous Storage (`<workspace>/.team-craft/`)**: Single SQLite (WAL) authoritative ledger (`ledger_ops` + projection tables + separated `run_events`), memory, role snapshots, and portable project migration across directories and machines.
- **Layered Global & Project RolePacks**: Global (`$DSH_HOME/team-craft/roles/`) and project-level (`<workspace>/.team-craft/roles/`) RolePacks with 24 built-in roles, unified `.agents/skills/<skill>/SKILL.md` discovery, and `mcp.json` support.
- **Zero-Pollution Workspace Isolation**: Git worktree isolation via `.git/info/exclude` (never mutating `.gitignore`), Windows NTFS-safe path sanitization, pre-submit staging guards, and file-lease coordination for non-Git workspaces.
- **Unified `tc_*` Collaboration Tools & Session-Scoped MCP Bridge**: Native DSH `tc_*` tools with `tools.restrict()` / `tools.guard()`, and stdio `team-bridge` MCP with RuntimeSession-scoped 256-bit Bearer tokens over loopback `127.0.0.1` for external runtimes.
- **Full Web UI**: Multi-project sidebar and pages for `Stream`, `Tasks` Kanban, `Workflow` (including Triad Contract verification & Human Gates), `Team Management` (`Members` / `Roles` / `Runs`), `Approvals`, and `Settings / Health` with English/Chinese localization.
- **Open-Source Readiness**: MIT license, bilingual README (`README.md` / `README_zh.md`), security policy, contribution guidelines, `AGENTS.md`, and GitHub Actions CI/Release workflows.
