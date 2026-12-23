/**
 * Antigravity (`agy acp`) RuntimeAdapter with project-scoped role/skill loading,
 * zero-pollution external `--add-dir` materialization (plus optional worktree `info/exclude`
 * fallback), ACP `session/new` MCP injection, and UI permission request bridge.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import {
  classifyRuntimeError,
  memberDirName,
  resolveExternalRuntimeEnv,
  sanitizePathSegment,
  type LoadedRolePack,
  type MemberState,
  type PermissionDecision,
  type PermissionRequest,
  type RuntimeEvent,
  type RuntimeModelInfo,
  type RuntimeProbeResult,
  type RuntimeReasoningEffortOption,
  type RuntimeRef,
  type SessionOrigin,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import {
  AsyncEventQueue,
  type BridgeConnectionSpec,
  type DeliveryBatch,
  type DeliveryReceipt,
  type MaterializedRuntime,
  type MaterializeRequest,
  type RuntimeAdapter,
  type RuntimeProfile,
  type RuntimeSession,
  type RuntimeSnapshot,
  type StartRequest,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'

const execFileAsync = promisify(execFile)
const AGY_MODEL_LIST_TIMEOUT_MS = 25_000
const AGY_ACP_MODEL_LIST_TIMEOUT_MS = 25_000

const AGY_EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
type AgyEffortId = (typeof AGY_EFFORT_ORDER)[number]

const AGY_EFFORT_LABELS: Readonly<Record<AgyEffortId, string>> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

const AGY_LABEL_EFFORT_RE = /^(.*?)\s*\((minimal|low|medium|high|xhigh|extra\s*high|max)\)\s*$/i
const AGY_ID_EFFORT_RE = /^(.*?)[-_](minimal|low|medium|high|xhigh|max)$/i

function normalizeAgyEffortToken(raw: string): AgyEffortId | undefined {
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (cleaned === 'extrahigh' || cleaned === 'xhigh') return 'xhigh'
  if ((AGY_EFFORT_ORDER as readonly string[]).includes(cleaned)) {
    return cleaned as AgyEffortId
  }
  return undefined
}

interface RawAgyModelItem {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault?: boolean
}

function extractAntigravityEffortVariant(
  rawId: string,
  rawLabel: string,
): { readonly baseId: string; readonly baseLabel: string; readonly effort: AgyEffortId } | null {
  const labelMatch = AGY_LABEL_EFFORT_RE.exec(rawLabel.trim())
  const idMatch = AGY_ID_EFFORT_RE.exec(rawId.trim())
  const labelEffort = labelMatch?.[2] ? normalizeAgyEffortToken(labelMatch[2]) : undefined
  const idEffort = idMatch?.[2] ? normalizeAgyEffortToken(idMatch[2]) : undefined
  const effort = labelEffort ?? idEffort
  if (!effort) return null

  const baseId = (idEffort && idMatch?.[1] ? idMatch[1].trim() : rawId.trim()) || rawId.trim()
  let baseLabel = labelEffort && labelMatch?.[1] ? labelMatch[1].trim() : rawLabel.trim()
  if (!labelEffort && baseLabel === rawId.trim() && baseId !== rawId.trim()) {
    baseLabel = baseId
  }
  return {
    baseId,
    baseLabel: baseLabel || baseId,
    effort,
  }
}

function groupAntigravityRawModels(items: readonly RawAgyModelItem[]): RuntimeModelInfo[] {
  interface ModelGroup {
    readonly baseId: string
    label: string
    description?: string
    isDefault: boolean
    defaultVariantEffort?: AgyEffortId
    firstSeenEffort?: AgyEffortId
    readonly variantIds: Record<string, string>
  }

  const order: string[] = []
  const groups = new Map<string, ModelGroup>()
  const standalone = new Map<string, RuntimeModelInfo>()

  for (const item of items) {
    const parsed = extractAntigravityEffortVariant(item.id, item.label)
    if (!parsed) {
      if (!standalone.has(item.id) && !groups.has(item.id)) {
        order.push(item.id)
        standalone.set(item.id, {
          id: item.id,
          label: item.label || item.id,
          ...(item.description ? { description: item.description } : {}),
          ...(item.isDefault ? { isDefault: true } : {}),
        })
      }
      continue
    }

    let group = groups.get(parsed.baseId)
    if (!group) {
      group = {
        baseId: parsed.baseId,
        label: parsed.baseLabel,
        description: item.description,
        isDefault: Boolean(item.isDefault),
        defaultVariantEffort: item.isDefault ? parsed.effort : undefined,
        firstSeenEffort: parsed.effort,
        variantIds: {},
      }
      groups.set(parsed.baseId, group)
      if (!standalone.has(parsed.baseId)) {
        order.push(parsed.baseId)
      }
    } else {
      if (!group.description && item.description) {
        group.description = item.description
      }
      if (item.isDefault) {
        group.isDefault = true
        group.defaultVariantEffort = parsed.effort
      }
    }
    group.variantIds[parsed.effort] = item.id
  }

  const out: RuntimeModelInfo[] = []
  for (const key of order) {
    const group = groups.get(key)
    if (!group) {
      const single = standalone.get(key)
      if (single) out.push(single)
      continue
    }
    const efforts: RuntimeReasoningEffortOption[] = AGY_EFFORT_ORDER
      .filter(e => Boolean(group.variantIds[e]))
      .map(e => ({ id: e, label: AGY_EFFORT_LABELS[e] }))

    const resolvedDefaultEffort: AgyEffortId | undefined =
      group.defaultVariantEffort ??
      (group.firstSeenEffort === 'medium' || group.firstSeenEffort === 'high' ? group.firstSeenEffort : undefined) ??
      (group.variantIds.medium ? 'medium' : undefined) ??
      group.firstSeenEffort

    out.push({
      id: group.baseId,
      label: group.label,
      ...(group.description ? { description: group.description } : {}),
      ...(group.isDefault ? { isDefault: true } : {}),
      ...(efforts.length > 0 ? { supportedReasoningEfforts: efforts } : {}),
      ...(resolvedDefaultEffort ? { defaultReasoningEffort: resolvedDefaultEffort } : {}),
      reasoningVariantIds: { ...group.variantIds },
    })
  }
  return out
}

/**
 * Resolve a member's logical model + reasoning effort into a concrete native Antigravity ACP
 * variant model ID (e.g. `("gemini-4-neon", "xhigh") -> "gemini-4-neon-xhigh"`).
 * Remains 100% backward-compatible with legacy raw variant IDs (e.g. `"gemini-4-neon-high"`).
 */
