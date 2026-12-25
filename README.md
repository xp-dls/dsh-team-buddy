<div align="center">

# `dsh-team-craft`

**Turn DeepSeek Harness into your own AI company — assemble, direct, and scale a team of AI agents to handle coding, docs, and office work while you call the shots.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DSH Engine](https://img.shields.io/badge/DSH-0.2.2--rc.5-0ea5e9.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![npm beta](https://img.shields.io/npm/v/%40magic-agents%2Fdsh-team-craft/beta.svg?label=npm%20beta)](https://www.npmjs.com/package/@magic-agents/dsh-team-craft)
[![CI](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml/badge.svg)](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml)

English | [简体中文](docs/readme/README_zh.md)

</div>

---

`@magic-agents/dsh-team-craft` is an open-source multi-runtime Agent Team plugin for **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)**. It lets you assemble persistent, peer-to-peer AI engineering and domain teams across **DSH Native Sessions**, **Codex CLI**, **Antigravity (`agy acp`)**, **Claude Code**, and **Qoder CLI** — unified by project-scoped RolePacks, isolated Git worktrees, a project-autonomous SQLite WAL ledger, session-scoped MCP collaboration tools, and a full Web UI.

## Key Features

- **5 Peer Agent Runtimes in One Team**: Mix and match DSH Native Sessions, Codex CLI, Antigravity ACP, Claude Code, and Qoder CLI as standing team members sharing the same threads, task board, and handoffs.
- **Project-Autonomous Storage (`<workspace>/.team-craft/`)**: Authoritative SQLite (WAL) ledger (`ledger_ops` + deterministic projection tables + separated `run_events`), member memory, and role snapshots sink directly into the project directory so teams can be migrated cleanly across folders or machines.
- **Layered Global & Project RolePacks (24 Built-in Roles)**:
  - Global roles: `$DSH_HOME/team-craft/roles/<role-id>/`
  - Project overrides: `<workspace>/.team-craft/roles/<role-id>/`
  - Standard layout: `role.yaml`, `AGENTS.md`, `mcp.json`, and unified `.agents/skills/<skill>/SKILL.md` discovery.
