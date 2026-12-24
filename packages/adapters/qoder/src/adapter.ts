/**
 * Qoder CN CLI (`qoderclicn --acp`, v1.1.108+) RuntimeAdapter using the standard
 * Agent Client Protocol (ACP) over stdio with zero-pollution external `--add-dir`
 * skill materialization, ACP `session/new` / `session/resume` MCP injection,
 * `--model` & `--reasoning-effort` support, and role-scoped UI permission bridge.
 *
 * Official reference: https://docs.qoder.cn/cli/acp
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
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
const QODER_PROBE_TIMEOUT_MS = 12_000
const QODER_MODEL_LIST_TIMEOUT_MS = 20_000

export type QoderPermissionMode =
  | 'default'
  | 'accept_edits'
  | 'bypass_permissions'
  | 'dont_ask'
  | 'auto'

export interface QoderAdapterOptions {
  readonly executable?: string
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

interface QoderLiveSession extends RuntimeSession {
  readonly proc: ChildProcess
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly pending: Map<number, PendingRpc>
  readonly permissions: Map<string, PendingPermission>
  readonly role: LoadedRolePack
  readonly stableInstructions: string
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
  stderrBuffer: string
  disposed: boolean
}

const QODER_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const QODER_EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

export const QODER_STANDARD_EFFORTS: readonly RuntimeReasoningEffortOption[] = QODER_EFFORT_ORDER.map(id => ({
  id,
  label: QODER_EFFORT_LABELS[id],
}))

/**
 * Official Qoder CN CLI (1.1.108) documented model catalog from https://docs.qoder.cn/cli/models.
 * Used as a graceful fallback when the local CLI is installed but not yet signed in.
 */
export const QODER_CN_DEFAULT_MODELS: readonly RuntimeModelInfo[] = [
  {
    id: 'auto',
    label: 'Auto',
    description: '智能路由（默认），按任务自动选择最合适的后端模型',
    isDefault: true,
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'Qwen3.8-Max',
    label: 'Qwen3.8-Max',
    description: 'Qwen 最新基座模型，软件工程、办公与深度推理领先',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'Qwen3.7-Max',
    label: 'Qwen3.7-Max',
    description: 'Qwen 旗舰模型，具备顶尖 Agentic 能力',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'Qwen3.7-Plus',
    label: 'Qwen3.7-Plus',
    description: '推理能力与 Agentic 能力全面增强',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'Qwen3.6-Flash',
    label: 'Qwen3.6-Flash',
    description: 'Qwen3.6 Flash 系列原生视觉-语言模型，快速高效',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'DeepSeek-V4-Pro',
    label: 'DeepSeek-V4-Pro',
    description: 'DeepSeek 最新模型，Agentic 表现卓越',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'DeepSeek-V4-Flash',
    label: 'DeepSeek-V4-Flash',
    description: 'DeepSeek 最新模型，速度快、成本低、综合能力均衡',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'GLM-5.2',
    label: 'GLM-5.2',
    description: '智谱 AI 旗舰模型，擅长复杂系统工程与长程任务',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'Kimi-K2.7-Code',
    label: 'Kimi-K2.7-Code',
    description: '专为长上下文编码打造，精准指令遵循与长程执行',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'MiniMax-M2.7',
    label: 'MiniMax-M2.7',
    description: '原生多模态感知与前沿编码能力',
    supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
    defaultReasoningEffort: 'high',
  },
]

/**
 * Resolve the direct native Qoder CN CLI binary path (`qoderclicn`), bypassing
 * the PowerShell dispatcher wrapper (`qoder-cn.cmd`) when the native executable is present.
 */
export function resolveQoderExecutable(configured?: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = configured?.trim()
  if (explicit && explicit !== 'qoderclicn' && explicit !== 'qodercn' && explicit !== 'qoder-cn') {
    return explicit
  }

  const fromEnv = env.QODERCN_CLI_BIN?.trim()
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv
  }

  const home = homedir()
  const nativeCandidates =
    process.platform === 'win32'
      ? [join(home, '.qoder-cn', 'bin', 'qoderclicn', 'qoderclicn.exe')]
      : [
          join(home, '.qoder-cn', 'bin', 'qoderclicn', 'qoderclicn'),
          join(home, '.qoder-cn', 'entry', 'qoder-cn'),
        ]
  for (const candidate of nativeCandidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  return explicit || 'qoderclicn'
}

function needsShellOnWindows(exe: string): boolean {
  if (process.platform !== 'win32') return false
  return !exe.toLowerCase().endsWith('.exe')
}

