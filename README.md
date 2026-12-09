# `@dsh-team-buddy/dsh-team-buddy`

Multi-runtime Agent Team orchestration plugin for **DeepSeek Harness (`0.2.2-rc.5`)**, supporting **DSH Native Sessions**, **Codex CLI**, and **Antigravity (`agy acp`)** as peer standing team members with per-project RolePacks (`AGENTS.md`, `.agents/skills/<skill>/SKILL.md`, `mcp.json`), isolated git worktrees, and a complete 7-page Web UI.

## Key Architecture Highlights

- **Single SQLite (WAL) Authoritative Ledger** (`packages/host/src/storage.ts`): Atomic single-transaction commits to append-only `ledger_ops` + projection tables, with high-frequency `run_events` stored separately and deterministic projection rebuild support.
- **Layered Global & Project RolePacks** (`packages/host/src/rolepack-store.ts`):
  - Global: `$DSH_HOME/team-buddy/roles/<role-id>/`
  - Project override: `<workspace>/.team-buddy/roles/<role-id>/`
  - Unified `.agents/skills/<skill>/SKILL.md` discovery and `mcp.json` single external MCP source.
- **Zero-Pollution Worktree Isolation** (`packages/host/src/worktree-manager.ts`):
  - Windows NTFS-safe colon sanitization (`member:<uuid>` -> `member-<uuid>`) and path traversal guards.
  - Managed worktree files are excluded via `git rev-parse --git-path info/exclude` without touching `.gitignore`, plus pre-submit git staging guards.
- **Unified `tb_*` Collaboration Tools & Session-Scoped MCP Bridge**:
  - Tool namespace `tb_*` (`tb_context`, `tb_inbox`, `tb_post`, `tb_reply`, `tb_dm`, `tb_task_list`, `tb_task_claim`, `tb_task_update`, `tb_handoff`, `tb_status`) avoids collisions with DSH 0.2.2-rc.5's built-in `@deepseek-ai/dsh-tool-agent-team` (`team_task_list`, `team_task_update`, etc.).
  - DSH members use native `tb_*` tools + `tools.restrict()` / `tools.guard()` (never mounting `team-bridge`).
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

## Documentation

- [01-feasibility-analysis.md](docs/01-feasibility-analysis.md)
- [02-technical-design.md](docs/02-technical-design.md)