export function resolveAntigravityModelId(options: {
  readonly modelOverride?: string
  readonly roleDefaultModel?: string
  readonly reasoningEffort?: string
  readonly discoveredModels?: readonly RuntimeModelInfo[]
  readonly currentModelId?: string
}): string | undefined {
  const rawModel = (options.modelOverride || options.roleDefaultModel || '').trim()
  const rawEffort = options.reasoningEffort?.trim()
  const normalizedEffort = rawEffort ? normalizeAgyEffortToken(rawEffort) ?? rawEffort.toLowerCase() : undefined
  const discovered = options.discoveredModels ?? []

  const findInCatalog = (needle: string): RuntimeModelInfo | undefined => {
    const lower = needle.toLowerCase()
    return discovered.find(m => {
      if (m.id.toLowerCase() === lower || m.label.toLowerCase() === lower) return true
      if (m.reasoningVariantIds) {
        return Object.values(m.reasoningVariantIds).some(v => v.toLowerCase() === lower)
      }
      return false
    })
  }

  // Case 1: No explicit model selected, only reasoning effort chosen -> apply effort to default model.
  if (!rawModel) {
    if (!normalizedEffort) return undefined
    const defaultModel =
      discovered.find(m => m.isDefault) ??
      (options.currentModelId ? findInCatalog(options.currentModelId) : undefined)
    if (defaultModel?.reasoningVariantIds) {
      return (
        defaultModel.reasoningVariantIds[normalizedEffort] ??
        (defaultModel.defaultReasoningEffort
          ? defaultModel.reasoningVariantIds[defaultModel.defaultReasoningEffort]
          : undefined) ??
        Object.values(defaultModel.reasoningVariantIds)[0]
      )
    }
    if (options.currentModelId) {
      const parsedCurrent = extractAntigravityEffortVariant(options.currentModelId, options.currentModelId)
      if (parsedCurrent) {
        return `${parsedCurrent.baseId}-${normalizedEffort}`
      }
    }
    return undefined
  }

  // Case 2: Model found in discovered catalog.
  const matched = findInCatalog(rawModel)
  if (matched) {
    if (!matched.reasoningVariantIds || Object.keys(matched.reasoningVariantIds).length === 0) {
      // Non-variant model (e.g. Orchestrator (Neon)): never fabricate an invalid effort suffix.
      return matched.id
    }
    if (normalizedEffort && matched.reasoningVariantIds[normalizedEffort]) {
      return matched.reasoningVariantIds[normalizedEffort]
    }
    // If rawModel itself was already an exact native variant ID and caller didn't pick a new effort, preserve it.
    const exactLegacyVariant = Object.values(matched.reasoningVariantIds).find(
      v => v.toLowerCase() === rawModel.toLowerCase(),
    )
    if (exactLegacyVariant && !normalizedEffort) {
      return exactLegacyVariant
    }
    if (matched.defaultReasoningEffort && matched.reasoningVariantIds[matched.defaultReasoningEffort]) {
      return matched.reasoningVariantIds[matched.defaultReasoningEffort]
    }
    return Object.values(matched.reasoningVariantIds)[0] ?? matched.id
  }

  // Case 3: Offline / before model discovery fallback.
  const parsedRaw = extractAntigravityEffortVariant(rawModel, rawModel)
  if (parsedRaw) {
    if (normalizedEffort) {
      return `${parsedRaw.baseId}-${normalizedEffort}`
    }
    return rawModel
  }
  if (normalizedEffort) {
    return `${rawModel}-${normalizedEffort}`
  }
  return rawModel
}

/**
 * Parse Antigravity ACP `session/new` result (`{ models: { availableModels, currentModelId } }`)
 * into normalized `RuntimeModelInfo` entries, flattening reasoning-effort variants into base models.
 */
export function parseAntigravityAcpModelsResult(rawResult: unknown): RuntimeModelInfo[] {
  if (!rawResult || typeof rawResult !== 'object') return []
  const modelsObj = (rawResult as { models?: unknown }).models
  if (!modelsObj || typeof modelsObj !== 'object') return []
  const available = (modelsObj as { availableModels?: unknown }).availableModels
  if (!Array.isArray(available)) return []
  const currentModelId =
    typeof (modelsObj as { currentModelId?: unknown }).currentModelId === 'string'
      ? (modelsObj as { currentModelId: string }).currentModelId.trim()
      : ''
  const seen = new Set<string>()
  const rawItems: RawAgyModelItem[] = []
  for (const item of available) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = String(rec.modelId ?? rec.id ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label = String(rec.name ?? rec.displayName ?? id).trim() || id
    const description =
      typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined
    rawItems.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(currentModelId && id === currentModelId ? { isDefault: true } : {}),
    })
  }
  return groupAntigravityRawModels(rawItems)
}

/**
 * Parse `agy models` stdout (`<model-id>\t<Display Name>`) into normalized `RuntimeModelInfo` entries,
 * flattening reasoning-effort variants into base models.
 */