/**
 * Parse `qoderclicn --version` output (e.g. `1.1.108` -> `1.1.108`).
 */
export function parseQoderVersionOutput(stdout: string): string {
  const trimmed = stdout.trim()
  const match = /(\d+\.\d+\.\d+(?:[-+][^\s)]+)?)/.exec(trimmed)
  return match?.[1] ?? trimmed
}

/**
 * Parse `qoderclicn status` output.
 * - Unauthenticated: `Version: 1.1.108\nAccount: Not logged in`
 * - Authenticated (1.2.4+): `Version: 1.2.4\nUsername: alice\nEmail: alice@example.com\nLogin Method: browser\nAuth Source: local`
 */
export function parseQoderStatusOutput(stdout: string): {
  readonly version?: string
  readonly loggedIn: boolean
  readonly account?: string
} {
  const verMatch = /^\s*Version:\s*(.+)$/im.exec(stdout)
  const userMatch = /^\s*Username:\s*(.+)$/im.exec(stdout)
  const emailMatch = /^\s*Email:\s*(.+)$/im.exec(stdout)
  const accMatch = /^\s*Account:\s*(.+)$/im.exec(stdout)
  const loginMethodMatch = /^\s*Login\s+Method:\s*(.+)$/im.exec(stdout)
  const version = verMatch?.[1] ? parseQoderVersionOutput(verMatch[1]) : undefined

  const isNotLoggedInVal = (val: string | undefined): boolean =>
    !val || /^(?:not\s+logged\s+in|not\s+signed\s+in|未登录|none|anonymous|-|n\/a)$/i.test(val.trim())

  const accRaw = accMatch?.[1]?.trim()
  if (accRaw && /not\s+logged\s+in|not\s+signed\s+in|未登录/i.test(accRaw)) {
    return {
      ...(version ? { version } : {}),
      loggedIn: false,
    }
  }

  const username = !isNotLoggedInVal(userMatch?.[1]) ? userMatch![1]!.trim() : undefined
  const email = !isNotLoggedInVal(emailMatch?.[1]) ? emailMatch![1]!.trim() : undefined
  const accountVal = !isNotLoggedInVal(accRaw) ? accRaw : undefined
  const loginMethod = !isNotLoggedInVal(loginMethodMatch?.[1]) ? loginMethodMatch![1]!.trim() : undefined

  const account = username ?? email ?? accountVal
  const loggedIn = Boolean(account || loginMethod)
  return {
    ...(version ? { version } : {}),
    loggedIn,
    ...(loggedIn && account ? { account } : {}),
  }
}

function normalizeEffortList(rawValues: readonly string[]): readonly RuntimeReasoningEffortOption[] | undefined {
  const seen = new Set<string>()
  const list: string[] = []
  for (const raw of rawValues) {
    const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, '')
    const id = cleaned === 'extrahigh' ? 'xhigh' : cleaned
    if (!id || id === 'auto' || id === 'off' || seen.has(id)) continue
    seen.add(id)
    list.push(id)
  }
  if (list.length === 0) return undefined
  const ordered = [
    ...QODER_EFFORT_ORDER.filter(e => seen.has(e)),
    ...list.filter(e => !(QODER_EFFORT_ORDER as readonly string[]).includes(e)),
  ]
  return ordered.map(id => ({
    id,
    ...(QODER_EFFORT_LABELS[id] ? { label: QODER_EFFORT_LABELS[id] } : {}),
  }))
}

/**
 * Parse ACP `session/new` result (`models.availableModels` and/or `configOptions`)
 * into normalized `RuntimeModelInfo` entries with supported reasoning efforts.
 */
