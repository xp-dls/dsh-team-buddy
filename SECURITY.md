# Security Policy

## Experimental Software Notice

`@magic-agents/dsh-team-craft` orchestrates multiple local AI agent runtimes (DeepSeek Harness, Codex CLI, Antigravity, Claude Code, and Qoder CLI) that may read/write workspace files, execute shell commands, manage Git worktrees, and communicate over a local MCP bridge.

This project is released as **experimental developer software**. While it implements defense-in-depth safeguards, **it is not a hardened OS/VM security sandbox**:

- Always review RolePack permissions (`capabilities.fs`, `capabilities.shell`, `capabilities.network`, and runtime `options`) before enabling autonomous or full-access execution modes.
- Never run untrusted RolePacks, untrusted external MCP servers, or untrusted repositories with elevated execution permissions without an external isolation boundary (such as a container or dedicated VM).
- Keep sensitive credentials and API keys out of `AGENTS.md`, `role.yaml`, and committed `mcp.json` files.

## Built-in Security Safeguards

- **Loopback-Only MCP Bridge**: External runtimes communicate with the Host over `127.0.0.1` using RuntimeSession-scoped 256-bit Bearer tokens that are revoked immediately upon session disposal.
- **Native Tool Isolation for DSH Members**: DSH native members receive scoped `tc_*` collaboration tools via `tools.restrict()` / `tools.guard()` and never mount the external `team-bridge`.
- **Workspace & Worktree Guards**: Managed worktrees enforce path traversal checks, Windows NTFS-safe identifier sanitization, `.git/info/exclude` anti-pollution rules, and pre-submit Git staging guards.
- **Human-in-the-Loop Approvals**: Sensitive actions and handoffs can be gated behind explicit approval workflows in the Web UI.

## Supported Versions

Security fixes are applied to the latest minor/pre-release line targeting the currently supported DeepSeek Harness engine range declared in `package.json`:

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or discussions.**

Instead, use **GitHub Private Vulnerability Reporting** on this repository:

1. Go to the **Security** tab of `https://github.com/xp-dls/dsh-team-craft`.
2. Click **Advisories** → **Report a vulnerability**.
3. Provide as much detail as possible:
   - Affected component (`host`, `bridge`, `adapters/*`, `tools`, `client`, or specific `roles/*`)
   - DeepSeek Harness version, plugin version, Node.js version, and OS
   - Minimal reproduction steps or proof-of-concept
   - Potential impact and suggested remediation (if any)

We aim to acknowledge reports within 5 business days and coordinate a fix and disclosure timeline with you.
