# Contributing to `dsh-team-craft`

Thank you for your interest in contributing to `@magic-agents/dsh-team-craft`!

## Prerequisites

- **Node.js**: `>= 22.13.0` (matching `engines.node` in `package.json`)
- **pnpm**: `11.x` (`corepack enable` or install `pnpm@11.21.0`)
- **DeepSeek Harness (DSH)**: `>= 0.2.2-rc.5 < 0.2.3`
- **Git**: required for worktree isolation tests

## Getting Started

```bash
git clone https://github.com/xp-dls/dsh-team-craft.git
cd dsh-team-craft
pnpm install
pnpm run build
pnpm run check:artifact
pnpm run validate:roles
pnpm test
```

## Local Development Loop with DeepSeek Harness

DSH does **not** compile TypeScript on the fly or hot-reload linked host JS bundles. Follow this loop when testing locally in DSH:

1. Make your code or RolePack edits.
2. Rebuild all bundles:
   ```bash
   pnpm run build
   pnpm run check:artifact
   ```
3. Install the local directory in DSH:
   - **Desktop App**: Open **Plugins** → **Add plugin** / **Install a third-party plugin** → enter the absolute path to your local `dsh-team-craft` root directory.
   - **CLI (non-desktop profiles, e.g. `web`)**:
     ```bash
     dsh plugin --profile web add link:/absolute/path/to/dsh-team-craft
     ```
4. Restart DSH to load the updated host and client bundles.

> Note: Do not run `dsh plugin --profile desktop ...` from the CLI; the desktop profile is managed exclusively by the DSH Electron app UI.

## Ways to Contribute

- **Bug Reports**: Open a GitHub Issue using the Bug Report template with OS, DSH version, affected runtime(s), and reproduction steps.
- **Feature Requests & Architecture Discussions**: Start a Discussion or open a Feature Request issue before implementing large behavioral changes.
- **Runtime Adapters**: Improvements to `packages/adapters/*` (DSH, Codex, Antigravity, Claude Code, Qoder) or proposals for new peer runtimes.
- **RolePacks**: Adding or refining reusable, platform-agnostic roles under `roles/<role-id>/`.
- **Documentation & Localization**: Improving English/Chinese docs, tutorials, and Web UI i18n.

## RolePack Contribution Guidelines

Every built-in RolePack under `roles/<role-id>/` must:

- Contain `role.yaml`, `AGENTS.md`, and `mcp.json` (plus optional `.agents/skills/` or helper scripts).
- Pass `pnpm run validate:roles` without errors.
- Be **runtime-agnostic** and **open-source clean** — no proprietary telemetry, internal corporate URLs, hardcoded credentials, or vendor-locked hidden skills.

## Pull Request Process

1. Fork the repository and create a focused branch from `main` (e.g., `fix/worktree-windows-path` or `feat/role-reviewer`).
2. Keep PRs scoped to a single concern; read [AGENTS.md](AGENTS.md) for package boundary rules and invariants.
3. Add or update unit tests in `tests/` when changing behavior.
4. Run verification checks before opening the PR:
   ```bash
   pnpm run build
   pnpm run check:artifact
   pnpm run validate:roles
   pnpm test
   ```
5. Fill out the Pull Request template clearly, including screenshots for Web UI changes.

## Code of Conduct

Please review and follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all project interactions.
