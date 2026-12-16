/**
 * DSH 0.2.2-rc.5 Native Session RuntimeAdapter.
 *
 * Design guarantees:
 * - Dynamic preset `tb-<member-dir>` is registered in the isolated `agentPresets`
 *   registry ONLY after Loader settle (never inside Host `[Service.init]`, avoiding
 *   `loader.await()` deadlock).
 * - Skills isolation lives inside each preset's nested `isolate: { skills: true }` group.
 * - Uses native `tb_*` tools ONLY — NEVER mounts `team-bridge` MCP for DSH members.
 * - Enforces dual-layer `tools.restrict({ allow })` + `tools.guard()` + `agent/pre-step`
 *   blocking DSH 0.2.2-rc.5 built-in `@deepseek-ai/dsh-tool-agent-team` tools (`team_task_*`).
 * - Obeys DSH Session Format V4 closed `MessageSource` rules (plain user messages).
 */

import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import YAML from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  classifyRuntimeError,
  DSH_COMPAT_RANGE,
  DSH_CONFLICTING_TEAM_TOOLS,
  DSH_FS_READ_TOOLS,
  DSH_FS_WRITE_TOOLS,
  DSH_SHELL_TOOLS,
  DSH_SKILL_TOOLS,
  DSH_WEB_TOOLS,
  memberDirName,
  PLUGIN_PACKAGE_NAME,
  RESERVED_MCP_TEAM_NAME,
  TB_TOOL_NAMES,
  type LoadedRolePack,
  type MemberState,
  type RuntimeEvent,
  type RuntimeModelInfo,
  type RuntimeProbeResult,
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
import { mountMemberSkillRoots, type MemberSkillMountHandle } from './member-skills.js'

export interface DshAdapterDeps {
  readonly ctx?: Context
  readonly dshVersion?: string
  readonly onSessionBound?: (memberId: string, sessionId: string) => void
}

function getCordisService<T>(ctx: Context | undefined, name: string): T | undefined {
  if (!ctx) return undefined
  const anyCtx = ctx as unknown as { get?: (k: string, strict?: boolean) => unknown } & Record<string, unknown>
  if (typeof anyCtx.get === 'function') {
    try {
      const val = anyCtx.get(name, false)
      if (val !== undefined) return val as T
    } catch {
      // fall through to direct property access for plain test mocks
    }
  }
  try {
    return anyCtx[name] as T | undefined
  } catch {
    return undefined
  }
}

/**
 * Compute exact DSH tool allow-list for a RolePack.
 * `@deepseek-ai/dsh-tool-fs` is a single plugin, so read-only vs write access is enforced
 * by allow-listing exact tool names via `tools.restrict()` + `tools.guard()`.
 */
export function computeDshAllowedTools(role: LoadedRolePack): string[] {
  const allow = new Set<string>()

  if (role.config.capabilities.mcp.includes(RESERVED_MCP_TEAM_NAME)) {
    for (const tb of TB_TOOL_NAMES) allow.add(tb)
  }

  for (const s of DSH_SKILL_TOOLS) allow.add(s)

  if (role.config.capabilities.fs === 'read' || role.config.capabilities.fs === 'write') {
    for (const t of DSH_FS_READ_TOOLS) allow.add(t)
  }
  if (role.config.capabilities.fs === 'write') {
    for (const t of DSH_FS_WRITE_TOOLS) allow.add(t)
  }
  if (role.config.capabilities.shell !== 'none') {
    for (const t of DSH_SHELL_TOOLS) allow.add(t)
  }
  if (role.config.capabilities.network) {
    for (const t of DSH_WEB_TOOLS) allow.add(t)
  }

  // Never allow conflicting host-plane DSH team tools.
  for (const forbidden of DSH_CONFLICTING_TEAM_TOOLS) {
    allow.delete(forbidden)
  }

  return [...allow].sort()
}

