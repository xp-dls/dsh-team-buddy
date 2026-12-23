/**
 * Codex RuntimeAdapter implementing persistent multi-turn member threads via
 * `codex app-server --stdio` (with `-c` MCP injection and two-step `thread/resume` -> `turn/start`),
 * plus an optional `@botiverse/oar` backend seam for P0 S3 comparison.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  classifyRuntimeError,
  memberDirName,
  resolveExternalRuntimeEnv,
  sanitizePathSegment,
  type DiscoveredSkill,
  type LoadedRolePack,
  type MemberState,
  type RuntimeEvent,
  type RuntimeModelInfo,
  type RuntimeProbeResult,
  type RuntimeReasoningEffortOption,
  type RuntimeRef,
  type SessionOrigin,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import {
  AsyncEventQueue,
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
import { buildCodexCliOverrides, buildCodexMcpServersMap } from './config-builder.js'
import type {
  CodexApprovalPolicy,
  CodexSandboxMode,
  CodexThreadStartResponse,
  CodexTurnStartResponse,
} from './protocol.js'

const execFileAsync = promisify(execFile)
const CODEX_PROBE_TIMEOUT_MS = 20_000
const CODEX_MODEL_LIST_TIMEOUT_MS = 15_000

/**
 * Parse a Codex `app-server` `model/list` JSON-RPC result into normalized `RuntimeModelInfo` entries.
 * Filters hidden models, preserves server ordering, and deduplicates by model ID.
 */
export function parseCodexModelListResponse(rawResult: unknown): RuntimeModelInfo[] {
  const data =
    rawResult && typeof rawResult === 'object' && Array.isArray((rawResult as { data?: unknown }).data)
      ? ((rawResult as { data: unknown[] }).data)
      : Array.isArray(rawResult)
        ? rawResult
        : []
  const seen = new Set<string>()
  const out: RuntimeModelInfo[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.hidden === true) continue
    const id = String(rec.model ?? rec.id ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label = String(rec.displayName ?? rec.name ?? id).trim() || id
    const description = typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined
    const isDefault = rec.isDefault === true
    const rawEfforts = Array.isArray(rec.supportedReasoningEfforts) ? rec.supportedReasoningEfforts : []
    const supportedReasoningEfforts: RuntimeReasoningEffortOption[] = []
    const seenEfforts = new Set<string>()
    for (const eff of rawEfforts) {
      if (typeof eff === 'string') {
        const eid = eff.trim()
        if (eid && !seenEfforts.has(eid)) {
          seenEfforts.add(eid)
          supportedReasoningEfforts.push({ id: eid })
        }
      } else if (eff && typeof eff === 'object') {
        const erec = eff as Record<string, unknown>
        const eid = String(erec.reasoningEffort ?? erec.id ?? '').trim()
        if (!eid || seenEfforts.has(eid)) continue
        seenEfforts.add(eid)
        const edesc = typeof erec.description === 'string' && erec.description.trim() ? erec.description.trim() : undefined
        const elabel = typeof erec.label === 'string' && erec.label.trim() ? erec.label.trim() : undefined
        supportedReasoningEfforts.push({
          id: eid,
          ...(elabel ? { label: elabel } : {}),
          ...(edesc ? { description: edesc } : {}),
        })
      }
    }
    const defaultReasoningEffort =
      typeof rec.defaultReasoningEffort === 'string' && rec.defaultReasoningEffort.trim()
        ? rec.defaultReasoningEffort.trim()
        : undefined
    out.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(supportedReasoningEfforts.length > 0 ? { supportedReasoningEfforts } : {}),
      ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    })
  }
  return out
}

export interface CodexResolvedExecutable {
  readonly command: string
  readonly useShell: boolean
  readonly resolvedNative: boolean
}

export interface ResolveCodexExecutableOptions {
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fileExists?: (filePath: string) => boolean
}

function getEnvInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key]
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