export function parseAntigravityModelsOutput(stdout: string): RuntimeModelInfo[] {
  const rawItems: RawAgyModelItem[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^fetching\b/i.test(line) || /^available models/i.test(line)) continue
    let id = ''
    let label = ''
    const tabIdx = line.indexOf('\t')
    if (tabIdx !== -1) {
      id = line.slice(0, tabIdx).trim()
      label = line.slice(tabIdx + 1).trim()
    } else {
      const m = /^([a-z0-9][a-z0-9._:/-]*)\s{2,}(.+)$/i.exec(line)
      if (!m?.[1]) continue
      id = m[1].trim()
      label = (m[2] ?? '').trim()
    }
    if (!id || seen.has(id)) continue
    seen.add(id)
    rawItems.push({
      id,
      label: label || id,
    })
  }
  return groupAntigravityRawModels(rawItems)
}

export interface AntigravityAdapterOptions {
  readonly executable?: string
  /**
   * When false (default, zero-pollution), writes `.agents/agents/tb-<member>/agent.md`
   * and skills into the external member runtime directory and passes `--add-dir`.
   * When true, writes into `<worktree>/.agents/.../tb-<member>/` and reports them in
   * `managedWorktreePaths` for automatic `.git/info/exclude` protection.
   */
  readonly writeIntoWorktree?: boolean
  readonly approvalTimeoutMs?: number
  readonly graceShutdownMs?: number
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
}

interface PendingPermission {
  readonly rpcId: string | number
  readonly timer: ReturnType<typeof setTimeout>
  readonly resolveDecision: (decision: PermissionDecision) => void
}

interface AgyLiveSession extends RuntimeSession {
  readonly proc: ChildProcess
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly pending: Map<number, PendingRpc>
  readonly permissions: Map<string, PendingPermission>
  readonly role: LoadedRolePack
  readonly stableInstructions: string
  readonly agentFlagUsed: boolean
  firstPromptSent: boolean
  nextRpcId: number
  state: MemberState
  binding?: RuntimeRef
  sessionOrigin: SessionOrigin
  activeRunId?: string
  accumulatedText: string
  timedOutDuringTurn: boolean
  readonly startedAt: string
  lastActivityAt: string
  buffer: string
  disposed: boolean
}

function safeAgySkillSlug(skillDir: string, skillName: string): string {
  const dirBase = basename(skillDir)
  try {
    return sanitizePathSegment(dirBase)
  } catch {
    try {
      return sanitizePathSegment(skillName)
    } catch {
      return `skill-${createHash('sha256').update(skillDir).digest('hex').slice(0, 10)}`
    }
  }
}

function buildAgySkillInstructions(
  stableInstructions: string,
  roleSkills: readonly { readonly skill: { readonly name: string; readonly description?: string }; readonly materializedSkillFile: string }[],
): string {
  if (roleSkills.length === 0) return stableInstructions
  const lines = [
    stableInstructions.trim(),
    '',
    '# Role-Specific Skills',
    'The following role-specific skills are installed for this member. Read their `SKILL.md` instructions when relevant:',
    ...roleSkills.map(
      ({ skill, materializedSkillFile }) =>
        `- \`${skill.name}\`${skill.description ? `: ${skill.description}` : ''} (${materializedSkillFile})`,
    ),
  ]
  return lines.join('\n')
}

export function renderAntigravityAgentMd(
  role: LoadedRolePack,
  agentName: string,
  stableInstructions: string,
  modelOverride?: string,
): string {
  const tools: string[] = []
  if (role.config.capabilities.fs === 'read' || role.config.capabilities.fs === 'write') {
    tools.push('read_file', 'list_dir', 'grep_search')
  }
  if (role.config.capabilities.fs === 'write') {
    tools.push('edit_file', 'write_file')
  }
  if (role.config.capabilities.shell !== 'none') {
    tools.push('run_command')
  }
  const model = modelOverride?.trim() || role.config.runtime.model?.antigravity || 'inherit'
  const cmdPolicy = role.config.runtime.options?.antigravity?.commandExecutionPolicy ?? 'sandbox'

  return [
    '---',
    `name: ${agentName}`,
    `description: ${JSON.stringify(role.config.description)}`,
    `tools: [${tools.join(', ')}]`,
    'mainAgent: true',
    'subagent: false',
    `model: ${model}`,
    `commandExecutionPolicy: ${cmdPolicy}`,
    '---',
    '',
    stableInstructions.trim(),
    '',
  ].join('\n')
}

function buildAcpMcpServers(role: LoadedRolePack, bridge?: BridgeConnectionSpec): Array<Record<string, unknown>> {
  const servers: Array<Record<string, unknown>> = []

  if (bridge) {
    const bridgeEnv: Array<{ name: string; value: string }> = [
      { name: 'TB_BRIDGE_TOKEN', value: bridge.token },
    ]
    if (process.versions.electron) {
      bridgeEnv.push({ name: 'ELECTRON_RUN_AS_NODE', value: '1' })
    }
    servers.push({
      name: 'team',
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
      env: bridgeEnv,
    })
  }

  for (const [name, cfg] of Object.entries(role.mcp.mcpServers)) {
    if (cfg.transport === 'stdio' && cfg.command) {
      servers.push({
        name,
        command: cfg.command,
        args: cfg.args ?? [],
        env: Object.entries(cfg.env ?? {}).map(([k, v]) => ({ name: k, value: v })),
      })
    } else if (cfg.url) {
      servers.push({
        name,
        type: 'http',
        url: cfg.url,
        headers: Object.entries(cfg.headers ?? {}).map(([k, v]) => ({ name: k, value: v })),
      })
    }
  }

  return servers
}