export function parseQoderAcpModelsResult(rawResult: unknown): RuntimeModelInfo[] {
  if (!rawResult || typeof rawResult !== 'object') return []
  const rec = rawResult as Record<string, unknown>

  // Extract reasoning effort options from `configOptions` if advertised by ACP server.
  let globalEfforts: readonly RuntimeReasoningEffortOption[] | undefined
  let globalDefaultEffort: string | undefined
  const configOptions = Array.isArray(rec.configOptions) ? rec.configOptions : []
  let configOptionModels: Array<Record<string, unknown>> = []
  let configCurrentModel = ''

  for (const opt of configOptions) {
    if (!opt || typeof opt !== 'object') continue
    const o = opt as Record<string, unknown>
    const category = String(o.category ?? '').toLowerCase()
    const id = String(o.id ?? '').toLowerCase()
    const opts = Array.isArray(o.options) ? o.options : []
    if (category === 'thought_level' || category === 'reasoning_effort' || id.includes('effort') || id.includes('reasoning')) {
      const vals = opts
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        .map(x => String(x.value ?? x.id ?? ''))
      globalEfforts = normalizeEffortList(vals)
      const cur = typeof o.currentValue === 'string' ? o.currentValue.trim().toLowerCase() : ''
      if (cur && globalEfforts?.some(e => e.id === cur)) {
        globalDefaultEffort = cur
      }
    } else if (category === 'model' || id === 'model') {
      configOptionModels = opts.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
      if (typeof o.currentValue === 'string') {
        configCurrentModel = o.currentValue.trim()
      }
    }
  }

  const modelsSection = (
    rec.models && typeof rec.models === 'object' ? rec.models : rec
  ) as Record<string, unknown>
  const currentModelId =
    (typeof modelsSection.currentModelId === 'string' ? modelsSection.currentModelId.trim() : '') ||
    configCurrentModel
  const rawModels = Array.isArray(modelsSection.availableModels)
    ? modelsSection.availableModels
    : Array.isArray(modelsSection.models)
      ? modelsSection.models
      : configOptionModels

  const out: RuntimeModelInfo[] = []
  const seen = new Set<string>()
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    const id = String(m.modelId ?? m.value ?? m.id ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const rawLabel = String(m.name ?? m.label ?? m.displayName ?? id).trim() || id
    const label = rawLabel.replace(/\s*(?:\(default\)|\[default\]|（默认）)\s*$/i, '').trim() || id
    const description =
      typeof m.description === 'string' && m.description.trim() ? m.description.trim() : undefined
    const rawEfforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts.map(x => (typeof x === 'string' ? x : String((x as { id?: unknown })?.id ?? '')))
      : Array.isArray(m.supportedEffortLevels)
        ? m.supportedEffortLevels.map(x => String(x ?? ''))
        : []
    const efforts = normalizeEffortList(rawEfforts) ?? globalEfforts ?? QODER_STANDARD_EFFORTS
    const defaultEffort =
      (typeof m.defaultReasoningEffort === 'string' && m.defaultReasoningEffort.trim()) ||
      globalDefaultEffort ||
      (efforts.some(e => e.id === 'high') ? 'high' : efforts[0]?.id)
    const isDefault =
      m.isDefault === true ||
      Boolean(currentModelId && id.toLowerCase() === currentModelId.toLowerCase()) ||
      (!currentModelId && id.toLowerCase() === 'auto')
    out.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(efforts ? { supportedReasoningEfforts: efforts } : {}),
      ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
    })
  }
  return out
}

/**
 * Parse `qoderclicn --list-models` stdout (JSON or formatted CLI list/table).
 */
export function parseQoderListModelsOutput(stdout: string): RuntimeModelInfo[] {
  const trimmed = stdout.trim()
  if (!trimmed || /not\s+logged\s+in/i.test(trimmed)) return []

  // JSON format if supported by CLI
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const wrapped = Array.isArray(parsed) ? { models: parsed } : parsed
      const fromJson = parseQoderAcpModelsResult(wrapped)
      if (fromJson.length > 0) return fromJson
    } catch {
      // fall through to text parsing
    }
  }

  const out: RuntimeModelInfo[] = []
  const seen = new Set<string>()
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^(?:default|new\s+models|custom|available\s+models|model\b|---+|\|?\s*[-:]+\s*\|)/i.test(line)) {
      continue
    }
    const cleaned = line.replace(/^[*•\-+]\s+/, '').trim()
    // Match `modelId  - description` or `modelId (default)  description` or `| modelId | desc |`
    let id = ''
    let rest = ''
    if (cleaned.startsWith('|')) {
      const cols = cleaned
        .split('|')
        .map(c => c.trim())
        .filter(Boolean)
      if (cols.length >= 1) {
        id = cols[0]!
        rest = cols.slice(1).join(' · ')
      }
    } else {
      const match = /^([A-Za-z0-9][A-Za-z0-9._:/-]{0,80})(?:\s+(?:[-–—:]\s+)?(.*))?$/.exec(cleaned)
      if (!match?.[1]) continue
      id = match[1].trim()
      rest = (match[2] ?? '').trim()
    }
    if (!id || seen.has(id.toLowerCase())) continue
    if (/^(?:use|run|tip|note|total|press|select)$/i.test(id)) continue
    seen.add(id.toLowerCase())
    const isDefault = /\(default\)|\[default\]|默认|\*/i.test(rawLine) || id.toLowerCase() === 'auto'
    const description = rest.replace(/\(default\)|\[default\]/gi, '').trim() || undefined
    out.push({
      id,
      label: id === 'auto' ? 'Auto' : id,
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      supportedReasoningEfforts: QODER_STANDARD_EFFORTS,
      defaultReasoningEffort: 'high',
    })
  }
  return out
}

