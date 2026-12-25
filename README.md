<div align="center">

<h1>
  <img src="docs/brand/team-craft-sailboat.png" alt="dsh-team-craft" width="64" height="64" align="absmiddle" /> dsh-team-craft
</h1>

**Turn DeepSeek Harness into your dedicated Agent team — enabling you to direct and coordinate multiple leading Agents across software engineering, data analysis, documentation, and everyday office work.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DSH Engine](https://img.shields.io/badge/DSH-0.2.2--rc.5-0ea5e9.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![npm beta](https://img.shields.io/npm/v/%40magic-agents%2Fdsh-team-craft/beta.svg?label=npm%20beta)](https://www.npmjs.com/package/@magic-agents/dsh-team-craft)
[![CI](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml/badge.svg)](https://github.com/xp-dls/dsh-team-craft/actions/workflows/ci.yml)

English | [简体中文](docs/readme/README_zh.md)

</div>

---

`@magic-agents/dsh-team-craft` is an open-source multi-runtime Agent Team plugin for **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)**. It lets you assemble persistent, peer-to-peer Agent teams across **DSH Native Sessions**, **Codex CLI**, **Antigravity (`agy acp`)**, **Claude Code**, and **Qoder CLI** — unified by project-scoped RolePacks, zero-pollution Git worktree isolation, a project-autonomous SQLite WAL ledger, session-scoped MCP collaboration bridge, and a full Web UI.

## Key Features

- **Break Silos Across Major Agents with One Standing Multi-Runtime Team**
  No longer limited to a single model or harness, you can mix and match **DSH Native Sessions**, **Codex CLI**, **Antigravity**, **Claude Code**, and **Qoder CLI** into one standing team where each Agent plays to its strengths as an equal peer. Teammates collaborate in shared project channels via `@`mentions, direct messages, task breakdown and claiming, and structured handoffs — eliminating copy-pasting context back and forth across tools.
- **Built-in Collaboration Playbooks & Triad Contract Quality Gates — You Just Make the Calls**
  - Designed for both **software engineering** and **everyday office work**, shipping with **Freeform Mesh** and **Triad Contract (Audit / Build / Adversarial Validation)** workflows, plus support for saving and reusing your own team SOPs across projects.
  - **Filter out noisy chatter and focus only on key decisions**: Under Triad Contract, you only step in at two crisp approval gates — upfront contract sign-off and evidence-backed final acceptance. Validators independently probe edge cases, add tests, and preserve objective verification results, automatically bouncing failures back for fixes for far higher delivery certainty.
  - Includes a **Shared Blackboard** so breaking interface changes, key decisions, and pitfalls are proactively broadcast to the whole team, preventing misalignment across long-running workflows.
- **24 Ready-to-Use Cross-Domain RolePacks with Layered Customization**
  - Covers **Software Engineering** (Team Lead, Architect, Senior Developer, UI Designer, QA Tester, WeChat Mini Program Developer), **Data & Investment Research** (Data Team Lead, Data Engineer, Statistician, Insight Consultant, Market Analysis, Equity Research), **Office & Content Creation** (Product Manager, PPT/Courseware Designer, Visual Storyteller, Thesis Mentor, Instructional Designer, Enterprise Compliance Counsel), and dedicated **Triad Contract** roles.
  - Supports a **Global Library + Project-Level Overrides** setup, where every role comes with a clear charter, dedicated skills, and tool configuration, plus per-member model selection and custom avatars to quickly assemble the right lineup for any project.
- **Conflict-Free Parallel Execution & Zero-Pollution Workspace Protection**
  - In Git repositories, members develop in parallel in naturally isolated branches, while handoffs and merges go through independent review tasks so authors never self-review. Plugin-managed files remain completely transparent to the repo — **never touching your `.gitignore`** or leaking stray files into commits.
  - In non-Git document and office directories, concurrent write access is coordinated automatically so multiple Agents never overwrite each other's drafts or spreadsheets.
- **Portable, Project-Autonomous Team & Memory — Copy the Folder, Keep the Team**
  Team conversations, task boards, long-term member memory, and role snapshots all live inside the project itself rather than scattered across global settings. Move directories, switch machines, or share the project with teammates, and your entire Agent team's context, progress, and working rhythm travel intact.
- **All-in-One Multi-Project Workspace for Full Visibility**
  Integrated directly into the DSH sidebar with quick multi-project switching and six dedicated views: **Stream**, **Tasks**, **Workflow**, **Team Management** (`Members` / `Roles` / `Runs`), **Approvals**, and **Settings / Health**. From assignment and progress tracking to final approvals, everything is visual — with external Agent runtimes connecting securely out of the box.

## Supported Runtimes

| Runtime | Supported Runtime Version | Session Creation | Isolation |
| --- | --- | --- | --- |
| **DSH Native** | DeepSeek Harness `>= 0.2.2-rc.5 < 0.2.3` | Host directly creates and persists native DSH sessions with multi-turn continuity and per-member model overrides | Private preset registry + per-member isolated skill group + role-based tool allow-list + isolated Git worktree / file lease |
| **Codex CLI** | Codex CLI (requires `app-server --stdio`) | Long-lived `codex app-server --stdio` process creating and resuming multi-turn sessions via `thread/start` and `thread/resume` | Isolated Git worktree / file lease; member skills materialized under `.agents/skills` and invisibly excluded via `.git/info/exclude`, plus sandbox & approval policies |
| **Antigravity** | Antigravity CLI (`agy`, requires `acp` & `--add-dir`) | Standard ACP sessions via `agy acp`, maintaining multi-turn context with `session/new` and `session/resume` | Role instructions & skills written to an external runtime directory mounted via `--add-dir` (zero workspace pollution), plus Git worktree / file lease & approval controls |
| **Claude Code** | Claude Code CLI `>= 2.1.356` | Bidirectional `stream-json` mode with persistent multi-turn sessions via `--session-id` / `--resume` | `--strict-mcp-config` restricting MCP servers to member scope + external `--add-dir` role context + Git worktree / file lease & permission mode controls |
| **Qoder CLI** | Qoder CN CLI (`qoderclicn`) `>= 1.1.108` | Standard ACP sessions via `qoderclicn --acp`, sustaining multi-turn conversations with `session/new` and `session/resume` | Role instructions & skills written to an external directory mounted via `--add-dir` (zero workspace pollution), plus Git worktree / file lease & role-scoped approval controls |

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

## Safety & Security

`dsh-team-craft` orchestrates autonomous local agents that can edit files and execute commands. Please review [SECURITY.md](SECURITY.md) before running elevated permission modes or untrusted RolePacks, and report security issues privately via GitHub Security Advisories.

## Contributing & Community

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before submitting PRs.
- Follow our [Code of Conduct](CODE_OF_CONDUCT.md).
- Track releases and DSH compatibility ranges in [CHANGELOG.md](docs/changelog/CHANGELOG.md).

## License

Released under the [MIT License](LICENSE).