const DESTRUCTIVE_SHELL_PATTERNS: readonly RegExp[] = [
  /\brm\s+-[^\n]*[rf]/i,
  /\brmdir\s+\/s\b/i,
  /\bdel\s+\/[a-z]*[sq]/i,
  /\bremove-item\b[^\n]*-(?:recurse|force)/i,
  /\bformat\s+[a-z]:/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bgit\s+push\b[^\n]*(?:--force|-f\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[^\n]*f/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\breg\s+delete\b/i,
  /\b(?:curl|wget|irm|iwr)\b[^\n]*\|\s*(?:sh|bash|pwsh|powershell|iex)\b/i,
  /\bdrop\s+(?:table|database)\b/i,
]

const READONLY_SHELL_PREFIXES: readonly RegExp[] = [
  /^(?:ls|dir|pwd|whoami|echo|cat|type|head|tail|wc|rg|grep|findstr|which|where)\b/i,
  /^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i,
  /^(?:get-childitem|get-content|select-string|get-location|test-path|measure-object)\b/i,
]

const READONLY_PIPE_STAGE_PREFIXES: readonly RegExp[] = [
  /^(?:select-object|format-table|format-list|where-object|sort-object|measure-object|out-string|select-string|group-object)\b/i,
  /^(?:head|tail|grep|rg|findstr|wc|sort|uniq|cut|awk)\b/i,
]

const TEAM_MCP_TOOL_PATTERN = /(?:^|[\s:/._-])(?:mcp_team_|team__|team_)?tb_[a-z0-9_]+\b/i

export function isDestructiveShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized) return false
  return DESTRUCTIVE_SHELL_PATTERNS.some(pattern => pattern.test(normalized))
}

function isReadOnlyShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized || isDestructiveShellCommand(normalized)) return false
  if (/[><]|>>|\|\s*(?:tee|set-content|out-file|add-content|remove-item|move-item|copy-item|rename-item|new-item|iex|invoke-expression)/i.test(normalized)) {
    return false
  }
  const statements = normalized
    .split(';')
    .map(s => s.trim())
    .filter(Boolean)
  if (statements.length === 0) return false

  for (const stmt of statements) {
    const stages = stmt.split('|').map(s => s.trim()).filter(Boolean)
    if (stages.length === 0) return false
    if (!READONLY_SHELL_PREFIXES.some(pattern => pattern.test(stages[0]!))) {
      return false
    }
    for (let i = 1; i < stages.length; i++) {
      const stage = stages[i]!
      if (
        !READONLY_PIPE_STAGE_PREFIXES.some(pattern => pattern.test(stage)) &&
        !READONLY_SHELL_PREFIXES.some(pattern => pattern.test(stage))
      ) {
        return false
      }
    }
  }
  return true
}

function isTeamBuddyMcpToolRequest(req: PermissionRequest): boolean {
  const detail = req.detail as { name?: unknown; toolName?: unknown; title?: unknown } | undefined
  const candidates = [
    typeof detail?.name === 'string' ? detail.name : '',
    typeof detail?.toolName === 'string' ? detail.toolName : '',
    typeof detail?.title === 'string' ? detail.title : '',
    req.action,
    req.summary,
  ]
  return candidates.some(text => text.length > 0 && TEAM_MCP_TOOL_PATTERN.test(text))
}

export function isPermissionAutoAllowedByRole(req: PermissionRequest, role: LoadedRolePack): boolean {
  if (isTeamBuddyMcpToolRequest(req) && role.config.capabilities.mcp.includes('team')) {
    return true
  }

  if (req.readOnly) {
    if (req.kind === 'network') return role.config.capabilities.network
    return role.config.capabilities.fs !== 'none'
  }

  if (req.kind === 'fs_write') {
    return role.config.capabilities.fs === 'write'
  }

  if (req.kind === 'network') {
    return role.config.capabilities.network
  }

  if (req.kind === 'shell_exec') {
    if (isDestructiveShellCommand(req.action)) return false
    if (role.config.capabilities.shell === 'full') return true
    if (role.config.capabilities.shell === 'readonly') return isReadOnlyShellCommand(req.action)
    return false
  }

  return false
}

export function pickAcpPermissionOptionId(
  params: Record<string, unknown>,
  preferred: 'allow_once' | 'allow_always' | 'reject_once',
): string {
  const rawOptions = Array.isArray(params.options) ? params.options : []
  const options = rawOptions
    .filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object')
    .map(o => ({
      id: typeof o.optionId === 'string' ? o.optionId : typeof o.id === 'string' ? o.id : '',
      kind: typeof o.kind === 'string' ? o.kind : '',
    }))
    .filter(o => o.id.length > 0)

  if (options.length === 0) return preferred

  const exactByKind = options.find(o => o.kind === preferred)
  if (exactByKind) return exactByKind.id
  const exactById = options.find(o => o.id === preferred)
  if (exactById) return exactById.id

  if (preferred === 'allow_once' || preferred === 'allow_always') {
    const altKind = preferred === 'allow_once' ? 'allow_always' : 'allow_once'
    const fallbackAllow = options.find(o => o.kind === altKind || o.id === altKind || /^allow/i.test(o.kind || o.id))
    if (fallbackAllow) return fallbackAllow.id
  } else {
    const fallbackReject = options.find(
      o => o.kind === 'reject_always' || o.id === 'reject_always' || /^(?:reject|deny)/i.test(o.kind || o.id),
    )
    if (fallbackReject) return fallbackReject.id
  }

  return preferred
}

function extractAcpUsage(payload: unknown): { readonly inputTokens: number; readonly outputTokens: number } | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const rec = payload as Record<string, unknown>
  const usageObj = (
    rec.usage && typeof rec.usage === 'object'
      ? rec.usage
      : rec.tokenUsage && typeof rec.tokenUsage === 'object'
        ? rec.tokenUsage
        : rec
  ) as Record<string, unknown>
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  const inputTokens =
    num(usageObj.inputTokens) || num(usageObj.input_tokens) || num(usageObj.promptTokens) || num(usageObj.prompt_tokens)
  const outputTokens =
    num(usageObj.outputTokens) ||
    num(usageObj.output_tokens) ||
    num(usageObj.completionTokens) ||
    num(usageObj.completion_tokens)
  if (inputTokens <= 0 && outputTokens <= 0) return undefined
  return { inputTokens, outputTokens }
}