function safeQoderSkillSlug(skillDir: string, skillName: string): string {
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

function buildQoderSkillInstructions(
  stableInstructions: string,
  roleSkills: readonly { readonly skill: { readonly name: string; readonly description?: string }; readonly materializedSkillFile: string }[],
): string {
  if (roleSkills.length === 0) return stableInstructions
  return [
    stableInstructions.trim(),
    '',
    '# Role-Specific Skills',
    'The following role-specific skills are installed for this member. Read their `SKILL.md` instructions when relevant:',
    ...roleSkills.map(
      ({ skill, materializedSkillFile }) =>
        `- \`${skill.name}\`${skill.description ? `: ${skill.description}` : ''} (${materializedSkillFile})`,
    ),
  ].join('\n')
}

export function buildQoderAcpMcpServers(
  role: LoadedRolePack,
  bridge?: BridgeConnectionSpec,
): Array<Record<string, unknown>> {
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

export function mapQoderPermissionModeToAcpModeId(mode: QoderPermissionMode): string {
  switch (mode) {
    case 'accept_edits':
      return 'acceptEdits'
    case 'auto':
      return 'auto'
    case 'dont_ask':
      return 'dontAsk'
    case 'bypass_permissions':
      return 'yolo'
    default:
      return 'default'
  }
}

export function resolveQoderPermissionMode(role: LoadedRolePack): QoderPermissionMode {
  const configured = role.config.runtime.options?.qoder?.permissionMode
  if (configured) return configured
  if (role.config.capabilities.fs === 'write') return 'accept_edits'
  return 'default'
}

export function buildQoderSpawnArgs(params: {
  readonly qoderRuntimeDir: string
  readonly permissionMode: QoderPermissionMode
  readonly model?: string
  readonly reasoningEffort?: string
}): string[] {
  const args: string[] = ['--acp', '--add-dir', params.qoderRuntimeDir, '--permission-mode', params.permissionMode]
  if (params.permissionMode === 'bypass_permissions') {
    args.push('--dangerously-skip-permissions')
  }
  const model = params.model?.trim()
  if (model) {
    args.push('--model', model)
  }
  const effort = params.reasoningEffort?.trim().toLowerCase()
  if (effort) {
    args.push('--reasoning-effort', effort)
  }
  return args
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

const TEAM_MCP_TOOL_PATTERN = /(?:^|[\s:/._-])(?:mcp__?team__?|team__|team_)?tb_[a-z0-9_]+\b/i

export function isQoderDestructiveShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized) return false
  return DESTRUCTIVE_SHELL_PATTERNS.some(pattern => pattern.test(normalized))
}

function isReadOnlyShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized || isQoderDestructiveShellCommand(normalized)) return false
  if (
    /[><]|>>|\|\s*(?:tee|set-content|out-file|add-content|remove-item|move-item|copy-item|rename-item|new-item|iex|invoke-expression)/i.test(
      normalized,
    )
  ) {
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

export function isQoderPermissionAutoAllowed(req: PermissionRequest, role: LoadedRolePack): boolean {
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
    if (isQoderDestructiveShellCommand(req.action)) return false
    if (role.config.capabilities.shell === 'full') return true
    if (role.config.capabilities.shell === 'readonly') return isReadOnlyShellCommand(req.action)
    return false
  }

  return false
}

