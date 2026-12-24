/** Strict Zod (4.6.6) validation schemas for RolePack `role.yaml` and `mcp.json`. */

import { z } from 'zod'
import { RESERVED_MCP_TEAM_NAME } from './constants.js'
import type { McpJsonConfig, RoleYamlConfig } from './types.js'

const runtimeKindSchema = z.enum(['dsh', 'codex', 'antigravity', 'claude', 'qoder'])

export const roleYamlSchema = z.object({
  apiVersion: z.literal('team-buddy/v1'),
  kind: z.literal('Role'),
  id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/, 'Role id must be lowercase alphanumeric with - or _'),
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(1000),
  charter: z.string().min(1).default('./AGENTS.md'),
  triadTrack: z.enum(['auditor', 'builder', 'validator']).optional(),
  runtime: z.object({
    default: runtimeKindSchema.default('dsh'),
    allowed: z.array(runtimeKindSchema).min(1).default(['dsh', 'codex', 'antigravity', 'claude', 'qoder']),
    model: z.object({
      dsh: z.string().optional(),
      codex: z.string().optional(),
      antigravity: z.string().optional(),
      claude: z.string().optional(),
      qoder: z.string().optional(),
    }).optional(),
    options: z.object({
      codex: z.object({
        approvalPolicy: z.enum(['never', 'on-request', 'untrusted']).optional(),
        sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
      }).optional(),
      antigravity: z.object({
        commandExecutionPolicy: z.enum(['off', 'sandbox', 'auto', 'eager']).optional(),
      }).optional(),
      claude: z.object({
        permissionMode: z.enum(['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan']).optional(),
      }).optional(),
      qoder: z.object({
        permissionMode: z.enum(['default', 'accept_edits', 'bypass_permissions', 'dont_ask', 'auto']).optional(),
      }).optional(),
    }).optional(),
  }),
  capabilities: z.object({
    fs: z.enum(['none', 'read', 'write']).default('read'),
    shell: z.enum(['none', 'readonly', 'full']).default('none'),
    network: z.boolean().default(false),
    mcp: z.array(z.string().min(1)).default([RESERVED_MCP_TEAM_NAME]),
  }),
  skills: z.object({
    roots: z.array(z.string().min(1)).default(['./skills']),
    inheritWorkspaceSkills: z.boolean().default(true),
  }).default({ roots: ['./skills'], inheritWorkspaceSkills: true }),
  workspace: z.object({
    mode: z.enum(['worktree', 'shared', 'readonly']).default('worktree'),
    branchPrefix: z.string().min(1).max(32).default('tb/'),
    cleanup: z.enum(['keep', 'remove-on-archive']).default('keep'),
  }).default({ mode: 'worktree', branchPrefix: 'tb/', cleanup: 'keep' }),
  budget: z.object({
    maxTurnsPerRun: z.number().int().min(1).max(200).default(12),
    maxTokensPerDay: z.number().int().min(1000).max(50_000_000).default(10_000_000),
  }).default({ maxTurnsPerRun: 12, maxTokensPerDay: 10_000_000 }),
})

const mcpServerEntrySchema = z.object({
  transport: z.enum(['stdio', 'http', 'streamable-http']).default('stdio'),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
}).superRefine((val, ctx) => {
  if (val.transport === 'stdio' && !val.command) {
    ctx.addIssue({ code: 'custom', message: 'stdio MCP server requires a non-empty command' })
  }
  if ((val.transport === 'http' || val.transport === 'streamable-http') && !val.url) {
    ctx.addIssue({ code: 'custom', message: 'HTTP MCP server requires a valid url' })
  }
})

export const mcpJsonSchema = z.object({
  mcpServers: z.record(z.string().min(1), mcpServerEntrySchema).default({}),
})

export interface RolePackValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
  readonly highRiskFlags: readonly string[]
}

/**
 * Cross-validate `role.yaml` against `mcp.json` and enforce capability invariants.
 */
export function validateRolePackConfig(
  rawRole: unknown,
  rawMcp: unknown,
): { readonly role?: RoleYamlConfig; readonly mcp?: McpJsonConfig; readonly result: RolePackValidationResult } {
  const errors: string[] = []
  const warnings: string[] = []
  const highRiskFlags: string[] = []

  const parsedRole = roleYamlSchema.safeParse(rawRole)
  if (!parsedRole.success) {
    for (const issue of parsedRole.error.issues) {
      errors.push(`role.yaml ${issue.path.join('.') || '<root>'}: ${issue.message}`)
    }
  }

  const parsedMcp = mcpJsonSchema.safeParse(rawMcp ?? { mcpServers: {} })
  if (!parsedMcp.success) {
    for (const issue of parsedMcp.error.issues) {
      errors.push(`mcp.json ${issue.path.join('.') || '<root>'}: ${issue.message}`)
    }
  }

  if (!parsedRole.success || !parsedMcp.success) {
    return {
      result: { valid: false, errors, warnings, highRiskFlags },
    }
  }

  const role = parsedRole.data
  const mcp = parsedMcp.data

  if (!role.runtime.allowed.includes(role.runtime.default)) {
    errors.push(`role.yaml runtime.default "${role.runtime.default}" must be listed in runtime.allowed`)
  }

  if (role.workspace.mode === 'readonly' && role.capabilities.fs === 'write') {
    errors.push('role.yaml invalid combination: workspace.mode "readonly" cannot declare capabilities.fs "write"')
  }

  if (Object.prototype.hasOwnProperty.call(mcp.mcpServers, RESERVED_MCP_TEAM_NAME)) {
    errors.push(`mcp.json must not define reserved server "${RESERVED_MCP_TEAM_NAME}" (team collaboration is provided natively by DSH or via team-bridge)`)
  }

  for (const name of role.capabilities.mcp) {
    if (name === RESERVED_MCP_TEAM_NAME) continue
    if (!Object.prototype.hasOwnProperty.call(mcp.mcpServers, name)) {
      errors.push(`role.yaml capabilities.mcp references "${name}", which is missing from mcp.json`)
    }
  }

  for (const serverName of Object.keys(mcp.mcpServers)) {
    if (!role.capabilities.mcp.includes(serverName)) {
      warnings.push(`mcp.json defines "${serverName}", which is not enabled in role.yaml capabilities.mcp`)
    }
  }

  if (role.capabilities.shell === 'full') {
    highRiskFlags.push('shell:full')
  }
  if (role.capabilities.network) {
    highRiskFlags.push('network:true')
  }
  if (role.runtime.options?.codex?.sandbox === 'danger-full-access') {
    highRiskFlags.push('codex:danger-full-access')
  }

  return {
    role: role as RoleYamlConfig,
    mcp: mcp as McpJsonConfig,
    result: {
      valid: errors.length === 0,
      errors,
      warnings,
      highRiskFlags,
    },
  }
}
