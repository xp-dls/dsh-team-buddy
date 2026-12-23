/**
 * Claude Code CLI (`claude` 2.1.356+) RuntimeAdapter using bidirectional
 * `--print --input-format stream-json --output-format stream-json --verbose`
 * with `--mcp-config --strict-mcp-config`, `--append-system-prompt-file`,
 * `--effort`, `--permission-prompt-tool stdio` permission bridge, and persistent
 * multi-turn `--session-id` / `--resume` lifecycle.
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
const CLAUDE_PROBE_TIMEOUT_MS = 12_000
const CLAUDE_MODEL_LIST_TIMEOUT_MS = 20_000
const CLAUDE_INIT_TIMEOUT_MS = 25_000

export type ClaudePermissionMode = 'acceptEdits' | 'auto' | 'bypassPermissions' | 'manual' | 'dontAsk' | 'plan'

export interface ClaudeAdapterOptions {
  readonly executable?: string
  readonly approvalTimeoutMs?: number
  readonly graceShutdownMs?: number
}

interface PendingControl {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
}

interface PendingPermission {
  readonly requestId: string
  readonly toolInput: Record<string, unknown>
  readonly timer: ReturnType<typeof setTimeout>
  readonly resolveDecision: (decision: PermissionDecision) => void
}

interface ClaudeLiveSession extends RuntimeSession {
  readonly proc: ChildProcess
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly pendingControls: Map<string, PendingControl>
  readonly permissions: Map<string, PendingPermission>
  readonly emittedToolCallIds: Set<string>
  readonly role: LoadedRolePack
  readonly permissionMode: ClaudePermissionMode
  nextControlSeq: number
  state: MemberState
  binding: RuntimeRef
  sessionOrigin: SessionOrigin
  activeRunId?: string
  accumulatedText: string
  streamedDeltaText: string
  readonly startedAt: string
  lastActivityAt: string
  buffer: string
  stderrBuffer: string
  disposed: boolean
}

const CLAUDE_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const CLAUDE_EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

/**
 * Parse `claude --version` output (e.g. `2.1.356 (Claude Code)` -> `2.1.356`).
 */
export function parseClaudeVersionOutput(stdout: string): string {
  const trimmed = stdout.trim()
  const match = /(\d+\.\d+\.\d+(?:[-+][^\s)]+)?)/.exec(trimmed)
  return match?.[1] ?? trimmed
}

/**
 * Parse `claude auth status` JSON output cleanly.
 */
export function parseClaudeAuthStatusOutput(stdout: string): {
  readonly loggedIn: boolean
  readonly authMethod?: string
  readonly apiProvider?: string
} {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
    return {
      loggedIn: parsed.loggedIn === true,
      ...(typeof parsed.authMethod === 'string' ? { authMethod: parsed.authMethod } : {}),
      ...(typeof parsed.apiProvider === 'string' ? { apiProvider: parsed.apiProvider } : {}),
    }
  } catch {
    return { loggedIn: false }
  }
}

/**
 * Parse Claude Code 2.1.356+ `control_response` (`subtype: "initialize"`) `models` array
 * into normalized `RuntimeModelInfo` entries with `supportedReasoningEfforts` & `defaultReasoningEffort`.
 */