/**
 * On Windows, npm installs `@openai/codex` as `codex.cmd` -> `node` -> `codex.js` -> `codex.exe`.
 * Inside Electron hosts (such as DSH Desktop), `PATH` may prepend a `node.cmd` wrapper that
 * re-launches the Electron executable with `ELECTRON_RUN_AS_NODE=1`, creating a 5-process chain
 * that frequently exceeds probe timeouts on cold start.
 *
 * When possible, resolve the underlying native `codex.exe` directly and spawn it without a shell.
 */
export function resolveCodexExecutable(
  executable: string,
  options: ResolveCodexExecutableOptions = {},
): CodexResolvedExecutable {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return { command: executable, useShell: false, resolvedNative: false }
  }

  const fileExists = options.fileExists ?? existsSync
  const trimmed = executable.trim()
  const lower = trimmed.toLowerCase()

  if (lower.endsWith('.exe')) {
    return { command: trimmed, useShell: false, resolvedNative: true }
  }

  const arch = options.arch ?? process.arch
  const env = options.env ?? process.env
  const pkg = arch === 'arm64' ? '@openai/codex-win32-arm64' : '@openai/codex-win32-x64'
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'

  const hasSeparator = trimmed.includes('\\') || trimmed.includes('/')
  const isDefaultOrCmd =
    lower === 'codex' || lower === 'codex.cmd' || (hasSeparator && basename(lower) === 'codex.cmd')

  if (isDefaultOrCmd) {
    const candidateDirs: string[] = []
    const seenDirs = new Set<string>()
    const addDir = (dir: string | undefined): void => {
      if (!dir) return
      const clean = dir.trim().replace(/^"+|"+$/g, '')
      if (!clean) return
      const key = clean.toLowerCase()
      if (seenDirs.has(key)) return
      seenDirs.add(key)
      candidateDirs.push(clean)
    }

    if (hasSeparator) {
      addDir(dirname(trimmed))
    } else {
      const pathValue = getEnvInsensitive(env, 'PATH') ?? ''
      for (const entry of pathValue.split(';')) {
        addDir(entry)
      }
      const appData = getEnvInsensitive(env, 'APPDATA')
      if (appData) {
        addDir(join(appData, 'npm'))
      }
    }

    // 1. Direct native `codex.exe` on PATH (e.g. winget / scoop / cargo install)
    if (!hasSeparator) {
      for (const dir of candidateDirs) {
        const directExe = join(dir, 'codex.exe')
        if (fileExists(directExe)) {
          return { command: directExe, useShell: false, resolvedNative: true }
        }
      }
    }

    // 2. Native `codex.exe` bundled inside `@openai/codex` optional platform package next to `codex.cmd`
    const relativeBinaryPaths = [
      ['node_modules', '@openai', 'codex', 'node_modules', ...pkg.split('/'), 'vendor', triple, 'bin', 'codex.exe'],
      ['node_modules', ...pkg.split('/'), 'vendor', triple, 'bin', 'codex.exe'],
      ['node_modules', '@openai', 'codex', 'vendor', triple, 'bin', 'codex.exe'],
      ['node_modules', '@openai', 'codex', 'node_modules', ...pkg.split('/'), 'vendor', triple, 'codex', 'codex.exe'],
      ['node_modules', ...pkg.split('/'), 'vendor', triple, 'codex', 'codex.exe'],
    ]

    for (const dir of candidateDirs) {
      if (!hasSeparator && !fileExists(join(dir, 'codex.cmd'))) {
        continue
      }
      for (const rel of relativeBinaryPaths) {
        const candidate = join(dir, ...rel)
        if (fileExists(candidate)) {
          return { command: candidate, useShell: false, resolvedNative: true }
        }
      }
    }
  }

  return { command: trimmed, useShell: true, resolvedNative: false }
}