export function pickQoderAcpPermissionOptionId(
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

function terminateChildProcess(proc: ChildProcess): void {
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

export class QoderRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'qoder' as const
  private readonly sessions = new Map<string, QoderLiveSession>()
  private cachedModels: RuntimeModelInfo[] = []
  private readonly executable?: string
  private readonly approvalTimeoutMs: number
  private readonly graceShutdownMs: number

  constructor(options: QoderAdapterOptions = {}) {
    this.executable = options.executable
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 10 * 60 * 1000
    this.graceShutdownMs = options.graceShutdownMs ?? 3_000
  }

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const env = await resolveExternalRuntimeEnv(process.env)
    const exe = resolveQoderExecutable(profile?.executable ?? this.executable, env)
    const shell = needsShellOnWindows(exe)
    const checkedAt = new Date().toISOString()

    try {
      const { stdout: verOut } = await execFileAsync(exe, ['--version'], {
        shell,
        windowsHide: true,
        timeout: QODER_PROBE_TIMEOUT_MS,
        env,
      })
      let version = parseQoderVersionOutput(verOut)
      let authenticated = Boolean(
        env.QODERCN_PERSONAL_ACCESS_TOKEN?.trim() || env.QODERCN_SERVICE_ACCOUNT_KEY?.trim(),
      )

      try {
        const { stdout: statusOut } = await execFileAsync(exe, ['status'], {
          shell,
          windowsHide: true,
          timeout: QODER_PROBE_TIMEOUT_MS,
          env,
        })
        const parsed = parseQoderStatusOutput(statusOut)
        if (parsed.version && !version) version = parsed.version
        if (parsed.loggedIn) authenticated = true
      } catch {
        // Keep env-var auth result if `status` fails
      }

      return {
        runtime: 'qoder',
        available: true,
        version,
        authenticated,
        executable: exe,
        mode: 'qoder-acp',
        capabilities: [
          'acp-v1',
          'mcp-session-new',
          'permission-bridge',
          'session-resume',
          'effort-control',
        ],
        ...(authenticated
          ? {}
          : {
              guidance: `Qoder CLI CN (${version || '1.1.108'}) is installed but not signed in. Run "qoderclicn login" or set QODERCN_PERSONAL_ACCESS_TOKEN / QODERCN_SERVICE_ACCOUNT_KEY.`,
            }),
        checkedAt,
      }
    } catch (error) {
      return {
        runtime: 'qoder',
        available: false,
        executable: exe,
        mode: 'qoder-acp',
        capabilities: [],
        guidance: `Qoder CLI CN ("${exe}") unavailable: ${error instanceof Error ? error.message : String(error)}. Install Qoder CLI CN (1.1.108+) and run "qoderclicn login".`,
        checkedAt,
      }
    }
  }

  private async listModelsViaAcp(exe: string, env: NodeJS.ProcessEnv): Promise<RuntimeModelInfo[]> {
    const proc = spawn(exe, ['--acp'], {
      cwd: process.cwd(),
      shell: needsShellOnWindows(exe),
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
          finish(new Error(`Qoder CN ACP model discovery timed out after ${QODER_MODEL_LIST_TIMEOUT_MS}ms`))
        }, QODER_MODEL_LIST_TIMEOUT_MS)

        proc.on('error', err => finish(err))
        proc.on('exit', code => {
          if (!settled) {
            finish(
              new Error(
                `Qoder CN ACP exited before session/new completed (code=${code ?? 'null'})${stderr ? `: ${stderr.trim()}` : ''}`,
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
                  finish(new Error(msg.error.message ?? 'Qoder CN ACP initialize failed'))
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
                  finish(new Error(msg.error.message ?? 'Qoder CN ACP session/new failed'))
                } else {
                  finish(undefined, msg.result)
                }
                return
              }
            } catch {
              // ignore non-JSON lines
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
      return parseQoderAcpModelsResult(result)
    } finally {
      terminateChildProcess(proc)
    }
  }

  async listModels(profile?: RuntimeProfile): Promise<RuntimeModelInfo[]> {
    const env = await resolveExternalRuntimeEnv(process.env)
    const exe = resolveQoderExecutable(profile?.executable ?? this.executable, env)
    const shell = needsShellOnWindows(exe)

    // Verify binary exists first so an uninstalled binary surfaces a clean error.
    await execFileAsync(exe, ['--version'], {
      shell,
      windowsHide: true,
      timeout: QODER_PROBE_TIMEOUT_MS,
      env,
    })

    // 1. Prefer live ACP `session/new` model discovery (returns rich descriptions + exact ACP modelIds).
    try {
      const fromAcp = await this.listModelsViaAcp(exe, env)
      if (fromAcp.length > 0) {
        this.cachedModels = fromAcp
        return fromAcp
      }
    } catch {
      // Unauthenticated ACP session/new returns -32000 Authentication required
    }

    // 2. Fallback to live `qoderclicn --list-models` CLI output.
    try {
      const { stdout } = await execFileAsync(exe, ['--list-models'], {
        shell,
        windowsHide: true,
        timeout: QODER_MODEL_LIST_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env,
      })
      const parsed = parseQoderListModelsOutput(stdout)
      if (parsed.length > 0) {
        this.cachedModels = parsed
        return parsed
      }
    } catch {
      // Fall through to documented catalog fallback
    }

    // 3. Binary is installed (e.g. awaiting `qoderclicn login`): return the official Qoder CN 1.1.108 catalog
    //    so Settings & Add/Edit Member UI can inspect and pre-configure models & reasoning effort cleanly.
    if (this.cachedModels.length > 0) {
      return this.cachedModels
    }
    return [...QODER_CN_DEFAULT_MODELS]
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const qoderRuntimeDir = join(req.runtimeDir, 'qoder')
    const skillsTargetRoot = join(qoderRuntimeDir, '.qoder', 'skills')
    await mkdir(skillsTargetRoot, { recursive: true })

    const materializedSkillRefs: Array<{
      readonly skill: { readonly name: string; readonly description?: string }
      readonly materializedSkillFile: string
    }> = []
    for (const skill of req.role.skills) {
      const slug = safeQoderSkillSlug(skill.skillDir, skill.name)
      const destDir = join(skillsTargetRoot, slug)
      await cp(skill.skillDir, destDir, { recursive: true, force: true })
      materializedSkillRefs.push({ skill, materializedSkillFile: join(destDir, 'SKILL.md') })
    }

    const effectiveInstructions = buildQoderSkillInstructions(req.stableInstructions, materializedSkillRefs)
    const instructionsFile = join(qoderRuntimeDir, 'AGENTS.md')
    await writeFile(instructionsFile, effectiveInstructions, 'utf8')

    const permissionMode = resolveQoderPermissionMode(req.role)
    const model = req.member.modelOverride?.trim() || req.role.config.runtime.model?.qoder?.trim() || ''
    const reasoningEffort = req.member.reasoningEffort?.trim().toLowerCase() || ''

    const mcpServersPreview = buildQoderAcpMcpServers(req.role, req.bridge)
    const configPreview = [
      `# Qoder CN CLI runtime preview (1.1.108 ACP)`,
      `mode = "qoder-acp"`,
      `permissionMode = "${permissionMode}"`,
      `model = "${model || '<inherit default>'}"`,
      ...(reasoningEffort ? [`reasoningEffort = "${reasoningEffort}"`] : []),
      `addDir = "${qoderRuntimeDir}"`,
      `# Skills materialized into external runtime dir (--add-dir, zero worktree pollution):`,
      ...(req.role.skills.length > 0
        ? req.role.skills.map(s => `#   ${s.name} (${s.source})`)
        : ['#   (none)']),
      `# MCP servers injected via ACP session/new:`,
      ...mcpServersPreview.map(s => `#   ${String(s.name)} = ${String(s.command ?? s.url ?? 'mcp')}`),
    ].join('\n')

    return {
      runtime: 'qoder',
      packHash: req.role.packHash,
      runtimeDir: qoderRuntimeDir,
      configPreview,
      managedWorktreePaths: [],
      metadata: {
        worktreePath: req.worktreePath,
        qoderRuntimeDir,
        instructionsFile,
        stableInstructions: effectiveInstructions,
        permissionMode,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const meta = req.materialized.metadata
    const worktreePath = String(meta.worktreePath ?? req.team.workspacePath)
    const qoderRuntimeDir = String(meta.qoderRuntimeDir ?? req.materialized.runtimeDir)
    const stableInstructions = String(meta.stableInstructions ?? req.role.charterContent)
    const permissionMode = (meta.permissionMode as QoderPermissionMode | undefined) ?? resolveQoderPermissionMode(req.role)
    const targetModel = req.member.modelOverride?.trim() || req.role.config.runtime.model?.qoder?.trim() || undefined
    const targetEffort = req.member.reasoningEffort?.trim().toLowerCase() || undefined

    const env = await resolveExternalRuntimeEnv(process.env)
    const exe = resolveQoderExecutable(this.executable, env)
    const args = buildQoderSpawnArgs({
      qoderRuntimeDir,
      permissionMode,
      model: targetModel,
      reasoningEffort: targetEffort,
    })

    const proc = spawn(exe, args, {
      cwd: worktreePath,
      shell: needsShellOnWindows(exe),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    })

    const now = new Date().toISOString()
    const session: QoderLiveSession = {
      id: `qoder-${randomUUID()}`,
      runtime: 'qoder',
      memberId: req.member.id,
      proc,
      queue: new AsyncEventQueue<RuntimeEvent>(),
      pending: new Map(),
      permissions: new Map(),
      role: req.role,
      stableInstructions,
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
      stderrBuffer: '',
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

    const mcpServers = buildQoderAcpMcpServers(req.role, req.bridge)

    let sessionInitResult: unknown
    if (req.resumeBinding?.sessionId) {
      try {
        sessionInitResult = await this.rpcCall(session, 'session/resume', {
          sessionId: req.resumeBinding.sessionId,
          cwd: worktreePath,
          mcpServers,
        })
        session.binding = { runtime: 'qoder', sessionId: req.resumeBinding.sessionId }
        session.sessionOrigin = 'resumed'
        session.firstPromptSent = true
      } catch {
        try {
          sessionInitResult = await this.rpcCall(session, 'session/load', {
            sessionId: req.resumeBinding.sessionId,
            cwd: worktreePath,
            mcpServers,
          })
          session.binding = { runtime: 'qoder', sessionId: req.resumeBinding.sessionId }
          session.sessionOrigin = 'resumed'
          session.firstPromptSent = true
        } catch {
          const created = (await this.rpcCall(session, 'session/new', { cwd: worktreePath, mcpServers })) as {
            sessionId: string
          }
          sessionInitResult = created
          session.binding = { runtime: 'qoder', sessionId: created.sessionId }
          session.sessionOrigin = 'fallback_fresh'
        }
      }
    } else {
      const created = (await this.rpcCall(session, 'session/new', { cwd: worktreePath, mcpServers })) as {
        sessionId: string
      }
      sessionInitResult = created
      session.binding = { runtime: 'qoder', sessionId: created.sessionId }
      session.sessionOrigin = 'fresh'
    }

    const liveModels = parseQoderAcpModelsResult(sessionInitResult)
    if (liveModels.length > 0) {
      this.cachedModels = liveModels
    }

    const acpSessionId = session.binding?.sessionId
    if (acpSessionId && targetModel) {
      const currentModelId =
        sessionInitResult &&
        typeof sessionInitResult === 'object' &&
        typeof (sessionInitResult as { models?: { currentModelId?: unknown } }).models?.currentModelId === 'string'
          ? (sessionInitResult as { models: { currentModelId: string } }).models.currentModelId.trim()
          : undefined
      const matchedModel = (liveModels.length > 0 ? liveModels : this.cachedModels).find(
        m => m.id.toLowerCase() === targetModel.toLowerCase() || m.label.toLowerCase() === targetModel.toLowerCase(),
      )
      const resolvedAcpModelId = matchedModel?.id ?? targetModel
      if (resolvedAcpModelId !== currentModelId) {
        try {
          await this.rpcCall(session, 'session/set_model', {
            sessionId: acpSessionId,
            modelId: resolvedAcpModelId,
          })
        } catch {
          // Non-fatal: `--model` was already supplied on CLI spawn args
        }
      }
    }

    // Apply ACP permission mode (`acceptEdits`, `auto`, `dontAsk`, `yolo`, `default`) if different from currentModeId.
    if (acpSessionId && sessionInitResult && typeof sessionInitResult === 'object') {
      const modesObj = (sessionInitResult as { modes?: { availableModes?: unknown; currentModeId?: unknown } }).modes
      const currentModeId = typeof modesObj?.currentModeId === 'string' ? modesObj.currentModeId.trim() : ''
      const desiredModeId = mapQoderPermissionModeToAcpModeId(permissionMode)
      const availableModes = Array.isArray(modesObj?.availableModes) ? modesObj.availableModes : []
      const matchedMode = availableModes.find(
        (m): m is { id: string; name?: string } =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as { id?: unknown }).id === 'string' &&
          ((m as { id: string }).id.toLowerCase() === desiredModeId.toLowerCase() ||
            (permissionMode === 'bypass_permissions' &&
              /bypass|yolo/i.test(`${(m as { id: string }).id} ${String((m as { name?: unknown }).name ?? '')}`))),
      )
      const targetAcpModeId = matchedMode?.id ?? (desiredModeId !== 'default' ? desiredModeId : '')
      if (targetAcpModeId && targetAcpModeId !== currentModeId) {
        try {
          await this.rpcCall(session, 'session/set_mode', {
            sessionId: acpSessionId,
            modeId: targetAcpModeId,
          })
        } catch {
          // Non-fatal: `--permission-mode` already passed on spawn
        }
      }
    }

    // Apply ACP reasoning effort configOption if advertised.
    if (acpSessionId && targetEffort && sessionInitResult && typeof sessionInitResult === 'object') {
      const configOptions = Array.isArray((sessionInitResult as { configOptions?: unknown }).configOptions)
        ? ((sessionInitResult as { configOptions: unknown[] }).configOptions)
        : []
      const effortOpt = configOptions.find(
        (o): o is { id: string; category?: string } =>
          Boolean(o) &&
          typeof o === 'object' &&
          typeof (o as { id?: unknown }).id === 'string' &&
          (/(?:effort|reasoning|thought)/i.test(String((o as { id?: unknown }).id)) ||
            /(?:effort|reasoning|thought)/i.test(String((o as { category?: unknown }).category ?? ''))),
      )
      if (effortOpt) {
        try {
          await this.rpcCall(session, 'session/set_config_option', {
            sessionId: acpSessionId,
            configId: effortOpt.id,
            value: targetEffort,
          })
        } catch {
          // Non-fatal: `--reasoning-effort` already passed on spawn
        }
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
      throw new Error('Qoder CN ACP session has no bound sessionId')
    }

    // Decline mid-turn steer so Host preserves P0 queue order until the active ACP prompt settles.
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
              message: 'Permission approval timed out and Qoder CN ACP terminated the turn.',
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
              message: 'Qoder CN ACP turn was cancelled.',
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
      p.reject(new Error('Qoder CN ACP session disposed'))
    }
    live.pending.clear()
    terminateChildProcess(live.proc)
    await new Promise(resolveWait => setTimeout(resolveWait, Math.min(200, this.graceShutdownMs)))
    live.queue.close()
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'qoder',
      sessionId: live.id,
      state: live.state,
      ...(live.binding ? { binding: live.binding } : {}),
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): QoderLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown Qoder CN session: ${sessionId}`)
    return live
  }

  private attachProcessListeners(session: QoderLiveSession): void {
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

    session.proc.stderr?.setEncoding('utf8')
    session.proc.stderr?.on('data', (chunk: string) => {
      session.stderrBuffer = `${session.stderrBuffer}${chunk}`.slice(-4000)
    })

    session.proc.on('exit', (code, signal) => {
      if (session.disposed) return
      const detail = session.stderrBuffer.trim()
      const err = classifyRuntimeError(
        new Error(
          `qoderclicn --acp exited unexpectedly (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail}` : ''}`,
        ),
        'transport',
      )
      for (const p of session.pending.values()) p.reject(new Error(err.message))
      session.pending.clear()
      session.state = 'error'
      session.queue.push({ type: 'error', error: err })
      session.queue.close()
    })
  }

  private handleIncomingLine(session: QoderLiveSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    if (typeof msg.id === 'number' && !msg.method) {
      const pending = session.pending.get(msg.id)
      if (!pending) return
      session.pending.delete(msg.id)
      if (msg.error) {
        const errObj = msg.error as { message?: string }
        pending.reject(new Error(errObj.message ?? 'Qoder CN ACP JSON-RPC error'))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    const method = typeof msg.method === 'string' ? msg.method : ''
    const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
    session.lastActivityAt = new Date().toISOString()

    if (method === 'session/request_permission' && (typeof msg.id === 'string' || typeof msg.id === 'number')) {
      this.handlePermissionRequest(session, msg.id, params)
      return
    }

    if (method === 'session/update') {
      const update = (params.update ?? params) as Record<string, unknown>
      const kind = String(update.sessionUpdate ?? update.type ?? '')
      if (kind === 'agent_message_chunk') {
        const content = update.content as { text?: string } | undefined
        const text =
          typeof content?.text === 'string' ? content.text : typeof update.text === 'string' ? update.text : ''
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

  private handlePermissionRequest(
    session: QoderLiveSession,
    rpcId: string | number,
    params: Record<string, unknown>,
  ): void {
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
        : rawKind === 'execute' || rawKind === 'shell' || rawKind === 'bash'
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

    if (isQoderPermissionAutoAllowed(req, session.role)) {
      const optionId = pickQoderAcpPermissionOptionId(params, 'allow_once')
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
        const optionId = pickQoderAcpPermissionOptionId(params, preferred)
        this.sendRpcResult(session, rpcId, { outcome: { outcome: 'selected', optionId } })
      },
    })
  }

  private expireRemainingPermissions(session: QoderLiveSession, reason: string): void {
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
    session: QoderLiveSession,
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

  private rpcCall(session: QoderLiveSession, method: string, params: Record<string, unknown>): Promise<unknown> {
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

  private rpcNotify(session: QoderLiveSession, method: string, params: Record<string, unknown>): void {
    session.proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  private sendRpcResult(session: QoderLiveSession, id: string | number, result: unknown): void {
    session.proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  }
}