export function parseClaudeInitializeModels(rawResponse: unknown): RuntimeModelInfo[] {
  if (!rawResponse || typeof rawResponse !== 'object') return []
  const respObj =
    'response' in (rawResponse as Record<string, unknown>) &&
    typeof (rawResponse as { response?: unknown }).response === 'object'
      ? ((rawResponse as { response: Record<string, unknown> }).response)
      : (rawResponse as Record<string, unknown>)
  const rawModels = Array.isArray(respObj.models) ? respObj.models : []
  if (rawModels.length === 0) return []

  let defaultResolvedModel = ''
  let defaultEntry: Record<string, unknown> | undefined
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const val = String(rec.value ?? rec.id ?? '').trim()
    if (val === 'default') {
      defaultEntry = rec
      defaultResolvedModel = String(rec.resolvedModel ?? '').trim()
      break
    }
  }

  const parseEfforts = (rec: Record<string, unknown>): readonly RuntimeReasoningEffortOption[] | undefined => {
    const levels = Array.isArray(rec.supportedEffortLevels) ? rec.supportedEffortLevels : []
    const seen = new Set<string>()
    const rawList: string[] = []
    for (const lvl of levels) {
      const id = String(lvl ?? '').trim().toLowerCase()
      if (id && !seen.has(id)) {
        seen.add(id)
        rawList.push(id)
      }
    }
    if (rawList.length === 0) return undefined
    const ordered = [
      ...CLAUDE_EFFORT_ORDER.filter(e => seen.has(e)),
      ...rawList.filter(e => !(CLAUDE_EFFORT_ORDER as readonly string[]).includes(e)),
    ]
    return ordered.map(id => ({
      id,
      ...(CLAUDE_EFFORT_LABELS[id] ? { label: CLAUDE_EFFORT_LABELS[id] } : {}),
    }))
  }

  const out: RuntimeModelInfo[] = []
  const seenIds = new Set<string>()
  let markedDefault = false

  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const value = String(rec.value ?? rec.id ?? '').trim()
    if (!value || value === 'default' || seenIds.has(value)) continue
    seenIds.add(value)

    const resolvedModel = String(rec.resolvedModel ?? '').trim()
    const rawDisplay = String(rec.displayName ?? rec.name ?? value).trim() || value
    const aliasCap = value.length <= 12 && /^[a-z]+$/.test(value)
      ? `${value.charAt(0).toUpperCase()}${value.slice(1)}`
      : value
    const label =
      resolvedModel && rawDisplay === resolvedModel && value !== resolvedModel
        ? `${aliasCap} (${resolvedModel})`
        : rawDisplay
    const description =
      typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined
    const supportedReasoningEfforts = parseEfforts(rec)
    const defaultReasoningEffort = supportedReasoningEfforts?.some(e => e.id === 'high')
      ? 'high'
      : supportedReasoningEfforts?.some(e => e.id === 'medium')
        ? 'medium'
        : supportedReasoningEfforts?.[0]?.id

    const isDefault = !markedDefault && Boolean(defaultResolvedModel && value === defaultResolvedModel)
    if (isDefault) markedDefault = true

    out.push({
      id: value,
      label,
      ...(resolvedModel ? { modelId: resolvedModel } : {}),
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(supportedReasoningEfforts ? { supportedReasoningEfforts } : {}),
      ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    })
  }

  // If `defaultResolvedModel` matched an alias (e.g. `opus` -> `deepseek-flash[1m]`) but not an exact model ID, mark the first matching alias as default.
  if (!markedDefault && defaultResolvedModel && out.length > 0) {
    const idx = out.findIndex(m => m.modelId === defaultResolvedModel)
    if (idx >= 0) {
      out[idx] = { ...out[idx]!, isDefault: true }
      markedDefault = true
    }
  }

  // Fallback when only the synthetic `default` entry was returned.
  if (out.length === 0 && defaultEntry) {
    const id = defaultResolvedModel || 'default'
    const supportedReasoningEfforts = parseEfforts(defaultEntry)
    out.push({
      id,
      label: String(defaultEntry.displayName ?? id).trim() || id,
      isDefault: true,
      ...(typeof defaultEntry.description === 'string' && defaultEntry.description.trim()
        ? { description: defaultEntry.description.trim() }
        : {}),
      ...(supportedReasoningEfforts ? { supportedReasoningEfforts } : {}),
      ...(supportedReasoningEfforts?.some(e => e.id === 'high') ? { defaultReasoningEffort: 'high' } : {}),
    })
  }

  return out
}

