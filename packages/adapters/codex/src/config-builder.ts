/**
 * Codex MCP & config builders.
 *
 * Priority order (never silently copies `auth.json` or pollutes `~/.codex/config.toml`):
 * 1. `thread/start.config.mcp_servers`
 * 2. `codex app-server -c mcp_servers.<name>....` CLI TOML overrides
 */

import type { McpJsonConfig } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { BridgeConnectionSpec } from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'
import type { CodexMcpServerSpec } from './protocol.js'

function tomlQuote(value: string): string {
  return JSON.stringify(value)
}

function tomlArray(values: readonly string[]): string {
  return `[${values.map(tomlQuote).join(', ')}]`
}

export function buildCodexMcpServersMap(
  roleMcp: McpJsonConfig,
  bridge?: BridgeConnectionSpec,
): Record<string, CodexMcpServerSpec> {
  const servers: Record<string, CodexMcpServerSpec> = {}

  if (bridge) {
    servers.team = {
      command: process.execPath,
      args: [
        bridge.bridgeScriptPath,
        '--endpoint',
        bridge.endpoint,
        '--member',
        bridge.memberId,
        '--tools',
        bridge.allowedTools.join(','),
      ],
      env: {
        TB_BRIDGE_TOKEN: bridge.token,
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
    }
  }

  for (const [name, cfg] of Object.entries(roleMcp.mcpServers)) {
    if (cfg.transport === 'stdio' && cfg.command) {
      servers[name] = {
        command: cfg.command,
        ...(cfg.args ? { args: cfg.args } : {}),
        ...(cfg.env ? { env: cfg.env } : {}),
      }
    } else if (cfg.url) {
      servers[name] = {
        url: cfg.url,
        ...(cfg.headers ? { headers: cfg.headers } : {}),
      }
    }
  }

  return servers
}

/**
 * Convert MCP server definitions into `codex app-server -c <dotted.key>=<toml>` arguments.
 */
export function buildCodexCliOverrides(servers: Readonly<Record<string, CodexMcpServerSpec>>): string[] {
  const args: string[] = []
  for (const [name, spec] of Object.entries(servers)) {
    const safeName = /^[a-zA-Z0-9_-]+$/.test(name) ? name : tomlQuote(name)
    if (spec.command) {
      args.push('-c', `mcp_servers.${safeName}.command=${tomlQuote(spec.command)}`)
    }
    if (spec.args && spec.args.length > 0) {
      args.push('-c', `mcp_servers.${safeName}.args=${tomlArray(spec.args)}`)
    }
    if (spec.env) {
      for (const [k, v] of Object.entries(spec.env)) {
        args.push('-c', `mcp_servers.${safeName}.env.${k}=${tomlQuote(v)}`)
      }
    }
    if (spec.url) {
      args.push('-c', `mcp_servers.${safeName}.url=${tomlQuote(spec.url)}`)
    }
  }
  return args
}
