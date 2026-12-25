# Changelog

English | [简体中文](CHANGELOG_zh.md)

All notable changes to `@magic-agents/dsh-team-craft` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0-beta.1] - 2026-12-24

First public beta release of `@magic-agents/dsh-team-craft`! Turn DeepSeek Harness into your dedicated Agent team, enabling you to direct and coordinate multiple leading Agents across software engineering, data analysis, documentation, and everyday office work (compatible with DeepSeek Harness `>=0.2.2-rc.5 <0.2.3`).

### Release Highlights

- **Break Silos Across Major Agent Runtimes**: Go beyond a single model or CLI by assembling **DSH Native Sessions**, **Codex CLI**, **Antigravity (`agy acp`)**, **Claude Code**, and **Qoder CLI** into one standing team. Members complement each other as peers — `@`mentioning teammates in project channels, sending direct messages, breaking down and claiming tasks, and handing off deliverables seamlessly.
- **Built-in Collaboration Playbooks & Triad Contract Quality Gates**:
  - Tailored for both **software development** and **office workflows**, shipping with **Freeform Mesh** and **Triad Contract (Audit / Build / Adversarial Validation)** templates, plus support for saving and reusing your own team SOPs.
  - **Stay in charge without drowning in noise**: Under Triad Contract, humans only step in at two crisp approval gates — upfront contract sign-off and evidence-backed final acceptance. Validators independently probe edge cases, write tests, and trigger Host-executed objective verification with preserved evidence, automatically bouncing failures back for fixes.
  - Includes a **Shared Blackboard** to proactively broadcast interface changes and critical pitfalls to the whole team, keeping everyone aligned.
- **24 Ready-to-Use Cross-Domain RolePacks**:
  - Covers **Software Engineering** (Team Lead, Architect, Senior Developer, UI Designer, QA Tester, WeChat Mini Program Developer), **Data & Investment Research** (Data Team Lead, Data Engineer, Statistician, Insight Consultant, Market Analysis, Equity Research), **Office & Content Creation** (Product Manager, PPT/Courseware Designer, Visual Storyteller, Thesis Mentor, Instructional Designer, Enterprise Compliance Counsel), and dedicated **Triad Contract** roles.
  - Supports a **Global Library + Project-Level Overrides** layout, where each role carries its own charter, dedicated skills, and MCP tool setup, with flexible per-member model overrides and custom avatars.
- **Conflict-Free Concurrent Editing & Zero-Pollution Isolation**:
  - In Git repositories, each member works in an isolated Worktree branch in parallel, with handoffs and merges routed through independent review tasks so authors never self-review. All plugin-managed files stay invisibly excluded — **never touching your project's `.gitignore`** — alongside pre-commit staging guards.
  - In non-Git office and document directories, **File Lease locks** automatically coordinate concurrent writes to prevent agents from overwriting each other's work.
- **Portable, Project-Autonomous Team & Memory**:
  - Conversations, task boards, member memory, and role snapshots all live inside your project's `.team-craft/` directory. Move the folder, switch machines, or share the project with teammates, and your entire Agent team's context and history travel with it intact.
- **All-in-One Multi-Project Workspace**:
  - Integrated directly into the DSH sidebar with quick multi-project switching and six dedicated views: **Stream**, **Tasks**, **Workflow**, **Team Management** (`Members` / `Roles` / `Runs`), **Approvals**, and **Settings / Health**.
  - External CLI members connect automatically through a secure loopback bridge with temporary credentials revoked the moment a session ends — ready out of the box with zero external network exposure.