function safeClaudeSkillSlug(skillDir: string, skillName: string): string {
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

function buildClaudeSkillInstructions(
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

export function buildClaudeMcpConfig(
  role: LoadedRolePack,
  bridge?: BridgeConnectionSpec,
): { readonly mcpServers: Record<string, Record<string, unknown>> } {
  const mcpServers: Record<string, Record<string, unknown>> = {}

  if (bridge) {
    const bridgeEnv: Record<string, string> = {
      TB_BRIDGE_TOKEN: bridge.token,
    }
    if (process.versions.electron) {
      bridgeEnv.ELECTRON_RUN_AS_NODE = '1'
    }
    mcpServers.team = {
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
    }
  }

  for (const [name, cfg] of Object.entries(role.mcp.mcpServers)) {
    if (cfg.transport === 'stdio' && cfg.command) {
      mcpServers[name] = {
        command: cfg.command,
        args: [...(cfg.args ?? [])],
        ...(cfg.env && Object.keys(cfg.env).length > 0 ? { env: { ...cfg.env } } : {}),
      }
    } else if (cfg.url) {
      mcpServers[name] = {
        type: 'http',
        url: cfg.url,
        ...(cfg.headers && Object.keys(cfg.headers).length > 0 ? { headers: { ...cfg.headers } } : {}),
      }
    }
  }

  return { mcpServers }
}

export function resolveClaudePermissionMode(role: LoadedRolePack): ClaudePermissionMode {
  const configured = role.config.runtime.options?.claude?.permissionMode
  if (configured) return configured
  if (role.config.capabilities.fs === 'write') return 'acceptEdits'
  return 'auto'
}

export interface BuildClaudeSpawnArgsOptions {
  readonly sessionId: string
  readonly resume?: boolean
  readonly mcpConfigPath: string
  readonly systemPromptFile: string
  readonly claudeRuntimeDir: string
  readonly role: LoadedRolePack
  readonly permissionMode: ClaudePermissionMode
  readonly model?: string
  readonly reasoningEffort?: string
}

export function buildClaudeSpawnArgs(opts: BuildClaudeSpawnArgsOptions): string[] {
  const args: string[] = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool',
    'stdio',
    '--mcp-config',
    opts.mcpConfigPath,
    '--strict-mcp-config',
    '--add-dir',
    opts.claudeRuntimeDir,
    '--append-system-prompt-file',
    opts.systemPromptFile,
    '--permission-mode',
    opts.permissionMode,
  ]

  if (opts.permissionMode === 'bypassPermissions') {
    args.push('--allow-dangerously-skip-permissions')
  }

  if (opts.resume) {
    args.push('--resume', opts.sessionId)
  } else {
    args.push('--session-id', opts.sessionId)
  }

  if (opts.model?.trim()) {
    args.push('--model', opts.model.trim())
  }
  if (opts.reasoningEffort?.trim()) {
    args.push('--effort', opts.reasoningEffort.trim())
  }

  // Explicitly pre-allow Team Buddy MCP bridge tools so Claude never stalls on team messaging/task updates.
  const allowedTools: string[] = ['mcp__team__*']
  for (const name of Object.keys(opts.role.mcp.mcpServers)) {
    allowedTools.push(`mcp__${name}__*`)
  }
  args.push('--allowedTools', allowedTools.join(','))

  // Enforce coarse capability exclusions at CLI level too.
  const disallowedTools: string[] = []
  if (opts.role.config.capabilities.fs === 'none') {
    disallowedTools.push('Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep')
  } else if (opts.role.config.capabilities.fs === 'read') {
    disallowedTools.push('Edit', 'Write', 'MultiEdit', 'NotebookEdit')
  }
  if (opts.role.config.capabilities.shell === 'none') {
    disallowedTools.push('Bash', 'PowerShell')
  }
  if (!opts.role.config.capabilities.network) {
    disallowedTools.push('WebFetch', 'WebSearch')
  }
  if (disallowedTools.length > 0) {
    args.push('--disallowedTools', disallowedTools.join(','))
  }

  return args
}

const CLAUDE_DESTRUCTIVE_SHELL_PATTERNS: readonly RegExp[] = [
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

const CLAUDE_READONLY_SHELL_PREFIXES: readonly RegExp[] = [
  /^(?:ls|dir|pwd|whoami|echo|cat|type|head|tail|wc|rg|grep|findstr|which|where)\b/i,
  /^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i,
  /^(?:get-childitem|get-content|select-string|get-location|test-path|measure-object)\b/i,
]

export function isClaudeDestructiveShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized) return false
  return CLAUDE_DESTRUCTIVE_SHELL_PATTERNS.some(p => p.test(normalized))
}

function isClaudeReadOnlyShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized || isClaudeDestructiveShellCommand(normalized)) return false
  if (/[;&`]|&&|\|\||>>?|\$\(/.test(normalized)) return false
  return CLAUDE_READONLY_SHELL_PREFIXES.some(p => p.test(normalized))
}

const CLAUDE_READ_TOOLS = new Set(['read', 'glob', 'grep', 'ls', 'notebookread', 'todoread', 'todowrite'])
const CLAUDE_WRITE_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit'])
const CLAUDE_SHELL_TOOLS = new Set(['bash', 'powershell'])
const CLAUDE_WEB_TOOLS = new Set(['webfetch', 'websearch'])

/**
 * Evaluate a Claude Code `can_use_tool` permission request against the member's RolePack capabilities.
 * - Always auto-allows Team Buddy MCP tools (`mcp__team__tb_*`) and declared external MCP servers.
 * - Auto-allows non-destructive fs/shell/web tools within role capabilities.
 * - Always escalates destructive shell commands and out-of-scope actions to the Team Buddy Approval Queue UI.
 */
export function evaluateClaudeToolPermission(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  role: LoadedRolePack,
): { readonly autoAllow: boolean; readonly kind: PermissionRequest['kind']; readonly summary: string } {
  const trimmed = toolName.trim()
  const lower = trimmed.toLowerCase()

  if (lower.startsWith('mcp__team__')) {
    return { autoAllow: true, kind: 'mcp_tool', summary: `Team MCP tool: ${trimmed}` }
  }

  if (lower.startsWith('mcp__')) {
    const rest = trimmed.slice('mcp__'.length)
    const serverName = rest.split('__')[0] ?? ''
    const allowedMcp =
      role.config.capabilities.mcp.includes(serverName) ||
      Object.prototype.hasOwnProperty.call(role.mcp.mcpServers, serverName)
    return { autoAllow: allowedMcp, kind: 'mcp_tool', summary: `External MCP tool: ${trimmed}` }
  }

  if (CLAUDE_READ_TOOLS.has(lower)) {
    const filePath = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : ''
    return {
      autoAllow: role.config.capabilities.fs !== 'none',
      kind: 'other',
      summary: filePath ? `${trimmed}: ${filePath}` : trimmed,
    }
  }

  if (CLAUDE_WRITE_TOOLS.has(lower)) {
    const filePath = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : ''
    return {
      autoAllow: role.config.capabilities.fs === 'write',
      kind: 'fs_write',
      summary: filePath ? `${trimmed}: ${filePath}` : trimmed,
    }
  }

  if (CLAUDE_SHELL_TOOLS.has(lower)) {
    const command = typeof input.command === 'string' ? input.command : ''
    if (isClaudeDestructiveShellCommand(command)) {
      return {
        autoAllow: false,
        kind: 'shell_exec',
        summary: `Destructive shell command requires approval: ${command.slice(0, 200)}`,
      }
    }
    if (role.config.capabilities.shell === 'full') {
      return { autoAllow: true, kind: 'shell_exec', summary: command || trimmed }
    }
    if (role.config.capabilities.shell === 'readonly' && isClaudeReadOnlyShellCommand(command)) {
      return { autoAllow: true, kind: 'shell_exec', summary: command || trimmed }
    }
    return {
      autoAllow: false,
      kind: 'shell_exec',
      summary: command ? `${trimmed}: ${command.slice(0, 200)}` : trimmed,
    }
  }

  if (CLAUDE_WEB_TOOLS.has(lower)) {
    return {
      autoAllow: role.config.capabilities.network,
      kind: 'network',
      summary: typeof input.url === 'string' ? `${trimmed}: ${input.url}` : trimmed,
    }
  }

  return {
    autoAllow: false,
    kind: 'other',
    summary: `Tool "${trimmed}" requires approval`,
  }
}

async function terminateProcessTree(proc: ChildProcess, graceMs: number): Promise<void> {
  if (proc.exitCode !== null || proc.killed) return
  try {
    proc.stdin?.end()
  } catch {
    // ignore
  }
  if (process.platform === 'win32' && proc.pid) {
    try {
      spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true })
    } catch {
      try {
        proc.kill()
      } catch {
        // ignore
      }
    }
    return
  }
  try {
    proc.kill('SIGTERM')
  } catch {
    return
  }
  await new Promise<void>(resolveWait => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
      resolveWait()
    }, Math.min(graceMs, 2_000))
    proc.once('exit', () => {
      clearTimeout(timer)
      resolveWait()
    })
  })
}

function summarizeClaudeToolInput(input: unknown): string {
  if (!input) return ''
  try {
    const text = typeof input === 'string' ? input : JSON.stringify(input)
    return text.length > 200 ? `${text.slice(0, 200)}…` : text
  } catch {
    return ''
  }
}

function extractTextFromContentBlocks(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
      const text = (block as { text?: unknown }).text
      if (typeof text === 'string' && text.length > 0) parts.push(text)
    }
  }
  return parts.join('\n')
}

export class ClaudeRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'claude' as const
  private readonly sessions = new Map<string, ClaudeLiveSession>()
  private readonly executable: string
  private readonly approvalTimeoutMs: number
  private readonly graceShutdownMs: number

  constructor(options: ClaudeAdapterOptions = {}) {
    this.executable = options.executable ?? 'claude'
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 10 * 60 * 1000
    this.graceShutdownMs = options.graceShutdownMs ?? 3_000
  }

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const exe = profile?.executable ?? this.executable
    const checkedAt = new Date().toISOString()
    const env = await resolveExternalRuntimeEnv(process.env)
    try {
      const { stdout: verOut } = await execFileAsync(exe, ['--version'], {
        shell: process.platform === 'win32',
        windowsHide: true,
        timeout: CLAUDE_PROBE_TIMEOUT_MS,
        env,
      })
      const version = parseClaudeVersionOutput(verOut)
      let authenticated: boolean | undefined
      try {
        const { stdout: authOut } = await execFileAsync(exe, ['auth', 'status'], {
          shell: process.platform === 'win32',
          windowsHide: true,
          timeout: CLAUDE_PROBE_TIMEOUT_MS,
          env,
        })
        const auth = parseClaudeAuthStatusOutput(authOut)
        authenticated = auth.loggedIn || Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)
      } catch {
        authenticated = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)
      }

      return {
        runtime: 'claude',
        available: true,
        version,
        authenticated,
        executable: exe,
        mode: 'claude-stream-json',
        capabilities: [
          'stream-json-v2',
          'mcp-strict-config',
          'permission-bridge',
          'session-resume',
          'effort-control',
        ],
        ...(authenticated === false
          ? { guidance: 'Claude Code CLI is installed but not signed in. Run "claude auth login" or configure ANTHROPIC_API_KEY.' }
          : {}),
        checkedAt,
      }
    } catch (error) {
      return {
        runtime: 'claude',
        available: false,
        executable: exe,
        mode: 'claude-stream-json',
        capabilities: [],
        guidance: `Claude Code CLI ("${exe}") unavailable: ${error instanceof Error ? error.message : String(error)}. Install Claude Code CLI (2.1.356+) and run "claude auth login".`,
        checkedAt,
      }
    }
  }

  async listModels(profile?: RuntimeProfile): Promise<RuntimeModelInfo[]> {
    const exe = profile?.executable ?? this.executable
    const env = await resolveExternalRuntimeEnv(process.env)
    const proc = spawn(
      exe,
      [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-prompt-tool',
        'stdio',
        '--no-session-persistence',
      ],
      {
        cwd: process.cwd(),
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      },
    )

    try {
      const responsePayload = await new Promise<unknown>((resolveRpc, rejectRpc) => {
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
          finish(new Error(`Claude Code model discovery timed out after ${CLAUDE_MODEL_LIST_TIMEOUT_MS}ms`))
        }, CLAUDE_MODEL_LIST_TIMEOUT_MS)

        proc.on('error', err => finish(err))
        proc.on('exit', code => {
          if (!settled) {
            finish(
              new Error(
                `Claude Code CLI exited before initialize completed (code=${code ?? 'null'})${stderr ? `: ${stderr.trim()}` : ''}`,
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
              const msg = JSON.parse(line) as {
                type?: string
                response?: { subtype?: string; request_id?: string; response?: unknown; error?: string }
              }
              if (msg.type === 'control_response' && msg.response?.request_id === 'tb-models-init') {
                if (msg.response.subtype === 'error') {
                  finish(new Error(msg.response.error ?? 'Claude Code initialize failed'))
                } else {
                  finish(undefined, msg.response.response)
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
            type: 'control_request',
            request_id: 'tb-models-init',
            request: { subtype: 'initialize' },
          })}\n`,
        )
      })

      return parseClaudeInitializeModels(responsePayload)
    } finally {
      await terminateProcessTree(proc, this.graceShutdownMs)
    }
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const claudeDir = join(req.runtimeDir, 'claude')
    const skillsTargetRoot = join(claudeDir, '.claude', 'skills')
    await mkdir(skillsTargetRoot, { recursive: true })

    const materializedSkillRefs: Array<{
      readonly skill: { readonly name: string; readonly description?: string }
      readonly materializedSkillFile: string
    }> = []
    for (const skill of req.role.skills) {
      if (skill.source === 'workspace') {
        materializedSkillRefs.push({ skill, materializedSkillFile: skill.skillFile })
        continue
      }
      const slug = safeClaudeSkillSlug(skill.skillDir, skill.name)
      const destDir = join(skillsTargetRoot, slug)
      await cp(skill.skillDir, destDir, { recursive: true, force: true })
      materializedSkillRefs.push({ skill, materializedSkillFile: join(destDir, 'SKILL.md') })
    }

    const effectiveInstructions = buildClaudeSkillInstructions(req.stableInstructions, materializedSkillRefs)
    const systemPromptFile = join(claudeDir, 'system-prompt.md')
    await writeFile(systemPromptFile, effectiveInstructions, 'utf8')

    const mcpConfig = buildClaudeMcpConfig(req.role, req.bridge)
    const mcpConfigPath = join(claudeDir, 'mcp-config.json')
    await writeFile(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8')

    const permissionMode = resolveClaudePermissionMode(req.role)
    const model = req.member.modelOverride || req.role.config.runtime.model?.claude || ''
    const preview = [
      `# Materialized Claude Code Runtime (2.1.356 stream-json)`,
      `# Source packHash: ${req.role.packHash}`,
      `cwd = ${JSON.stringify(req.worktreePath)}`,
      `permissionMode = ${JSON.stringify(permissionMode)}`,
      `model = ${JSON.stringify(model)}`,
      ...(req.member.reasoningEffort ? [`effort = ${JSON.stringify(req.member.reasoningEffort)}`] : []),
      `mcpServers = ${JSON.stringify(Object.keys(mcpConfig.mcpServers))}`,
      `skills = ${JSON.stringify(materializedSkillRefs.map(s => s.skill.name))}`,
    ].join('\n')

    await writeFile(
      join(claudeDir, 'materialized.meta.json'),
      JSON.stringify(
        {
          packHash: req.role.packHash,
          permissionMode,
          model,
          ...(req.member.reasoningEffort ? { reasoningEffort: req.member.reasoningEffort } : {}),
          worktreePath: req.worktreePath,
          mcpConfigPath,
          systemPromptFile,
        },
        null,
        2,
      ),
      'utf8',
    )

    return {
      runtime: 'claude',
      packHash: req.role.packHash,
      runtimeDir: claudeDir,
      configPreview: preview,
      managedWorktreePaths: [],
      metadata: {
        worktreePath: req.worktreePath,
        claudeDir,
        mcpConfigPath,
        systemPromptFile,
        permissionMode,
        stableInstructions: effectiveInstructions,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const meta = req.materialized.metadata
    const worktreePath = String(meta.worktreePath ?? req.team.workspacePath)
    const claudeDir = String(meta.claudeDir ?? req.materialized.runtimeDir)
    const mcpConfigPath = String(meta.mcpConfigPath ?? join(claudeDir, 'mcp-config.json'))
    const systemPromptFile = String(meta.systemPromptFile ?? join(claudeDir, 'system-prompt.md'))
    const permissionMode =
      (meta.permissionMode as ClaudePermissionMode | undefined) ?? resolveClaudePermissionMode(req.role)
    const model = req.member.modelOverride || req.role.config.runtime.model?.claude || undefined
    const reasoningEffort = req.member.reasoningEffort?.trim() || undefined

    // Always refresh mcp-config.json with the live session-scoped bridge token before spawning.
    await mkdir(claudeDir, { recursive: true })
    const liveMcpConfig = buildClaudeMcpConfig(req.role, req.bridge)
    await writeFile(mcpConfigPath, JSON.stringify(liveMcpConfig, null, 2), 'utf8')

    const env = await resolveExternalRuntimeEnv(process.env)

    const launchAndInit = async (
      targetSessionId: string,
      resume: boolean,
      origin: SessionOrigin,
    ): Promise<ClaudeLiveSession> => {
      const args = buildClaudeSpawnArgs({
        sessionId: targetSessionId,
        resume,
        mcpConfigPath,
        systemPromptFile,
        claudeRuntimeDir: claudeDir,
        role: req.role,
        permissionMode,
        model,
        reasoningEffort,
      })

      const proc = spawn(this.executable, args, {
        cwd: worktreePath,
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      })

      const now = new Date().toISOString()
      const session: ClaudeLiveSession = {
        id: `claude-${randomUUID()}`,
        runtime: 'claude',
        memberId: req.member.id,
        proc,
        queue: new AsyncEventQueue<RuntimeEvent>(),
        pendingControls: new Map(),
        permissions: new Map(),
        emittedToolCallIds: new Set(),
        role: req.role,
        permissionMode,
        nextControlSeq: 1,
        state: 'idle',
        binding: { runtime: 'claude', sessionId: targetSessionId },
        sessionOrigin: origin,
        accumulatedText: '',
        streamedDeltaText: '',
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

      try {
        await this.sendControlRequest(session, { subtype: 'initialize' }, CLAUDE_INIT_TIMEOUT_MS)
      } catch (err) {
        await this.dispose(session)
        throw err
      }
      return session
    }

    let session: ClaudeLiveSession
    if (req.resumeBinding?.sessionId) {
      try {
        session = await launchAndInit(req.resumeBinding.sessionId, true, 'resumed')
      } catch {
        // Fallback to a fresh Claude session if prior transcript/session cannot be resumed.
        session = await launchAndInit(randomUUID(), false, 'fallback_fresh')
      }
    } else {
      session = await launchAndInit(randomUUID(), false, 'fresh')
    }

    session.queue.push({ type: 'binding', runtimeRef: session.binding })
    session.queue.push({ type: 'status', state: 'idle' })
    return session
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    const live = this.requireLive(session.id)
    if (live.disposed || live.proc.exitCode !== null) {
      throw new Error('Claude Code session process is no longer running')
    }

    // Decline mid-turn steering while a turn is active so Host keeps P0 at queue head for next turn.
    if (mode === 'steer' && live.state === 'running') {
      return { deliveryId: batch.deliveryId, accepted: false, mode: 'steer' }
    }

    live.lastActivityAt = new Date().toISOString()
    live.activeRunId = batch.runId
    live.accumulatedText = ''
    live.streamedDeltaText = ''
    live.emittedToolCallIds.clear()
    live.state = 'running'
    live.queue.push({ type: 'status', state: 'running' })

    const payload = {
      type: 'user',
      message: {
        role: 'user',
        content: batch.prompt,
      },
      session_id: live.binding.sessionId,
    }
    live.proc.stdin?.write(`${JSON.stringify(payload)}\n`)

    return {
      deliveryId: batch.deliveryId,
      accepted: true,
      mode: 'queue',
    }
  }

  async cancel(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live || live.disposed) return
    this.expireRemainingPermissions(live, 'Run cancelled')
    try {
      await this.sendControlRequest(live, { subtype: 'interrupt' }, 5_000)
    } catch {
      await terminateProcessTree(live.proc, this.graceShutdownMs)
    }
  }

  async dispose(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    live.disposed = true
    this.sessions.delete(session.id)
    for (const p of live.pendingControls.values()) {
      p.reject(new Error('Claude Code session disposed'))
    }
    live.pendingControls.clear()
    for (const perm of live.permissions.values()) {
      clearTimeout(perm.timer)
      perm.resolveDecision('denied')
    }
    live.permissions.clear()
    await terminateProcessTree(live.proc, this.graceShutdownMs)
    live.queue.close()
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'claude',
      sessionId: live.id,
      state: live.state,
      binding: live.binding,
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): ClaudeLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown Claude Code session: ${sessionId}`)
    return live
  }

  private sendControlRequest(
    session: ClaudeLiveSession,
    request: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<unknown> {
    const requestId = `tb-ctrl-${session.nextControlSeq++}`
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        session.pendingControls.delete(requestId)
        rejectReq(new Error(`Claude Code control request "${String(request.subtype ?? '')}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      session.pendingControls.set(requestId, {
        resolve: val => {
          clearTimeout(timer)
          resolveReq(val)
        },
        reject: err => {
          clearTimeout(timer)
          rejectReq(err)
        },
      })

      try {
        session.proc.stdin?.write(
          `${JSON.stringify({ type: 'control_request', request_id: requestId, request })}\n`,
        )
      } catch (err) {
        clearTimeout(timer)
        session.pendingControls.delete(requestId)
        rejectReq(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private sendControlResponse(
    session: ClaudeLiveSession,
    requestId: string,
    response: Record<string, unknown>,
  ): void {
    if (session.disposed) return
    try {
      session.proc.stdin?.write(
        `${JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: requestId,
            response,
          },
        })}\n`,
      )
    } catch {
      // process already closed
    }
  }

  private async resolvePermission(
    session: ClaudeLiveSession,
    requestId: string,
    decision: PermissionDecision,
  ): Promise<void> {
    const pending = session.permissions.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    session.permissions.delete(requestId)
    pending.resolveDecision(decision)
    if (session.permissions.size === 0 && session.activeRunId && !session.disposed) {
      session.state = 'running'
      session.queue.push({ type: 'status', state: 'running' })
    }
  }

  private expireRemainingPermissions(session: ClaudeLiveSession, reason: string): void {
    for (const [reqId, pending] of session.permissions.entries()) {
      clearTimeout(pending.timer)
      session.permissions.delete(reqId)
      pending.resolveDecision('denied')
      session.queue.push({
        type: 'permission.resolved',
        approvalId: reqId,
        state: 'denied',
        reason,
      })
    }
  }

  private attachProcessListeners(session: ClaudeLiveSession): void {
    session.proc.stdout?.setEncoding('utf8')
    session.proc.stdout?.on('data', (chunk: string) => {
      session.buffer += chunk
      while (true) {
        const nl = session.buffer.indexOf('\n')
        if (nl === -1) break
        const line = session.buffer.slice(0, nl).trim()
        session.buffer = session.buffer.slice(nl + 1)
        if (!line) continue
        this.handleStdoutLine(session, line)
      }
    })

    session.proc.stderr?.setEncoding('utf8')
    session.proc.stderr?.on('data', (chunk: string) => {
      session.stderrBuffer = `${session.stderrBuffer}${chunk}`.slice(-4096)
    })

    session.proc.on('exit', (code, signal) => {
      if (session.disposed) return
      const errMsg = `Claude Code CLI exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})${
        session.stderrBuffer.trim() ? `: ${session.stderrBuffer.trim().slice(-400)}` : ''
      }`
      for (const p of session.pendingControls.values()) {
        p.reject(new Error(errMsg))
      }
      session.pendingControls.clear()
      this.expireRemainingPermissions(session, errMsg)
      session.state = 'error'
      session.activeRunId = undefined
      session.queue.push({ type: 'error', error: classifyRuntimeError(errMsg, 'transport') })
      session.queue.push({ type: 'status', state: 'error' })
    })
  }

  private handleStdoutLine(session: ClaudeLiveSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    session.lastActivityAt = new Date().toISOString()

    const type = typeof msg.type === 'string' ? msg.type : ''

    // 1. Response to our outgoing control_request (initialize / interrupt)
    if (type === 'control_response') {
      const resp = msg.response as
        | { readonly subtype?: string; readonly request_id?: string; readonly response?: unknown; readonly error?: string }
        | undefined
      const reqId = resp?.request_id
      if (reqId && session.pendingControls.has(reqId)) {
        const pending = session.pendingControls.get(reqId)!
        session.pendingControls.delete(reqId)
        if (resp?.subtype === 'error') {
          pending.reject(new Error(resp.error ?? 'Claude Code control_request failed'))
        } else {
          pending.resolve(resp?.response)
        }
      }
      return
    }

    // 2. Incoming control_request from Claude Code (`can_use_tool` permission prompt bridge)
    if (type === 'control_request') {
      const requestId = typeof msg.request_id === 'string' ? msg.request_id : ''
      const req = msg.request as Record<string, unknown> | undefined
      if (!requestId || !req) return
      if (req.subtype === 'can_use_tool') {
        this.handleCanUseToolRequest(session, requestId, req)
      } else {
        this.sendControlResponse(session, requestId, {})
      }
      return
    }

    // 3. System init event -> keep binding.sessionId aligned with Claude's canonical session_id
    if (type === 'system' && msg.subtype === 'init') {
      const sid = typeof msg.session_id === 'string' && msg.session_id.trim() ? msg.session_id.trim() : undefined
      if (sid && sid !== session.binding.sessionId) {
        session.binding = { runtime: 'claude', sessionId: sid }
        session.queue.push({ type: 'binding', runtimeRef: session.binding })
      }
      return
    }

    // 4. Streaming partial deltas
    if (type === 'stream_event') {
      const ev = msg.event as Record<string, unknown> | undefined
      if (ev?.type === 'content_block_delta') {
        const delta = ev.delta as Record<string, unknown> | undefined
        if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
          session.streamedDeltaText += delta.text
          session.queue.push({ type: 'message.delta', text: delta.text })
        }
      }
      return
    }

    // 5. Assistant message blocks (text + tool_use)
    if (type === 'assistant') {
      const message = msg.message as { readonly content?: unknown } | undefined
      const blocks = Array.isArray(message?.content) ? message.content : []
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue
        const rec = block as Record<string, unknown>
        if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.length > 0) {
          session.accumulatedText = session.accumulatedText ? `${session.accumulatedText}\n${rec.text}` : rec.text
        } else if (rec.type === 'tool_use') {
          const toolId = String(rec.id ?? `call-${randomUUID()}`)
          if (!session.emittedToolCallIds.has(toolId)) {
            session.emittedToolCallIds.add(toolId)
            session.queue.push({
              type: 'tool.call',
              id: toolId,
              name: String(rec.name ?? 'tool'),
              inputDigest: summarizeClaudeToolInput(rec.input),
            })
          }
        }
      }
      return
    }

    // 6. Tool result blocks echoed in user messages
    if (type === 'user') {
      const message = msg.message as { readonly content?: unknown } | undefined
      const blocks = Array.isArray(message?.content) ? message.content : []
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue
        const rec = block as Record<string, unknown>
        if (rec.type === 'tool_result') {
          const toolUseId = String(rec.tool_use_id ?? '')
          const isError = rec.is_error === true
          const summary = extractTextFromContentBlocks(rec.content).slice(0, 200)
          if (toolUseId) {
            session.queue.push({
              type: 'tool.result',
              id: toolUseId,
              ok: !isError,
              ...(summary ? { summary } : {}),
            })
          }
        }
      }
      return
    }

    // 7. Turn result (completion or error)
    if (type === 'result') {
      this.expireRemainingPermissions(session, 'Turn finished before approval was decided')

      const usage = msg.usage as Record<string, unknown> | undefined
      if (usage) {
        const inputTokens =
          Number(usage.input_tokens ?? 0) +
          Number(usage.cache_creation_input_tokens ?? 0) +
          Number(usage.cache_read_input_tokens ?? 0)
        const outputTokens = Number(usage.output_tokens ?? 0)
        if (inputTokens > 0 || outputTokens > 0) {
          session.queue.push({ type: 'usage', inputTokens, outputTokens })
        }
      }

      const isError = msg.is_error === true || (typeof msg.subtype === 'string' && msg.subtype.startsWith('error'))
      const resultText =
        typeof msg.result === 'string' && msg.result.trim()
          ? msg.result
          : session.accumulatedText || session.streamedDeltaText

      session.activeRunId = undefined
      session.accumulatedText = ''
      session.streamedDeltaText = ''

      if (isError) {
        const errorsArr = Array.isArray(msg.errors) ? msg.errors.map(String).join('; ') : ''
        const errMsg = errorsArr || resultText || `Claude Code turn failed (${String(msg.subtype ?? 'error')})`
        session.state = 'idle'
        session.queue.push({ type: 'error', error: classifyRuntimeError(errMsg, 'internal') })
        session.queue.push({ type: 'status', state: 'idle' })
      } else {
        session.state = 'idle'
        session.queue.push({ type: 'message.final', text: resultText })
        session.queue.push({ type: 'status', state: 'idle' })
      }
    }
  }

  private handleCanUseToolRequest(
    session: ClaudeLiveSession,
    requestId: string,
    req: Record<string, unknown>,
  ): void {
    const toolName = String(req.tool_name ?? req.toolName ?? 'unknown')
    const toolInput =
      req.input && typeof req.input === 'object' && !Array.isArray(req.input)
        ? (req.input as Record<string, unknown>)
        : {}

    const verdict = evaluateClaudeToolPermission(toolName, toolInput, session.role)
    if (verdict.autoAllow) {
      this.sendControlResponse(session, requestId, {
        behavior: 'allow',
        updatedInput: toolInput,
      })
      return
    }

    const approvalId = `claude-perm-${randomUUID()}`
    const expiresAt = new Date(Date.now() + this.approvalTimeoutMs).toISOString()

    const decisionPromise = new Promise<PermissionDecision>(resolveDecision => {
      const timer = setTimeout(() => {
        if (!session.permissions.has(approvalId)) return
        session.permissions.delete(approvalId)
        session.queue.push({
          type: 'permission.resolved',
          approvalId,
          state: 'timed_out',
          reason: 'Approval timed out after 10 minutes',
        })
        resolveDecision('denied')
      }, this.approvalTimeoutMs)

      session.permissions.set(approvalId, {
        requestId,
        toolInput,
        timer,
        resolveDecision,
      })
    })

    session.state = 'waiting_approval'
    session.queue.push({ type: 'status', state: 'waiting_approval' })
    session.queue.push({
      type: 'permission.request',
      request: {
        id: approvalId,
        kind: verdict.kind,
        action: toolName,
        summary: verdict.summary,
        detail: toolInput,
        readOnly: false,
      },
    })

    void decisionPromise.then(decision => {
      if (decision === 'approved_once' || decision === 'approved_always') {
        this.sendControlResponse(session, requestId, {
          behavior: 'allow',
          updatedInput: toolInput,
        })
      } else {
        this.sendControlResponse(session, requestId, {
          behavior: 'deny',
          message: 'Denied by Team Buddy human approval policy.',
        })
      }
    })
  }
}