export class AntigravityRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'antigravity' as const
  private readonly sessions = new Map<string, AgyLiveSession>()
  private cachedModels: RuntimeModelInfo[] = []
  private readonly executable: string
  private readonly writeIntoWorktree: boolean
  private readonly approvalTimeoutMs: number
  private readonly graceShutdownMs: number

  constructor(options: AntigravityAdapterOptions = {}) {
    this.executable = options.executable ?? 'agy'
    this.writeIntoWorktree = options.writeIntoWorktree ?? false
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 10 * 60 * 1000
    this.graceShutdownMs = options.graceShutdownMs ?? 3_000
  }

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const exe = profile?.executable ?? this.executable
    const checkedAt = new Date().toISOString()
    try {
      const { stdout: verOut } = await execFileAsync(exe, ['--version'], {
        shell: process.platform === 'win32',
        windowsHide: true,
        timeout: 8_000,
      })
      const { stdout: acpOut } = await execFileAsync(exe, ['acp', '--help'], {
        shell: process.platform === 'win32',
        windowsHide: true,
        timeout: 8_000,
      })
      const caps = ['acp-v1', 'mcp-session-new', 'permission-bridge']
      if (acpOut.includes('--agent')) caps.push('cli-agent-flag')
      if (acpOut.includes('--add-dir')) caps.push('cli-add-dir')
      if (acpOut.includes('--sandbox')) caps.push('cli-sandbox')
      return {
        runtime: 'antigravity',
        available: true,
        version: verOut.trim(),
        authenticated: true,
        executable: exe,
        mode: 'agy-acp',
        capabilities: caps,
        checkedAt,
      }
    } catch (error) {
      return {
        runtime: 'antigravity',
        available: false,
        executable: exe,
        mode: 'agy-acp',
        capabilities: [],
        guidance: `Antigravity CLI ("${exe}") unavailable: ${error instanceof Error ? error.message : String(error)}. Install agy CLI and run "agy acp --login".`,
        checkedAt,
      }
    }
  }

  private async listModelsViaAcp(exe: string, env: NodeJS.ProcessEnv): Promise<RuntimeModelInfo[]> {
    const proc = spawn(exe, ['acp', '--stdio'], {
      cwd: process.cwd(),
      shell: process.platform === 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    })
    try {
      const result = await new Promise<unknown>((resolveRpc, rejectRpc) => {
        let settled = false
        let buffer = ''
        let stderr = ''
        const finish = (err?: Error, val?: unknown) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (err) rejectRpc(err)
          else resolveRpc(val)
        }
        const timer = setTimeout(() => {
          finish(new Error(`Antigravity ACP model discovery timed out after ${AGY_ACP_MODEL_LIST_TIMEOUT_MS}ms`))
        }, AGY_ACP_MODEL_LIST_TIMEOUT_MS)

        proc.on('error', err => finish(err))
        proc.on('exit', code => {
          if (!settled) {
            finish(
              new Error(
                `Antigravity ACP exited before session/new completed (code=${code ?? 'null'})${stderr ? `: ${stderr.trim()}` : ''}`,
              ),
            )
          }
        })
        proc.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8')
        })
        proc.stdout?.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8')
          let nl = buffer.indexOf('\n')
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim()
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf('\n')
            if (!line) continue
            try {
              const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } }
              if (msg.id === 1) {
                if (msg.error) {
                  finish(new Error(msg.error.message ?? 'Antigravity ACP initialize failed'))
                  return
                }
                proc.stdin?.write(
                  `${JSON.stringify({
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'session/new',
                    params: { cwd: process.cwd(), mcpServers: [] },
                  })}\n`,
                )
              } else if (msg.id === 2) {
                if (msg.error) {
                  finish(new Error(msg.error.message ?? 'Antigravity ACP session/new failed'))
                } else {
                  finish(undefined, msg.result)
                }
                return
              }
            } catch {
              // ignore non-JSON log lines
            }
          }
        })

        proc.stdin?.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: 1,
              clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
              clientInfo: { name: 'dsh-team-buddy', version: '0.1.0' },
            },
          })}\n`,
        )
      })
      return parseAntigravityAcpModelsResult(result)
    } finally {
      try {
        proc.stdin?.end()
      } catch {
        // ignore
      }
      try {
        if (process.platform === 'win32' && proc.pid) {
          spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true })
        } else {
          proc.kill('SIGTERM')
        }
      } catch {
        // ignore
      }
    }
  }

  async listModels(profile?: RuntimeProfile): Promise<RuntimeModelInfo[]> {
    const exe = profile?.executable ?? this.executable
    const env = await resolveExternalRuntimeEnv(process.env)

    // 1. Prefer ACP `session/new` (returns availableModels + currentModelId in ~2-3s, WinINET-aware).
    let acpError: unknown
    try {
      const fromAcp = await this.listModelsViaAcp(exe, env)
      if (fromAcp.length > 0) {
        this.cachedModels = fromAcp
        return fromAcp
      }
    } catch (err) {
      acpError = err
    }

    // 2. Fallback to `agy models` CLI with system proxy environment attached.
    try {
      const { stdout } = await execFileAsync(exe, ['models'], {
        shell: process.platform === 'win32',
        windowsHide: true,
        timeout: AGY_MODEL_LIST_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env,
      })
      const parsed = parseAntigravityModelsOutput(stdout)
      if (parsed.length > 0) this.cachedModels = parsed
      return parsed
    } catch (error) {
      const stdout = typeof (error as { stdout?: unknown })?.stdout === 'string' ? (error as { stdout: string }).stdout : ''
      const parsed = stdout ? parseAntigravityModelsOutput(stdout) : []
      if (parsed.length > 0) {
        this.cachedModels = parsed
        return parsed
      }
      throw acpError ?? error
    }
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const safeMember = memberDirName(req.member.id)
    const agentName = `tb-${safeMember}`
    const agyRuntimeDir = join(req.runtimeDir, 'antigravity')
    const baseRoot = this.writeIntoWorktree ? req.worktreePath : agyRuntimeDir

    const managedWorktreePaths: string[] = []
    if (this.writeIntoWorktree) {
      managedWorktreePaths.push(`.agents/agents/${agentName}/`)
    }

    // Materialize role-specific and member-private skills without overwriting repo tracked `.agents/skills`.
    const skillsTargetRoot = join(baseRoot, '.agents', 'skills')
    await mkdir(skillsTargetRoot, { recursive: true })
    const materializedSkillRefs: Array<{
      readonly skill: { readonly name: string; readonly description?: string }
      readonly materializedSkillFile: string
    }> = []
    for (const skill of req.role.skills) {
      if (this.writeIntoWorktree && skill.source === 'workspace') {
        // Workspace skills already exist cleanly in the repository; never copy or overwrite them.
        materializedSkillRefs.push({ skill, materializedSkillFile: skill.skillFile })
        continue
      }
      const slug = safeAgySkillSlug(skill.skillDir, skill.name)
      const targetName = this.writeIntoWorktree ? `tb-${safeMember}-${slug}` : slug
      const destDir = join(skillsTargetRoot, targetName)
      await cp(skill.skillDir, destDir, { recursive: true, force: true })
      materializedSkillRefs.push({ skill, materializedSkillFile: join(destDir, 'SKILL.md') })
      if (this.writeIntoWorktree) {
        managedWorktreePaths.push(`.agents/skills/${targetName}/`)
      }
    }

    const effectiveInstructions = buildAgySkillInstructions(req.stableInstructions, materializedSkillRefs)
    const agentDir = join(baseRoot, '.agents', 'agents', agentName)
    await mkdir(agentDir, { recursive: true })
    const resolvedModelId = resolveAntigravityModelId({
      modelOverride: req.member.modelOverride,
      roleDefaultModel: req.role.config.runtime.model?.antigravity,
      reasoningEffort: req.member.reasoningEffort,
      discoveredModels: this.cachedModels,
    })
    const agentMd = renderAntigravityAgentMd(req.role, agentName, effectiveInstructions, resolvedModelId)
    await writeFile(join(agentDir, 'agent.md'), agentMd, 'utf8')

    // Also emit skills.json in external runtime dir so Antigravity can resolve declared skill roots.
    await mkdir(agyRuntimeDir, { recursive: true })
    await writeFile(
      join(agyRuntimeDir, 'skills.json'),
      JSON.stringify({
        skills: req.role.skills.map(s => ({ name: s.name, path: s.skillDir })),
      }, null, 2),
      'utf8',
    )

    return {
      runtime: 'antigravity',
      packHash: req.role.packHash,
      runtimeDir: agyRuntimeDir,
      configPreview: agentMd,
      managedWorktreePaths,
      metadata: {
        agentName,
        worktreePath: req.worktreePath,
        agyRuntimeDir,
        stableInstructions: effectiveInstructions,
        writeIntoWorktree: this.writeIntoWorktree,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const meta = req.materialized.metadata
    const worktreePath = String(meta.worktreePath ?? req.team.workspacePath)
    const agyRuntimeDir = String(meta.agyRuntimeDir ?? req.materialized.runtimeDir)
    const agentName = String(meta.agentName ?? `tb-${memberDirName(req.member.id)}`)
    const stableInstructions = String(meta.stableInstructions ?? req.role.charterContent)

    const args = ['acp', '--stdio', '--agent', agentName]
    if (!this.writeIntoWorktree) {
      args.push('--add-dir', agyRuntimeDir)
    }
    if (req.role.config.runtime.options?.antigravity?.commandExecutionPolicy === 'sandbox') {
      args.push('--sandbox')
    }

    const env = await resolveExternalRuntimeEnv(process.env)
    const proc = spawn(this.executable, args, {
      cwd: worktreePath,
      shell: process.platform === 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    })

    const now = new Date().toISOString()
    const session: AgyLiveSession = {
      id: `agy-${randomUUID()}`,
      runtime: 'antigravity',
      memberId: req.member.id,
      proc,
      queue: new AsyncEventQueue<RuntimeEvent>(),
      pending: new Map(),
      permissions: new Map(),
      role: req.role,
      stableInstructions,
      agentFlagUsed: true,
      firstPromptSent: false,
      nextRpcId: 1,
      state: 'idle',
      ...(req.resumeBinding ? { binding: req.resumeBinding } : {}),
      sessionOrigin: 'fresh',
      accumulatedText: '',
      timedOutDuringTurn: false,
      startedAt: now,
      lastActivityAt: now,
      buffer: '',
      disposed: false,
      respondPermission: async (requestId: string, decision: PermissionDecision) => {
        await this.resolvePermission(session, requestId, decision)
      },
    }

    this.attachProcessListeners(session)
    this.sessions.set(session.id, session)

    await this.rpcCall(session, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'dsh-team-buddy', version: '0.1.0' },
    })

    const mcpServers = buildAcpMcpServers(req.role, req.bridge)

    let sessionInitResult: unknown
    if (req.resumeBinding?.sessionId) {
      try {
        sessionInitResult = await this.rpcCall(session, 'session/resume', {
          sessionId: req.resumeBinding.sessionId,
          cwd: worktreePath,
          mcpServers,
        })
        session.binding = { runtime: 'antigravity', sessionId: req.resumeBinding.sessionId }
        session.sessionOrigin = 'resumed'
        // Resumed sessions already carry stableInstructions from their initial turn.
        session.firstPromptSent = true
      } catch {
        // Fallback to a fresh ACP session if runtime does not support resuming that sessionId.
        const created = (await this.rpcCall(session, 'session/new', { cwd: worktreePath, mcpServers })) as { sessionId: string }
        sessionInitResult = created
        session.binding = { runtime: 'antigravity', sessionId: created.sessionId }
        session.sessionOrigin = 'fallback_fresh'
      }
    } else {
      const created = (await this.rpcCall(session, 'session/new', { cwd: worktreePath, mcpServers })) as { sessionId: string }
      sessionInitResult = created
      session.binding = { runtime: 'antigravity', sessionId: created.sessionId }
      session.sessionOrigin = 'fresh'
    }

    const liveModels = parseAntigravityAcpModelsResult(sessionInitResult)
    if (liveModels.length > 0) {
      this.cachedModels = liveModels
    }
    const currentModelId =
      sessionInitResult &&
      typeof sessionInitResult === 'object' &&
      typeof (sessionInitResult as { models?: { currentModelId?: unknown } }).models?.currentModelId === 'string'
        ? (sessionInitResult as { models: { currentModelId: string } }).models.currentModelId.trim()
        : undefined
    const targetModelId = resolveAntigravityModelId({
      modelOverride: req.member.modelOverride,
      roleDefaultModel: req.role.config.runtime.model?.antigravity,
      reasoningEffort: req.member.reasoningEffort,
      discoveredModels: liveModels.length > 0 ? liveModels : this.cachedModels,
      currentModelId,
    })
    if (targetModelId && session.binding?.sessionId && targetModelId !== currentModelId) {
      try {
        await this.rpcCall(session, 'session/set_model', {
          sessionId: session.binding.sessionId,
          modelId: targetModelId,
        })
      } catch {
        // Non-fatal if an ACP server does not implement `session/set_model` or rejects an unrecognized custom model.
      }
    }

    session.queue.push({ type: 'binding', runtimeRef: session.binding })
    session.queue.push({ type: 'status', state: 'idle' })
    return session
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    const live = this.requireLive(session.id)
    const acpSessionId = live.binding?.sessionId
    if (!acpSessionId) {
      throw new Error('Antigravity ACP session has no bound sessionId')
    }

    // Antigravity ACP does not support mid-turn steering over an active `session/prompt`.
    // Decline steer gracefully so Host keeps the message queued at P0 head for immediate next execution.
    if (mode === 'steer' && live.state === 'running') {
      return { deliveryId: batch.deliveryId, accepted: false, mode: 'steer' }
    }

    live.lastActivityAt = new Date().toISOString()
    live.activeRunId = batch.runId
    live.accumulatedText = ''
    live.timedOutDuringTurn = false
    live.state = 'running'
    live.queue.push({ type: 'status', state: 'running' })

    const text = !live.firstPromptSent
      ? `${live.stableInstructions}\n\n---\n\n${batch.prompt}`
      : batch.prompt
    live.firstPromptSent = true

    void this.rpcCall(live, 'session/prompt', {
      sessionId: acpSessionId,
      prompt: [{ type: 'text', text }],
    })
      .then(result => {
        this.expireRemainingPermissions(live, 'Turn finished before approval was decided')
        const usage = extractAcpUsage(result)
        if (usage) {
          live.queue.push({ type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens })
        }
        const stopReason =
          result && typeof result === 'object' && typeof (result as { stopReason?: unknown }).stopReason === 'string'
            ? String((result as { stopReason?: string }).stopReason)
            : ''
        live.activeRunId = undefined
        if (live.timedOutDuringTurn && !live.accumulatedText.trim()) {
          live.state = 'error'
          live.queue.push({
            type: 'error',
            error: {
              code: 'runtime/approval_timeout',
              category: 'timeout',
              message: 'Permission approval timed out and Antigravity ACP terminated the turn.',
              retryable: true,
            },
          })
          return
        }
        if (stopReason === 'cancelled' && !live.accumulatedText.trim()) {
          live.state = 'idle'
          live.queue.push({
            type: 'error',
            error: {
              code: 'runtime/cancelled',
              category: 'cancelled',
              message: 'Antigravity ACP turn was cancelled.',
              retryable: false,
            },
          })
          return
        }
        live.state = 'idle'
        live.queue.push({ type: 'message.final', text: live.accumulatedText })
        live.queue.push({ type: 'status', state: 'idle' })
      })
      .catch(error => {
        if (live.disposed) return
        this.expireRemainingPermissions(live, 'Turn failed before approval was decided')
        live.activeRunId = undefined
        live.state = 'error'
        live.queue.push({ type: 'error', error: classifyRuntimeError(error, 'protocol') })
      })

    return { deliveryId: batch.deliveryId, accepted: true, mode }
  }

  async cancel(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live || !live.binding?.sessionId) return
    this.rpcNotify(live, 'session/cancel', { sessionId: live.binding.sessionId })
  }

  async dispose(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    live.disposed = true
    this.sessions.delete(session.id)
    for (const perm of live.permissions.values()) {
      clearTimeout(perm.timer)
    }
    live.permissions.clear()
    for (const p of live.pending.values()) {
      p.reject(new Error('Antigravity ACP session disposed'))
    }
    live.pending.clear()
    try {
      live.proc.stdin?.end()
      live.proc.kill('SIGTERM')
    } catch {
      // ignore
    }
    await new Promise(resolveWait => setTimeout(resolveWait, Math.min(200, this.graceShutdownMs)))
    live.queue.close()
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'antigravity',
      sessionId: live.id,
      state: live.state,
      ...(live.binding ? { binding: live.binding } : {}),
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): AgyLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown Antigravity session: ${sessionId}`)
    return live
  }

  private attachProcessListeners(session: AgyLiveSession): void {
    session.proc.stdout?.setEncoding('utf8')
    session.proc.stdout?.on('data', (chunk: string) => {
      session.buffer += chunk
      while (true) {
        const nl = session.buffer.indexOf('\n')
        if (nl === -1) break
        const line = session.buffer.slice(0, nl).trim()
        session.buffer = session.buffer.slice(nl + 1)
        if (!line) continue
        this.handleIncomingLine(session, line)
      }
    })

    session.proc.on('exit', (code, signal) => {
      if (session.disposed) return
      const err = classifyRuntimeError(
        new Error(`agy acp exited unexpectedly (code=${String(code)}, signal=${String(signal)})`),
        'transport',
      )
      for (const p of session.pending.values()) p.reject(new Error(err.message))
      session.pending.clear()
      session.state = 'error'
      session.queue.push({ type: 'error', error: err })
      session.queue.close()
    })
  }

  private handleIncomingLine(session: AgyLiveSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    // Response to our client->server RPC call
    if (typeof msg.id === 'number' && !msg.method) {
      const pending = session.pending.get(msg.id)
      if (!pending) return
      session.pending.delete(msg.id)
      if (msg.error) {
        const errObj = msg.error as { message?: string }
        pending.reject(new Error(errObj.message ?? 'ACP JSON-RPC error'))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    const method = typeof msg.method === 'string' ? msg.method : ''
    const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
    session.lastActivityAt = new Date().toISOString()

    // Server -> Client permission request
    if (method === 'session/request_permission' && (typeof msg.id === 'string' || typeof msg.id === 'number')) {
      this.handlePermissionRequest(session, msg.id, params)
      return
    }

    // Server -> Client streaming update
    if (method === 'session/update') {
      const update = (params.update ?? params) as Record<string, unknown>
      const kind = String(update.sessionUpdate ?? update.type ?? '')
      if (kind === 'agent_message_chunk') {
        const content = update.content as { text?: string } | undefined
        const text = typeof content?.text === 'string' ? content.text : typeof update.text === 'string' ? update.text : ''
        if (text) {
          session.accumulatedText += text
          session.queue.push({ type: 'message.delta', text })
        }
      } else if (kind === 'tool_call') {
        session.queue.push({
          type: 'tool.call',
          id: String(update.toolCallId ?? randomUUID()),
          name: String(update.title ?? update.name ?? 'tool'),
          inputDigest: String(update.kind ?? 'tool'),
        })
      } else if (kind === 'tool_call_update') {
        const status = String(update.status ?? '')
        if (status === 'completed' || status === 'failed') {
          session.queue.push({
            type: 'tool.result',
            id: String(update.toolCallId ?? randomUUID()),
            ok: status === 'completed',
            summary: String(update.title ?? status),
          })
        }
      } else {
        const usage = extractAcpUsage(update)
        if (usage) {
          session.queue.push({ type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens })
        }
      }
    }
  }

  private handlePermissionRequest(session: AgyLiveSession, rpcId: string | number, params: Record<string, unknown>): void {
    const toolCall = (params.toolCall ?? {}) as Record<string, unknown>
    const rawKind = String(toolCall.kind ?? 'other').toLowerCase()
    const rawTitle = String(toolCall.title ?? '')
    const readOnly = rawKind === 'read' || rawKind === 'search' || rawKind === 'list'
    const kind: PermissionRequest['kind'] =
      rawKind === 'edit' ||
      rawKind === 'write' ||
      rawKind === 'create' ||
      rawKind === 'modify' ||
      rawKind === 'patch' ||
      (!readOnly && rawTitle.startsWith('File '))
        ? 'fs_write'
        : rawKind === 'execute' || rawKind === 'shell'
          ? 'shell_exec'
          : rawKind === 'fetch' || rawKind === 'network'
            ? 'network'
            : 'other'

    const req: PermissionRequest = {
      id: `perm-${randomUUID()}`,
      kind,
      action: String(toolCall.title ?? rawKind),
      summary: String(toolCall.title ?? `Permission requested for ${rawKind}`),
      detail: toolCall,
      readOnly,
    }

    if (isPermissionAutoAllowedByRole(req, session.role)) {
      const optionId = pickAcpPermissionOptionId(params, 'allow_once')
      this.sendRpcResult(session, rpcId, { outcome: { outcome: 'selected', optionId } })
      return
    }

    session.state = 'waiting_approval'
    session.queue.push({ type: 'status', state: 'waiting_approval' })
    session.queue.push({ type: 'permission.request', request: req })

    const timer = setTimeout(() => {
      void this.resolvePermission(session, req.id, 'denied', true)
    }, this.approvalTimeoutMs)

    session.permissions.set(req.id, {
      rpcId,
      timer,
      resolveDecision: decision => {
        const preferred =
          decision === 'approved_always' ? 'allow_always' : decision === 'approved_once' ? 'allow_once' : 'reject_once'
        const optionId = pickAcpPermissionOptionId(params, preferred)
        this.sendRpcResult(session, rpcId, { outcome: { outcome: 'selected', optionId } })
      },
    })
  }

  private expireRemainingPermissions(session: AgyLiveSession, reason: string): void {
    for (const [requestId, pending] of [...session.permissions.entries()]) {
      clearTimeout(pending.timer)
      session.permissions.delete(requestId)
      session.queue.push({
        type: 'permission.resolved',
        approvalId: requestId,
        state: 'timed_out',
        reason,
      })
    }
  }

  private async resolvePermission(
    session: AgyLiveSession,
    requestId: string,
    decision: PermissionDecision,
    timedOut = false,
  ): Promise<void> {
    const pending = session.permissions.get(requestId)
    if (!pending) return
    session.permissions.delete(requestId)
    clearTimeout(pending.timer)
    pending.resolveDecision(decision)
    if (timedOut) {
      session.timedOutDuringTurn = true
      session.queue.push({
        type: 'permission.resolved',
        approvalId: requestId,
        state: 'timed_out',
        reason: 'Approval request timed out (fail-closed denied).',
      })
    }
    if (session.state === 'waiting_approval' && session.permissions.size === 0) {
      session.state = 'running'
      session.queue.push({ type: 'status', state: 'running' })
    }
  }

  private rpcCall(session: AgyLiveSession, method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = session.nextRpcId++
    return new Promise((resolveCall, rejectCall) => {
      session.pending.set(id, { resolve: resolveCall, reject: rejectCall })
      session.proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, err => {
        if (err) {
          session.pending.delete(id)
          rejectCall(err)
        }
      })
    })
  }

  private rpcNotify(session: AgyLiveSession, method: string, params: Record<string, unknown>): void {
    session.proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  private sendRpcResult(session: AgyLiveSession, id: string | number, result: unknown): void {
    session.proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  }
}