export function formatCodexProbeError(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return String(error)
  const err = error as Error & {
    killed?: boolean
    signal?: string | null
    code?: string | number | null
    stderr?: string
  }
  const parts: string[] = []
  if (err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL')) {
    parts.push(`timed out after ${timeoutMs}ms (${err.signal})`)
  }
  const msg = err.message.trim()
  if (msg) {
    parts.push(msg)
  }
  const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : ''
  if (stderr && !msg.includes(stderr)) {
    parts.push(stderr)
  }
  if (err.code !== undefined && err.code !== null && !msg.includes(String(err.code))) {
    parts.push(`code=${String(err.code)}`)
  }
  return parts.join('; ') || 'unknown error'
}

export interface CodexAdapterOptions {
  readonly executable?: string
  readonly backend?: 'app-server' | 'oar'
  readonly useCliOverrides?: boolean
  readonly materializeRoleSkillsIntoWorktree?: boolean
  readonly graceShutdownMs?: number
}

function safeCodexSkillSlug(skill: DiscoveredSkill): string {
  const dirBase = basename(skill.skillDir)
  try {
    return sanitizePathSegment(dirBase)
  } catch {
    try {
      return sanitizePathSegment(skill.name)
    } catch {
      return `skill-${createHash('sha256').update(skill.skillDir).digest('hex').slice(0, 10)}`
    }
  }
}

function buildCodexSkillInstructions(
  stableInstructions: string,
  roleSkills: readonly { readonly skill: DiscoveredSkill; readonly materializedSkillFile: string }[],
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

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
}

interface CodexLiveSession extends RuntimeSession {
  readonly proc: ChildProcess
  readonly role: LoadedRolePack
  readonly reasoningEffort?: string
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly pending: Map<number, PendingRpc>
  nextRpcId: number
  state: MemberState
  binding?: RuntimeRef
  sessionOrigin: SessionOrigin
  activeRunId?: string
  activeTurnId?: string
  finalAnswerCandidate?: string
  fallbackAnswerCandidate?: string
  readonly startedAt: string
  lastActivityAt: string
  buffer: string
  disposed: boolean
}

const CODEX_DESTRUCTIVE_CMD_PATTERNS: readonly RegExp[] = [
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
  /\bdrop\s+(?:table|database)\b/i,
]

export function evaluateCodexServerApproval(
  method: string,
  params: Readonly<Record<string, unknown>>,
  role: LoadedRolePack,
): Record<string, unknown> | undefined {
  if (method === 'mcpServer/elicitation/request') {
    const serverName = String(params.serverName ?? params.server ?? '').trim()
    const allowed =
      (serverName === 'team' || serverName === '') && role.config.capabilities.mcp.includes('team')
        ? true
        : serverName.length > 0 && role.config.capabilities.mcp.includes(serverName)
    return { action: allowed ? 'accept' : 'decline' }
  }

  if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
    return { decision: role.config.capabilities.fs === 'write' ? 'acceptForSession' : 'decline' }
  }

  if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
    const rawCmd = Array.isArray(params.command)
      ? params.command.map(String).join(' ')
      : String(params.command ?? params.parsedCmd ?? '')
    if (rawCmd && CODEX_DESTRUCTIVE_CMD_PATTERNS.some(p => p.test(rawCmd))) {
      return { decision: 'decline' }
    }
    const unrestricted = role.config.runtime.options?.codex?.sandbox === 'danger-full-access'
    const allowShell =
      role.config.capabilities.shell === 'full' ||
      (unrestricted && role.config.capabilities.shell !== 'none')
    return { decision: allowShell ? 'acceptForSession' : 'decline' }
  }

  if (method === 'item/permissions/requestApproval') {
    return {
      permissions: role.config.capabilities.fs === 'write' ? (params.permissions ?? {}) : {},
    }
  }

  return undefined
}