export function buildDshMemberPreset(req: MaterializeRequest): PresetDefinition {
  const safeMember = memberDirName(req.member.id)
  const presetId = `tb-${safeMember}`
  const isWin = process.platform === 'win32'

  const externalMcps = req.role.config.capabilities.mcp
    .filter(name => name !== RESERVED_MCP_TEAM_NAME)
    .map(name => ({ name, cfg: req.role.mcp.mcpServers[name] }))
    .filter((entry): entry is { name: string; cfg: NonNullable<typeof entry.cfg> } => entry.cfg !== undefined)

  const plugins: PresetDefinition['plugins'] = [
    {
      id: 'persona',
      name: '@deepseek-ai/dsh-persona',
      config: { prefix: req.stableInstructions },
    },
    {
      id: 'tool-presentation',
      name: '@deepseek-ai/dsh-agent-tool-presentation',
      config: { mode: 'native' },
    },
    {
      id: 'agent-instructions',
      name: '@deepseek-ai/dsh-agent-instructions',
      config: { maxBytes: 65536 },
    },
    {
      id: 'tool-fs',
      name: '@deepseek-ai/dsh-tool-fs',
      config: { applyPatch: false },
    },
    {
      id: 'tool-fs-search',
      name: '@deepseek-ai/dsh-tool-fs-search',
      config: { sampleOverCapGlobResults: false },
    },
    ...(req.role.config.capabilities.shell !== 'none'
      ? [
          {
            id: isWin ? 'tool-pwsh' : 'tool-bash',
            name: isWin ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash',
          },
          {
            id: 'tool-jobs',
            name: '@deepseek-ai/dsh-tool-jobs',
          },
        ]
      : []),
    ...(req.role.config.capabilities.network
      ? [
          {
            id: 'tool-web',
            name: '@deepseek-ai/dsh-tool-web',
            config: { fetch: true, searchTimeoutMs: 60000 },
          },
        ]
      : []),
    // Nested isolated skills group (never isolated on outer Host group).
    {
      id: 'skills',
      name: 'cordis:group',
      group: true,
      isolate: { skills: true },
      config: [
        { id: 'skill-registry', name: '@deepseek-ai/dsh-skill' },
        { id: 'member-skills', name: `${PLUGIN_PACKAGE_NAME}/member-skills` },
        { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
      ],
    },
    {
      id: 'member-context',
      name: `${PLUGIN_PACKAGE_NAME}/member-context`,
      config: {
        memberId: req.member.id,
        handle: req.member.handle,
        roleId: req.role.id,
        privateDir: req.memberRootDir,
      },
    },
    // Native `tb_*` tools ONLY (never mounts `team-bridge` MCP for DSH members).
    ...(req.role.config.capabilities.mcp.includes(RESERVED_MCP_TEAM_NAME)
      ? [
          {
            id: 'team-buddy-tools',
            name: `${PLUGIN_PACKAGE_NAME}/tools`,
            config: { only: [...TB_TOOL_NAMES] },
          },
        ]
      : []),
    // External role MCP servers defined in `mcp.json`.
    ...externalMcps.map(({ name, cfg }) => ({
      id: `mcp-${name}`,
      name: '@deepseek-ai/dsh-mcp-client',
      config: {
        serverName: `tb-${safeMember}-${name}`,
        failOnStartupError: false,
        ...(cfg.transport === 'stdio'
          ? { transport: 'stdio', command: cfg.command, args: cfg.args ?? [], env: cfg.env ?? {} }
          : { transport: 'streamable-http', url: cfg.url, headers: cfg.headers ?? {} }),
      },
    })),
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
  ]

  return {
    id: presetId,
    name: `${req.role.config.name} (@${req.member.handle})`,
    description: req.role.config.description,
    plugins,
  }
}

interface DshLiveSession extends RuntimeSession {
  readonly handle: AgentHandle
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly skillMount?: MemberSkillMountHandle
  readonly cleanupListeners: Array<() => void>
  state: MemberState
  binding: RuntimeRef
  sessionOrigin: SessionOrigin
  activeRunId?: string
  readonly startedAt: string
  lastActivityAt: string
}

export class DshRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'dsh' as const
  private readonly sessions = new Map<string, DshLiveSession>()
  private readonly presetDisposers = new Map<string, () => Promise<void>>()

  constructor(private readonly deps: DshAdapterDeps = {}) {}

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const version = profile?.dshVersion ?? this.deps.dshVersion ?? '0.2.2-rc.5'
    const hasCtx = this.deps.ctx !== undefined
    return {
      runtime: 'dsh',
      available: true,
      version,
      authenticated: true,
      mode: hasCtx ? 'native-session' : 'standalone-stub',
      capabilities: [
        'native-session',
        'dynamic-preset',
        'isolated-skills',
        'native-tb-tools',
        'tools-restrict-guard',
        'native-ui-open',
      ],
      ...(hasCtx ? {} : { guidance: `Running outside live DSH Host context (target ${DSH_COMPAT_RANGE}).` }),
      checkedAt: new Date().toISOString(),
    }
  }

  async listModels(): Promise<RuntimeModelInfo[]> {
    const llm = getCordisService<{
      listProviders?: () => ReadonlyArray<{ readonly id: string; readonly name?: string }>
      listModels?: (provider: string) => Promise<
        ReadonlyArray<{
          readonly provider?: string
          readonly id: string
          readonly name?: string
          readonly description?: string
        }>
      >
    }>(this.deps.ctx, 'llm')
    if (!llm?.listProviders || !llm.listModels) return []

    const providers = llm.listProviders()
    if (providers.length === 0) return []
    const defaultModelSvc = getCordisService<{
      currentSelection?: () => { readonly provider?: string; readonly model?: string } | undefined
    }>(this.deps.ctx, 'agentDefaultModel')
    let defaultSel: { readonly provider?: string; readonly model?: string } | undefined
    try {
      defaultSel = defaultModelSvc?.currentSelection?.()
    } catch {
      defaultSel = undefined
    }

    const perProvider = await Promise.allSettled(
      providers.map(async provider => {
        const list = await llm.listModels!(provider.id)
        return { provider, list }
      }),
    )

    const out: RuntimeModelInfo[] = []
    const seen = new Set<string>()
    for (const settled of perProvider) {
      if (settled.status !== 'fulfilled') continue
      const { provider, list } = settled.value
      const providerDisplay = provider.name?.trim() || provider.id
      for (const m of list) {
        if (!m?.id) continue
        const fullId = `${provider.id}/${m.id}`
        if (seen.has(fullId)) continue
        seen.add(fullId)
        const baseName = m.name?.trim() || m.id
        const label = providers.length > 1 ? `${baseName} (${providerDisplay})` : baseName
        const isDefault =
          defaultSel?.provider === provider.id && defaultSel?.model === m.id
        out.push({
          id: fullId,
          label,
          provider: provider.id,
          modelId: m.id,
          ...(m.description ? { description: m.description } : {}),
          ...(isDefault ? { isDefault: true } : {}),
        })
      }
    }
    return out
  }

  private async resolveDshModelSelection(
    rawOverride: string,
  ): Promise<{ readonly provider: string; readonly model: string } | undefined> {
    const trimmed = rawOverride.trim()
    if (!trimmed) return undefined
    const slashIdx = trimmed.indexOf('/')
    if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
      return {
        provider: trimmed.slice(0, slashIdx).trim(),
        model: trimmed.slice(slashIdx + 1).trim(),
      }
    }
    const discovered = await this.listModels()
    const matched = discovered.find(m => m.modelId === trimmed || m.id === trimmed)
    if (matched?.provider && matched.modelId) {
      return { provider: matched.provider, model: matched.modelId }
    }
    const defaultModelSvc = getCordisService<{
      currentSelection?: () => { readonly provider?: string; readonly model?: string } | undefined
    }>(this.deps.ctx, 'agentDefaultModel')
    const defaultProvider = defaultModelSvc?.currentSelection?.()?.provider
    if (defaultProvider) {
      return { provider: defaultProvider, model: trimmed }
    }
    return undefined
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const dshDir = join(req.runtimeDir, 'dsh')
    await mkdir(dshDir, { recursive: true })
    const preset = buildDshMemberPreset(req)
    const allowedTools = computeDshAllowedTools(req.role)
    const skillDirs = [
      ...new Set([
        ...(req.role.config.skills.inheritWorkspaceSkills ? [join(req.team.workspacePath, '.agents', 'skills')] : []),
        ...req.role.config.skills.roots.map(r => join(req.role.packPath, r)),
        join(req.role.packPath, 'skills'),
        join(req.memberRootDir, '.agents', 'skills'),
      ]),
    ]

    const preview = YAML.stringify({
      presetId: preset.id,
      allowedTools,
      skillDirs,
      plugins: preset.plugins,
    })

    await writeFile(join(dshDir, 'preset-preview.yaml'), preview, 'utf8')

    return {
      runtime: 'dsh',
      packHash: req.role.packHash,
      runtimeDir: dshDir,
      configPreview: preview,
      managedWorktreePaths: [],
      metadata: {
        preset,
        allowedTools,
        skillDirs,
        worktreePath: req.worktreePath,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const ctx = this.deps.ctx
    if (!ctx) {
      throw new Error('DshRuntimeAdapter requires a live DSH Host Cordis Context to start native sessions')
    }

    const preset = req.materialized.metadata.preset as PresetDefinition
    const allowedTools = (req.materialized.metadata.allowedTools as string[]) ?? computeDshAllowedTools(req.role)
    const skillDirs = (req.materialized.metadata.skillDirs as string[]) ?? []
    const worktreePath = String(req.materialized.metadata.worktreePath ?? req.team.workspacePath)

    // Replace existing preset definition for this member cleanly.
    const existingDisposer = this.presetDisposers.get(preset.id)
    if (existingDisposer) {
      this.presetDisposers.delete(preset.id)
      await existingDisposer()
    }
    const disposePreset = await ctx.agentPresets.register(preset)
    this.presetDisposers.set(preset.id, disposePreset)

    const sessionId = (req.resumeBinding?.sessionId ?? `tb-session-${randomUUID()}`) as SessionId
    const queue = new AsyncEventQueue<RuntimeEvent>()
    const allowSet = new Set(allowedTools)
    const sandboxMode =
      req.role.config.capabilities.shell === 'full'
        ? 'danger-full-access'
        : req.role.config.capabilities.fs === 'write'
          ? 'workspace-write'
          : 'read-only'

    const setup = async (agentCtx: Context, agent: Agent) => {
      await ctx.agentPresets.mount(agentCtx, preset.id)

      // Dual-layer tool enforcement: restrict inherited Host tools + execution guard.
      const scope = scopeOf(agentCtx)
      const inherited = scope ? ctx.tools.schemas(scope).map(s => s.name) : []
      const effectiveAllow = allowedTools.filter(name => inherited.includes(name))
      if (effectiveAllow.length > 0) {
        agentCtx.tools.restrict({ allow: effectiveAllow })
      }
      agentCtx.tools.guard(execution => {
        if (scope && execution.agent !== scope) return undefined
        if (DSH_CONFLICTING_TEAM_TOOLS.has(execution.name)) {
          return `Tool "${execution.name}" is blocked for Team Buddy members; use tb_* tools instead.`
        }
        if (!allowSet.has(execution.name) && !execution.name.startsWith(`tb-${memberDirName(req.member.id)}-`)) {
          return `Tool "${execution.name}" is not allowed by RolePack "${req.role.id}".`
        }
        return undefined
      })

      return {
        commit: () => {
          setSandboxMode(agent.session, sandboxMode)
        },
      }
    }

    let handle: AgentHandle
    let sessionOrigin: SessionOrigin
    if (req.resumeBinding?.sessionId) {
      try {
        handle = await ctx.agents.resume({ resumeSessionId: sessionId, setup })
        sessionOrigin = 'resumed'
      } catch {
        // Fallback to a fresh DSH native session if the prior session cannot be resumed.
        const fallbackSessionId = `tb-session-${randomUUID()}` as SessionId
        handle = await ctx.agents.create({
          sessionId: fallbackSessionId,
          meta: { cwd: worktreePath, agentPreset: preset.id },
          setup,
        })
        sessionOrigin = 'fallback_fresh'
      }
    } else {
      handle = await ctx.agents.create({
        sessionId,
        meta: { cwd: worktreePath, agentPreset: preset.id },
        setup,
      })
      sessionOrigin = 'fresh'
    }

    const skillMount = mountMemberSkillRoots(handle.agent.ctx, ctx.agentPresets, { skillDirs })

    const rawModelOverride = (req.member.modelOverride || req.role.config.runtime.model?.dsh || '').trim()
    if (rawModelOverride) {
      try {
        const selection = await this.resolveDshModelSelection(rawModelOverride)
        const modelController = (
          handle.agent as unknown as {
            model?: { select?: (sel: { readonly provider: string; readonly model: string }) => void }
          }
        ).model
        if (selection && typeof modelController?.select === 'function') {
          modelController.select(selection)
        }
      } catch {
        // Non-fatal: fall back to DSH default model if override cannot be resolved.
      }
    }

    const now = new Date().toISOString()
    const binding: RuntimeRef = { runtime: 'dsh', sessionId: handle.agent.id, presetId: preset.id }

    const cleanupListeners: Array<() => void> = []
    const live: DshLiveSession = {
      id: `dsh-${randomUUID()}`,
      runtime: 'dsh',
      memberId: req.member.id,
      handle,
      queue,
      ...(skillMount ? { skillMount } : {}),
      cleanupListeners,
      state: 'idle',
      binding,
      sessionOrigin,
      startedAt: now,
      lastActivityAt: now,
    }

    cleanupListeners.push(
      ctx.on('agent/status', (payload: { agent: Agent; status: string }) => {
        if (payload.agent !== handle.agent) return
        live.lastActivityAt = new Date().toISOString()
        const nextState: MemberState = payload.status === 'running' ? 'running' : 'idle'
        live.state = nextState
        queue.push({ type: 'status', state: nextState })
        if (nextState === 'idle') {
          live.activeRunId = undefined
          queue.push({ type: 'message.final', text: '' })
        }
      }),
      ctx.on('agent/error', (payload: { agent: Agent; error: unknown }) => {
        if (payload.agent !== handle.agent) return
        live.state = 'error'
        live.activeRunId = undefined
        queue.push({ type: 'error', error: classifyRuntimeError(payload.error, 'internal') })
      }),
    )

    this.sessions.set(live.id, live)
    this.deps.onSessionBound?.(req.member.id, handle.agent.id)
    queue.push({ type: 'binding', runtimeRef: binding })
    queue.push({ type: 'status', state: 'idle' })
    return live
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    const live = this.requireLive(session.id)
    live.activeRunId = batch.runId
    live.lastActivityAt = new Date().toISOString()
    live.state = 'running'
    live.queue.push({ type: 'status', state: 'running' })

    // Obey DSH Session Format V4 closed MessageSource rules: admitted `{ kind: 'user' }` source only.
    const msg = createUserMessage({
      content: [{ type: 'text', text: batch.prompt }],
      source: { kind: 'user' },
    })
    live.handle.agent.steer(msg)
    return { deliveryId: batch.deliveryId, accepted: true, mode }
  }

  async cancel(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    const agent = live.handle.agent as Agent & { abort?: () => void; stop?: () => Promise<void> }
    if (typeof agent.abort === 'function') {
      agent.abort()
    } else if (typeof agent.stop === 'function') {
      await agent.stop()
    }
  }

  async dispose(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    this.sessions.delete(session.id)
    for (const off of live.cleanupListeners.splice(0)) off()
    live.skillMount?.dispose()
    await live.handle.dispose()
    live.queue.close()
  }

  async disposeAllPresets(): Promise<void> {
    for (const [id, dispose] of [...this.presetDisposers.entries()]) {
      this.presetDisposers.delete(id)
      await dispose()
    }
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'dsh',
      sessionId: live.id,
      state: live.state,
      binding: live.binding,
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): DshLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown DSH session: ${sessionId}`)
    return live
  }
}
