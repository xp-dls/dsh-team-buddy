# `@magic-agents/dsh-team-craft`

Multi-runtime Agent Team orchestration plugin for **DeepSeek Harness (`0.2.2-rc.5`)**, supporting **DSH Native Sessions**, **Codex CLI**, and **Antigravity (`agy acp`)** as peer standing team members with per-project RolePacks (`AGENTS.md`, `.agents/skills/<skill>/SKILL.md`, `mcp.json`), isolated git worktrees, and a complete 7-page Web UI.

## Key Architecture Highlights

- **Single SQLite (WAL) Authoritative Ledger** (`packages/host/src/storage.ts`): Atomic single-transaction commits to append-only `ledger_ops` + projection tables, with high-frequency `run_events` stored separately and deterministic projection rebuild support.
- **Layered Global & Project RolePacks** (`packages/host/src/rolepack-store.ts`):
  - Global: `$DSH_HOME/team-craft/roles/<role-id>/`
  - Project override: `<workspace>/.team-craft/roles/<role-id>/`
  - Unified `.agents/skills/<skill>/SKILL.md` discovery and `mcp.json` single external MCP source.
- **Zero-Pollution Worktree Isolation** (`packages/host/src/worktree-manager.ts`):
  - Windows NTFS-safe colon sanitization (`member:<uuid>` -> `member-<uuid>`) and path traversal guards.
  - Managed worktree files are excluded via `git rev-parse --git-path info/exclude` without touching `.gitignore`, plus pre-submit git staging guards.
- **Unified `tc_*` Collaboration Tools & Session-Scoped MCP Bridge**:
  - Tool namespace `tc_*` (`tc_context`, `tc_inbox`, `tc_post`, `tc_reply`, `tc_dm`, `tc_task_list`, `tc_task_claim`, `tc_task_update`, `tc_handoff`, `tc_status`) avoids collisions with DSH 0.2.2-rc.5's built-in `@deepseek-ai/dsh-tool-agent-team` (`team_task_list`, `team_task_update`, etc.).
  - DSH members use native `tc_*` tools + `tools.restrict()` / `tools.guard()` (never mounting `team-bridge`).
  - Codex & Antigravity members use `team-bridge` stdio MCP with **RuntimeSession-scoped** 256-bit Bearer tokens over loopback `127.0.0.1` (surviving multi-turn runs and revoked immediately on `dispose()`).
- **Complete 7-Page Web UI** (`packages/client/src/client/`): `Stream`, `Members` (with DSH Native Session opener), `Tasks` Kanban, `Roles` (Global & Project editor + 3-runtime materialization preview), `Runs`, `Approvals`, and `Settings / Health`.

## Development Commands

```bash
pnpm install
npm run typecheck
npm run build
npm run check:artifact
npm run validate:roles
npm test
```