function spawnCodexProcess(
  executable: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): ChildProcess {
  const resolved = resolveCodexExecutable(executable)
  if (resolved.useShell && process.platform === 'win32') {
    const quoted = [resolved.command, ...args]
      .map(a => (/\s|"/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a))
      .join(' ')
    return spawn(quoted, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env },
    })
  }
  return spawn(resolved.command, [...args], {
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...env },
  })
}

async function terminateProcessTree(proc: ChildProcess, graceMs: number): Promise<void> {
  if (proc.exitCode !== null || proc.killed) return
  try {
    proc.stdin?.end()
  } catch {
    // ignore
  }
  await new Promise<void>(resolveWait => {
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && proc.pid) {
          spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true })
        } else {
          proc.kill('SIGKILL')
        }
      } catch {
        // ignore
      }
      resolveWait()
    }, graceMs)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolveWait()
    })
    try {
      proc.kill('SIGTERM')
    } catch {
      // ignore
    }
  })
}

export class CodexRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'codex' as const
  private readonly sessions = new Map<string, CodexLiveSession>()
  private readonly executable: string
  private readonly backend: 'app-server' | 'oar'
  private readonly useCliOverrides: boolean
  private readonly materializeRoleSkillsIntoWorktree: boolean
  private readonly graceShutdownMs: number

  constructor(options: CodexAdapterOptions = {}) {
    this.executable = options.executable ?? 'codex'
    this.backend = options.backend ?? 'app-server'
    this.useCliOverrides = options.useCliOverrides ?? true
    this.materializeRoleSkillsIntoWorktree = options.materializeRoleSkillsIntoWorktree ?? true
    this.graceShutdownMs = options.graceShutdownMs ?? 3_000
  }

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const exe = profile?.executable ?? this.executable
    const resolved = resolveCodexExecutable(exe)
    const checkedAt = new Date().toISOString()
    try {
      const { stdout } = await execFileAsync(resolved.command, ['--version'], {
        shell: resolved.useShell,
        windowsHide: true,
        timeout: CODEX_PROBE_TIMEOUT_MS,
      })
      const version = stdout.trim()
      return {
        runtime: 'codex',
        available: true,
        version,
        authenticated: true,
        executable: resolved.command,
        mode: this.backend,
        capabilities: ['persistent-thread', 'thread-resume', 'turn-steer', 'cli-config-override', 'mcp-stdio'],
        checkedAt,
      }
    } catch (error) {
      return {
        runtime: 'codex',
        available: false,
        executable: resolved.command,
        mode: this.backend,
        capabilities: [],
        guidance: `Codex CLI ("${exe}") unavailable: ${formatCodexProbeError(error, CODEX_PROBE_TIMEOUT_MS)}. Install @openai/codex and run "codex login".`,
        checkedAt,
      }
    }
  }

  async listModels(profile?: RuntimeProfile): Promise<RuntimeModelInfo[]> {
    const exe = profile?.executable ?? this.executable
    const env = await resolveExternalRuntimeEnv(process.env)
    const proc = spawnCodexProcess(exe, ['app-server', '--stdio'], process.cwd(), env)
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
          finish(new Error(`Codex model/list timed out after ${CODEX_MODEL_LIST_TIMEOUT_MS}ms`))
        }, CODEX_MODEL_LIST_TIMEOUT_MS)

        proc.on('error', err => finish(err))
        proc.on('exit', code => {
          if (!settled) {
            finish(new Error(`Codex app-server exited before model/list completed (code=${code ?? 'null'})${stderr ? `: ${stderr.trim()}` : ''}`))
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
                id?: number
                result?: unknown
                error?: { message?: string }
              }
              if (msg.id === 1) {
                if (msg.error) {
                  finish(new Error(msg.error.message ?? 'Codex initialize failed'))
                  return
                }
                proc.stdin?.write(
                  `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model/list', params: {} })}\n`,
                )
              } else if (msg.id === 2) {
                if (msg.error) {
                  finish(new Error(msg.error.message ?? 'Codex model/list failed'))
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
            params: { clientInfo: { name: 'dsh-team-buddy', version: '0.1.0' } },
          })}\n`,
        )
      })
      return parseCodexModelListResponse(result)
    } finally {
      await terminateProcessTree(proc, 1000)
    }
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const codexDir = join(req.runtimeDir, 'codex')
    await mkdir(codexDir, { recursive: true })

    const safeMember = memberDirName(req.member.id)
    const sandbox: CodexSandboxMode =
      req.role.config.runtime.options?.codex?.sandbox ??
      (req.role.config.capabilities.fs === 'write' ? 'workspace-write' : 'read-only')
    const approvalPolicy: CodexApprovalPolicy = req.role.config.runtime.options?.codex?.approvalPolicy ?? 'never'

    const mcpServers = buildCodexMcpServersMap(req.role.mcp, req.bridge)
    const cliOverrides = buildCodexCliOverrides(mcpServers)

    // Materialize role-specific skills into `<worktree>/.agents/skills/tb-<member>-<skill>/`
    // so Codex CLI natively discovers them while `.git/info/exclude` keeps git completely clean.
    const roleOnlySkills = req.role.skills.filter(s => s.source !== 'workspace')
    const managedWorktreePaths: string[] = []
    const materializedSkillRefs: Array<{ readonly skill: DiscoveredSkill; readonly materializedSkillFile: string }> = []

    if (this.materializeRoleSkillsIntoWorktree && roleOnlySkills.length > 0) {
      const skillsTargetRoot = join(req.worktreePath, '.agents', 'skills')
      await mkdir(skillsTargetRoot, { recursive: true })
      const memberPrefix = `tb-${safeMember}-`
      const activeTargetNames = new Set<string>()

      for (const skill of roleOnlySkills) {
        const targetName = `${memberPrefix}${safeCodexSkillSlug(skill)}`
        activeTargetNames.add(targetName)
        const destDir = join(skillsTargetRoot, targetName)
        await rm(destDir, { recursive: true, force: true })
        await cp(skill.skillDir, destDir, { recursive: true, force: true })
        managedWorktreePaths.push(`.agents/skills/${targetName}/`)
        materializedSkillRefs.push({
          skill,
          materializedSkillFile: join(destDir, 'SKILL.md'),
        })
      }

      // Clean up any stale managed skill folders left over from previous role versions for this member.
      try {
        const existingEntries = await readdir(skillsTargetRoot, { withFileTypes: true })
        for (const entry of existingEntries) {
          if (entry.isDirectory() && entry.name.startsWith(memberPrefix) && !activeTargetNames.has(entry.name)) {
            await rm(join(skillsTargetRoot, entry.name), { recursive: true, force: true })
          }
        }
      } catch {
        // non-fatal cleanup
      }
    } else if (this.materializeRoleSkillsIntoWorktree) {
      // Role currently has zero role-specific skills: clean up any previously materialized ones for this member.
      const skillsTargetRoot = join(req.worktreePath, '.agents', 'skills')
      try {
        if ((await stat(skillsTargetRoot)).isDirectory()) {
          const memberPrefix = `tb-${safeMember}-`
          const existingEntries = await readdir(skillsTargetRoot, { withFileTypes: true })
          for (const entry of existingEntries) {
            if (entry.isDirectory() && entry.name.startsWith(memberPrefix)) {
              await rm(join(skillsTargetRoot, entry.name), { recursive: true, force: true })
            }
          }
        }
      } catch {
        // ignore if `.agents/skills` does not exist
      }
    } else {
      for (const skill of roleOnlySkills) {
        materializedSkillRefs.push({ skill, materializedSkillFile: skill.skillFile })
      }
    }

    const effectiveInstructions = buildCodexSkillInstructions(req.stableInstructions, materializedSkillRefs)

    const preview = [
      `# Materialized Codex Runtime (${this.backend})`,
      `# Source packHash: ${req.role.packHash}`,
      `cwd = ${JSON.stringify(req.worktreePath)}`,
      `sandbox = ${JSON.stringify(sandbox)}`,
      `approvalPolicy = ${JSON.stringify(approvalPolicy)}`,
      `model = ${JSON.stringify(req.member.modelOverride ?? req.role.config.runtime.model?.codex ?? '')}`,
      ...(req.member.reasoningEffort ? [`reasoning_effort = ${JSON.stringify(req.member.reasoningEffort)}`] : []),
      `role_skills = ${JSON.stringify(managedWorktreePaths)}`,
      `cli_overrides = ${JSON.stringify(cliOverrides)}`,
    ].join('\n')

    await writeFile(join(codexDir, 'materialized.meta.json'), JSON.stringify({
      packHash: req.role.packHash,
      sandbox,
      approvalPolicy,
      worktreePath: req.worktreePath,
      mcpNames: Object.keys(mcpServers),
      managedWorktreePaths,
    }, null, 2), 'utf8')

    return {
      runtime: 'codex',
      packHash: req.role.packHash,
      runtimeDir: codexDir,
      configPreview: preview,
      managedWorktreePaths,
      metadata: {
        sandbox,
        approvalPolicy,
        worktreePath: req.worktreePath,
        stableInstructions: effectiveInstructions,
        mcpServers,
        cliOverrides,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const meta = req.materialized.metadata
    const worktreePath = String(meta.worktreePath ?? req.team.workspacePath)
    const sandbox = (meta.sandbox as CodexSandboxMode | undefined) ?? 'read-only'
    const approvalPolicy = (meta.approvalPolicy as CodexApprovalPolicy | undefined) ?? 'never'
    const stableInstructions = String(meta.stableInstructions ?? req.role.charterContent)
    const mcpServers = buildCodexMcpServersMap(req.role.mcp, req.bridge)
    const cliOverrides = this.useCliOverrides ? buildCodexCliOverrides(mcpServers) : []
    const model = req.member.modelOverride || req.role.config.runtime.model?.codex || undefined

    const args = [
      'app-server',
      '--stdio',
      ...(sandbox === 'danger-full-access' ? ['-c', 'sandbox_mode="danger-full-access"'] : []),
      ...cliOverrides,
    ]
    const env = await resolveExternalRuntimeEnv(process.env)
    const proc = spawnCodexProcess(this.executable, args, worktreePath, env)
    const now = new Date().toISOString()

    const session: CodexLiveSession = {
      id: `codex-${randomUUID()}`,
      runtime: 'codex',
      memberId: req.member.id,
      proc,
      role: req.role,
      ...(req.member.reasoningEffort?.trim() ? { reasoningEffort: req.member.reasoningEffort.trim() } : {}),
      queue: new AsyncEventQueue<RuntimeEvent>(),
      pending: new Map(),
      nextRpcId: 1,
      state: 'idle',
      ...(req.resumeBinding ? { binding: req.resumeBinding } : {}),
      sessionOrigin: 'fresh',
      startedAt: now,
      lastActivityAt: now,
      buffer: '',
      disposed: false,
    }

    this.attachProcessListeners(session)
    this.sessions.set(session.id, session)

    // 1. JSON-RPC initialize handshake
    await this.rpcCall(session, 'initialize', {
      clientInfo: { name: 'dsh-team-buddy', version: '0.1.0' },
      capabilities: {},
    })
    this.rpcNotify(session, 'initialized', {})

    // 2. Start or resume persistent thread (never passing `input`/`effort` to thread/resume)
    const startFreshThread = async (origin: 'fresh' | 'fallback_fresh'): Promise<void> => {
      const started = (await this.rpcCall(session, 'thread/start', {
        cwd: worktreePath,
        developerInstructions: stableInstructions,
        ...(model ? { model } : {}),
        approvalPolicy,
        sandbox,
        ephemeral: false,
        config: { mcp_servers: mcpServers },
      })) as CodexThreadStartResponse
      session.binding = {
        runtime: 'codex',
        threadId: started.thread.id,
        ...(started.thread.path ? { nativeStorage: started.thread.path } : {}),
      }
      session.sessionOrigin = origin
    }

    if (req.resumeBinding?.threadId) {
      try {
        const resumed = (await this.rpcCall(session, 'thread/resume', {
          threadId: req.resumeBinding.threadId,
          cwd: worktreePath,
          developerInstructions: stableInstructions,
          ...(model ? { model } : {}),
          approvalPolicy,
          sandbox,
          config: { mcp_servers: mcpServers },
          excludeTurns: true,
        })) as CodexThreadStartResponse
        const threadId = resumed?.thread?.id ?? req.resumeBinding.threadId
        session.binding = {
          runtime: 'codex',
          threadId,
          ...(resumed?.thread?.path ? { nativeStorage: resumed.thread.path } : {}),
        }
        session.sessionOrigin = 'resumed'
      } catch {
        // Fallback to a fresh Codex thread when the prior rollout/thread cannot be resumed.
        await startFreshThread('fallback_fresh')
      }
    } else {
      await startFreshThread('fresh')
    }

    if (session.binding) {
      session.queue.push({ type: 'binding', runtimeRef: session.binding })
    }
    session.queue.push({ type: 'status', state: 'idle' })
    return session
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    const live = this.requireLive(session.id)
    const threadId = live.binding?.threadId
    if (!threadId) {
      throw new Error('Codex session has no bound threadId')
    }

    live.lastActivityAt = new Date().toISOString()
    live.activeRunId = batch.runId
    live.finalAnswerCandidate = undefined
    live.fallbackAnswerCandidate = undefined

    if (mode === 'steer' && live.activeTurnId) {
      await this.rpcCall(live, 'turn/steer', {
        threadId,
        expectedTurnId: live.activeTurnId,
        input: [{ type: 'text', text: batch.prompt }],
      })
      return { deliveryId: batch.deliveryId, accepted: true, mode: 'steer', nativeTurnId: live.activeTurnId }
    }

    live.state = 'running'
    live.queue.push({ type: 'status', state: 'running' })
    const res = (await this.rpcCall(live, 'turn/start', {
      threadId,
      input: [{ type: 'text', text: batch.prompt }],
      ...(live.reasoningEffort ? { effort: live.reasoningEffort } : {}),
    })) as CodexTurnStartResponse
    const nativeTurnId = res?.turn?.id ?? res?.turnId
    if (nativeTurnId) live.activeTurnId = nativeTurnId
    return {
      deliveryId: batch.deliveryId,
      accepted: true,
      mode: 'queue',
      ...(nativeTurnId ? { nativeTurnId } : {}),
    }
  }

  async cancel(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live || !live.binding?.threadId) return
    try {
      await this.rpcCall(live, 'turn/interrupt', {
        threadId: live.binding.threadId,
        ...(live.activeTurnId ? { turnId: live.activeTurnId } : {}),
      })
    } catch {
      await terminateProcessTree(live.proc, this.graceShutdownMs)
    }
  }

  async dispose(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    live.disposed = true
    this.sessions.delete(session.id)
    for (const p of live.pending.values()) {
      p.reject(new Error('Codex session disposed'))
    }
    live.pending.clear()
    await terminateProcessTree(live.proc, this.graceShutdownMs)
    live.queue.close()
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'codex',
      sessionId: live.id,
      state: live.state,
      ...(live.binding ? { binding: live.binding } : {}),
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): CodexLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown Codex session: ${sessionId}`)
    return live
  }

  private attachProcessListeners(session: CodexLiveSession): void {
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
        new Error(`codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`),
        'transport',
      )
      for (const p of session.pending.values()) p.reject(new Error(err.message))
      session.pending.clear()
      session.state = 'error'
      session.queue.push({ type: 'error', error: err })
      session.queue.close()
    })
  }

  private handleIncomingLine(session: CodexLiveSession, line: string): void {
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
        pending.reject(new Error(errObj.message ?? 'Codex JSON-RPC error'))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    const method = typeof msg.method === 'string' ? msg.method : ''
    const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
    session.lastActivityAt = new Date().toISOString()

    // Handle server-initiated approval/elicitation RPC requests (messages with both `id` and `method`).
    if ((typeof msg.id === 'number' || typeof msg.id === 'string') && method) {
      const result = evaluateCodexServerApproval(method, params, session.role)
      if (result !== undefined) {
        this.sendRpcResult(session, msg.id, result)
      }
      return
    }

    switch (method) {
      case 'turn/started': {
        const turn = params.turn as { id?: string } | undefined
        if (turn?.id) session.activeTurnId = turn.id
        session.state = 'running'
        session.queue.push({ type: 'status', state: 'running' })
        break
      }
      case 'item/started': {
        const item = params.item as {
          id?: string
          type?: string
          name?: string
          tool?: string
          server?: string
          command?: string
        } | undefined
        if (item && item.type && item.type !== 'agentMessage') {
          const toolLabel =
            item.tool
              ? item.server
                ? `${item.server}.${item.tool}`
                : item.tool
              : item.name ?? item.type
          session.queue.push({
            type: 'tool.call',
            id: item.id ?? randomUUID(),
            name: toolLabel,
            inputDigest: item.command ? item.command.slice(0, 240) : item.type,
          })
        }
        break
      }
      case 'item/completed': {
        const item = params.item as {
          id?: string
          type?: string
          phase?: string | null
          text?: string
          status?: string
          tool?: string
          error?: { message?: string } | string
        } | undefined
        if (!item) break
        if (item.type === 'agentMessage' && typeof item.text === 'string') {
          if (item.phase === 'final_answer') {
            session.finalAnswerCandidate = item.text
          } else if (item.phase === null || item.phase === undefined) {
            session.fallbackAnswerCandidate = item.text
          }
        } else if (item.type) {
          const errMsg =
            typeof item.error === 'string'
              ? item.error
              : item.error && typeof item.error === 'object' && typeof item.error.message === 'string'
                ? item.error.message
                : ''
          const summaryBase = item.tool ? `${item.type}:${item.tool}` : item.type
          session.queue.push({
            type: 'tool.result',
            id: item.id ?? randomUUID(),
            ok: item.status !== 'failed',
            summary: errMsg ? `${summaryBase} (${errMsg.slice(0, 200)})` : summaryBase,
          })
        }
        break
      }
      case 'thread/tokenUsage/updated': {
        const usage = params.tokenUsage as { inputTokens?: number; outputTokens?: number } | undefined
        if (usage) {
          session.queue.push({
            type: 'usage',
            ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
            ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
          })
        }
        break
      }
      case 'turn/completed': {
        const finalText = session.finalAnswerCandidate ?? session.fallbackAnswerCandidate ?? ''
        session.activeTurnId = undefined
        session.activeRunId = undefined
        session.state = 'idle'
        session.queue.push({ type: 'message.final', text: finalText })
        session.queue.push({ type: 'status', state: 'idle' })
        break
      }
      default:
        break
    }
  }

  private rpcCall(session: CodexLiveSession, method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = session.nextRpcId++
    return new Promise((resolveCall, rejectCall) => {
      session.pending.set(id, { resolve: resolveCall, reject: rejectCall })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      session.proc.stdin?.write(`${payload}\n`, err => {
        if (err) {
          session.pending.delete(id)
          rejectCall(err)
        }
      })
    })
  }

  private rpcNotify(session: CodexLiveSession, method: string, params: Record<string, unknown>): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params })
    session.proc.stdin?.write(`${payload}\n`)
  }

  private sendRpcResult(session: CodexLiveSession, id: string | number, result: unknown): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', id, result })
    session.proc.stdin?.write(`${payload}\n`)
  }
}
