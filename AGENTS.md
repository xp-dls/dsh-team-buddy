# AGENTS.md — Contributor & AI Coding Agent Guide

This document describes the architecture boundaries, invariants, build pipeline, and verification commands for `@magic-agents/dsh-team-craft` so both human contributors and AI coding agents can work safely in this repository.

## 1. Repository Overview

`@magic-agents/dsh-team-craft` is a single-root-package DeepSeek Harness (`dsh`) bundle plugin (`cordis.patch.yml` + `package.json` `exports` + `dsh.client` manifest). Source code lives under `packages/*/src` and is compiled into `packages/*/lib` by `scripts/build-packages.mjs` and `scripts/build-client.mjs`.

```text
packages/
├── shared/src                 # Pure domain types, Zod schemas, protocol constants (no Node-only or browser-only side effects)
├── host/src                   # DSH host plugin: SQLite WAL ledger, RolePackStore, WorktreeManager, FileLease, QueuePlanner, BridgeServer, Typert RPC
├── tools/src                  # Native DSH `tc_*` collaboration tool plugin
├── bridge/src                 # Stdio MCP `team-bridge` CLI + loopback HTTP client for external CLI runtimes
├── adapters/
│   ├── contract/src           # Runtime adapter interface & shared session types
│   ├── dsh/src                # DSH native session adapter + member skills/context isolation
│   ├── codex/src              # Codex CLI runtime adapter
│   ├── antigravity/src        # Antigravity (`agy acp`) runtime adapter
│   ├── claude/src             # Claude Code CLI runtime adapter
│   └── qoder/src              # Qoder CLI runtime adapter
└── client/src                 # DSH Web UI plugin (React 18 + Vite bundle, consumes Typert remote & DSH client UI slots)
```

## 2. Core Architectural Invariants

Never violate these invariants when modifying the codebase:

1. **Bundle Contract (`package.json` + `cordis.patch.yml`)**:
   - Every entry in `package.json` `"exports"` must resolve to a built artifact under `packages/*/lib`.
   - `cordis.patch.yml` isolates `@deepseek-ai/dsh-agent-preset-registry` inside `team-craft-scope` so member presets never leak into ordinary DSH sessions.
   - The `./typert` export must expose a valid `TYPERT` manifest matching `package.json` `"name"` (`@magic-agents/dsh-team-craft`) and `face === "host"`.
   - Always verify with `pnpm run check:artifact` after building.
2. **Collaboration Tool Namespace (`tc_*`)**:
   - All Team Craft collaboration tools use the `tc_*` prefix to avoid collisions with DSH's built-in `@deepseek-ai/dsh-tool-agent-team` (`team_*`).
   - DSH native members must use native `tc_*` tools with `tools.restrict()` / `tools.guard()`, and must **never** mount `team-bridge`.
   - External CLI adapters (Codex, Antigravity, Claude Code, Qoder) communicate exclusively via `team-bridge` over loopback `127.0.0.1` using RuntimeSession-scoped 256-bit Bearer tokens revoked immediately on `dispose()`.
3. **Project-Autonomous Storage (`<workspace>/.team-craft/`)**:
   - Project state (SQLite WAL ledger, memory, role snapshots, worktrees) lives under `<workspace>/.team-craft/` so project folders are self-contained and portable.
   - Ledger mutations must remain single-transaction atomic (`ledger_ops` + projection tables), with high-frequency `run_events` kept separate.
4. **Zero-Pollution Worktree Isolation**:
   - Never mutate a target repository's tracked `.gitignore`. Managed files must be excluded via `git rev-parse --git-path info/exclude`.
   - Always sanitize identifiers for Windows NTFS safety (e.g., colons) and guard against path traversal (`assertInsideRoot`).
5. **Open-Source Clean RolePacks (`roles/`)**:
   - Built-in RolePacks must remain runtime-agnostic and free of proprietary telemetry, internal corporate URLs, credentials, or hidden vendor-locked skills.
   - Every role under `roles/<role-id>/` must pass `pnpm run validate:roles`.

## 3. Dependency & Layer Boundaries

- `packages/shared` must not import from `host`, `client`, `bridge`, `tools`, or `adapters/*`.
- `packages/adapters/contract` may import from `shared`, but never from concrete adapters or `host`.
- `packages/client` must only talk to `packages/host` via the Typert remote / DSH client bridge — never import Node-only host modules into browser client code.
- Keep `engines.dsh` and `@deepseek-ai/dsh-*` `peerDependencies` aligned (`>=0.2.2-rc.5 <0.2.3`) unless intentionally upgrading the target DSH version.

## 4. Build & Verification Commands

Run these commands from the repository root after making changes:

```bash
pnpm install              # Install dependencies (Node >= 22.13.0, pnpm 11)
pnpm run build            # Clean + compile TS packages + build Vite web client
pnpm run check:artifact   # Verify exports, ESM imports, Typert manifest & cordis.patch.yml
pnpm run validate:roles   # Validate all RolePacks in roles/
pnpm run typecheck        # Run full tsc --noEmit check
pnpm test                 # Run Vitest test suite
```

## 5. Testing Conventions

- Tests live in `tests/` (`storage-ledger.spec.ts`, `rolepack-and-worktree.spec.ts`, `adapters-and-bridge.spec.ts`, `ui-app.spec.tsx`).
- Avoid hardcoding host-specific machine paths in new tests; use `os.tmpdir()` / temporary fixtures and clean them up after each test.
- Ensure cross-platform compatibility (Windows + Linux/macOS path separators and line endings).