- **Zero-Pollution Workspace Isolation**:
  - Isolated Git worktrees with Windows NTFS-safe path sanitization (`member:<uuid>` → `member-<uuid>`) and path traversal guards.
  - Managed files hidden via `git rev-parse --git-path info/exclude` (never mutating your repository's `.gitignore`), plus pre-submit Git staging guards and file-lease coordination for non-Git directories.
- **Unified `tc_*` Collaboration Tools & Loopback MCP Bridge**:
  - Dedicated `tc_*` tool namespace (`tc_context`, `tc_inbox`, `tc_post`, `tc_reply`, `tc_dm`, `tc_task_list`, `tc_task_claim`, `tc_task_update`, `tc_handoff`, `tc_status`, and more) avoids collisions with DSH's built-in agent-team tools.
  - DSH members execute native `tc_*` tools with `tools.restrict()` / `tools.guard()`.
  - External runtimes connect through `team-bridge` stdio MCP backed by **RuntimeSession-scoped** 256-bit Bearer tokens over `127.0.0.1`, surviving multi-turn runs and revoked immediately on `dispose()`.
- **Full Built-in Web UI (EN / ZH)**: Multi-project sidebar with dedicated pages for **Stream**, **Tasks Kanban**, **Workflow** (including Triad Contract verification & Human Gates), **Team Management** (`Members`, `Roles`, `Runs`), **Approvals**, and **Settings / Health**.

## Supported Runtimes

| Runtime | Integration Mode | Collaboration Channel | Workspace & Context Isolation |
| --- | --- | --- | --- |
| **DSH Native** | Private Cordis preset registry | Native `tc_*` tools + `tools.guard()` | Dynamic per-member preset & scoped skills |
| **Codex CLI** | Subprocess adapter | `team-bridge` stdio MCP (`127.0.0.1` token) | Managed worktree / isolated `.agents/skills` |
| **Antigravity** | `agy acp` adapter | `team-bridge` stdio MCP (`127.0.0.1` token) | Zero-pollution external runtime directory |
| **Claude Code** | Claude CLI adapter | `team-bridge` stdio MCP (`127.0.0.1` token) | Managed worktree / isolated RolePack context |
| **Qoder CLI** | Qoder CLI adapter | `team-bridge` stdio MCP (`127.0.0.1` token) | Managed worktree / isolated RolePack context |

## Installation

### Prerequisites

- **DeepSeek Harness**: `>= 0.2.2-rc.5 < 0.2.3`
- **Node.js**: `>= 22.13.0`
- **pnpm**: `11.x` (for building from source)

### Option 1: Install in DSH Desktop App (Recommended)

1. Open **DeepSeek Harness Desktop**.
2. Go to **Plugins** in the left sidebar → click **Add plugin** (or **Install a third-party plugin**).
3. Enter `@magic-agents/dsh-team-craft@beta` (public beta; or `@magic-agents/dsh-team-craft` for stable releases, or the absolute path to your built local checkout) and click **Install**.
4. Approve dependency build scripts if prompted, then restart DSH Desktop.

> **Note**: The `desktop` profile is managed exclusively by the DSH Electron app. Always install/manage desktop plugins through the Desktop UI rather than `dsh plugin --profile desktop`.

### Option 2: Install via DSH CLI (`web` / non-desktop profiles)

```bash
# Install public beta from npm
dsh plugin --profile web add @magic-agents/dsh-team-craft@beta

# Or link a locally built checkout
dsh plugin --profile web add link:/absolute/path/to/dsh-team-craft
```

### Option 3: Build from Source

```bash
git clone https://github.com/xp-dls/dsh-team-craft.git
cd dsh-team-craft
pnpm install
pnpm run build
pnpm run check:artifact
pnpm run validate:roles
```

Then install the cloned root directory in DSH Desktop (**Plugins → Add plugin**) or link it via CLI for non-desktop profiles.

## Architecture Overview

```mermaid
flowchart LR
  UI["DSH Web Client UI<br/>(packages/client)"] <-->|Typert RPC / Remote| Host["Team Craft Host Engine<br/>(packages/host + SQLite WAL)"]
  Host --> DSH["DSH Adapter<br/>(Native tc_* tools)"]
  Host --> Bridge["Loopback MCP Bridge<br/>(127.0.0.1 + Session Token)"]
  Bridge <--> Ext["External CLI Adapters<br/>Codex / Antigravity / Claude / Qoder"]
  Host --> Roles["Layered RolePack Store<br/>(Global + .team-craft/roles)"]
  Host --> WT["Worktree & File Lease Manager<br/>(.git/info/exclude isolation)"]
```

### Repository Layout

| Path | Responsibility |
| --- | --- |
| `packages/shared` | Shared domain types, Zod schemas, error taxonomy, and protocol constants |
| `packages/host` | Core orchestration engine, SQLite WAL ledger, RolePack store, worktree/file-lease manager, queue planner, Typert RPC & bridge server |
| `packages/tools` | Native DSH `tc_*` collaboration tool definitions and guards |
| `packages/bridge` | Stdio MCP `team-bridge` CLI and authenticated loopback client for external runtimes |
| `packages/adapters/*` | Adapter contract (`contract`) and runtime implementations (`dsh`, `codex`, `antigravity`, `claude`, `qoder`) |
| `packages/client` | React Web UI integrated into DSH slots, sidebar, layout, and localization |
| `roles/` | 24 built-in, runtime-agnostic RolePacks (`role.yaml`, `AGENTS.md`, `mcp.json`) |
| `scripts/` | TypeScript + Vite client build, artifact ESM verification, and RolePack validation scripts |
| `tests/` | Vitest suites covering storage ledger, RolePacks, worktrees, adapters/bridge, and Web UI |

## Authoring Custom RolePacks

Create a folder under `$DSH_HOME/team-craft/roles/<role-id>/` (global) or `<workspace>/.team-craft/roles/<role-id>/` (project override):

```text
my-reviewer/
├── role.yaml       # Role metadata, default/allowed runtimes, capabilities, workspace mode, budget
├── AGENTS.md       # Role charter, operating workflow, and delivery standards
├── mcp.json        # Optional external MCP server definitions
└── skills/         # Optional role-scoped skills (<skill>/SKILL.md)
```

Validate all built-in RolePacks with:

```bash
pnpm run validate:roles
```

## Development Commands

```bash
pnpm install              # Install dependencies
pnpm run typecheck        # TypeScript type-checking
pnpm run build            # Clean + compile all packages + bundle Web client
pnpm run check:artifact   # Verify all package.json exports, ESM imports, Typert manifest & cordis.patch.yml
pnpm run validate:roles   # Validate all RolePacks under roles/
pnpm test                 # Run Vitest suite
```

## Safety & Security

`dsh-team-craft` orchestrates autonomous local agents that can edit files and execute commands. Please review [SECURITY.md](SECURITY.md) before running elevated permission modes or untrusted RolePacks, and report security issues privately via GitHub Security Advisories.

## Contributing & Community

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before submitting PRs.
- Follow our [Code of Conduct](CODE_OF_CONDUCT.md).
- Track releases and DSH compatibility ranges in [CHANGELOG.md](docs/changelog/CHANGELOG.md).

## License

Released under the [MIT License](LICENSE).
