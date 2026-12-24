/**
 * Core Team Buddy Host Engine.
 *
 * Owns:
 * - Serialized write queue over single SQLite WAL ledger + projections
 * - Layered Global + Project RolePack management & 3-runtime materialization
 * - Worktree provisioning & `.git/info/exclude` anti-pollution lifecycle
 * - Loopback TeamBridgeServer with Session-scoped Bearer tokens
 * - Shared `tb_*` tool handler for both DSH native tools and external MCP bridge
 * - Per-member serial / cross-member parallel delivery scheduler, budgets, circuit breaker
 * - Approvals routing and change invalidation stream
 */

import { exec } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  assertInsideRoot,
  DEFAULT_TEAM_SETTINGS,
  DSH_COMPAT_RANGE,
  errResult,
  HUMAN_ACTOR_ID,
  HUMAN_MENTION_ALIASES,
  memberDirName,
  okResult,
  RESERVED_MCP_TEAM_NAME,
  sanitizePathSegment,
  TB_ALL_TOOL_NAMES,
  TB_TOOL_NAMES,
  TeamBuddyError,
  teamDirName,
  type AcceptanceChecklistItem,
  type Approval,
  type ChangeNotification,
  type ChangeScope,
  type Delivery,
  type HealthSnapshot,
  type HumanGateMode,
  type LoadedRolePack,
  type MaterializationPreview,
  type Member,
  type MemberScope,
  type MemberState,
  type Message,
  type PermissionDecision,
  type RoleScope,
  type Run,
  type RunEvent,
  type RuntimeEvent,
  type RuntimeKind,
  type RuntimeModelsEntry,
  type RuntimeModelsSnapshot,
  type RuntimeProbeResult,
  type Task,
  type TaskDiffResult,
  type TaskKind,
  type TaskStatus,
  type Team,
  type TeamSettings,
  type TeamSnapshot,
  type TeamSummaryEntry,
  type TeamSummaryKind,
  type Thread,
  type ThreadKind,
  type ToolResult,
  type TriadTrack,
  type VerificationCommandResult,
  type VerificationEvidence,
  type WorkflowTemplateRecord,
  type WorkMode,
  type WorkspaceMode,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import type {
  BridgeConnectionSpec,
  RuntimeAdapter,
  RuntimeSession,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'
import { TeamBridgeServer } from './bridge-server.js'
import { SharedDirConflictTracker, SharedFileLeaseManager } from './file-lease.js'
import {
  buildDynamicDeliveryPrompt,
  buildStableInstructions,
  summarizeConciseText,
  type TeammateRosterEntry,
} from './prompt-assembler.js'
import {
  formatQueuedNextPromptSection,
  planMemberDeliveryBuckets,
  toQueuedBucketPreview,
  type MemberQueuePlan,
  type PlannedDeliveryBucket,
} from './queue-planner.js'
import { resolveMcpSecrets, RolePackStore, type RolePackSaveInput } from './rolepack-store.js'
import {
  detectDefaultVerificationCommands,
  formatProjectSpecPromptSection,
  PROJECT_SPEC_REL_PATH,
  readProjectSpecContent,
  scanWorkspaceAndGenerateProjectSpec,
  writeProjectSpecContent,
  type ProjectSpecScanResult,
} from './project-spec.js'
import { projectMembersMemoryRoot, TeamBuddyStoreRouter } from './store-router.js'
import {
  deleteCustomWorkflowTemplate,
  formatWorkflowPromptSection,
  getBuiltinWorkflowTemplate,
  getWorkflowTemplate,
  listWorkflowTemplates,
  readTeamWorkflowContent,
  saveCustomWorkflowTemplate,
  writeTeamWorkflowContent,
  type SaveWorkflowTemplateInput,
} from './workflow-templates.js'
import { WorktreeManager } from './worktree-manager.js'

export interface TeamBuddyEngineOptions {
  readonly dataDir: string
  readonly bundledRolesDir?: string
  readonly bridgeScriptPath: string
  readonly dshVersion?: string
  readonly adapters: Readonly<Partial<Record<RuntimeKind, RuntimeAdapter>>>
  readonly resolveSecret?: (key: string) => string | undefined
  readonly autoStartBridge?: boolean
  /**
   * Safety cap (ms) for deferring plain agent messages (`tb_post`/`tb_reply`/`tb_dm`) while the
   * sender's run is still active, waiting for a companion `tb_task_create`/`tb_handoff` or run end.
   * Defaults to 45_000 ms. Set to 0 to disable deferring.
   */
  readonly agentMessageDeferMs?: number
}

interface DeferredDeliveryHold {
  readonly deliveryId: string
  readonly teamId: string
  readonly recipientId: string
  readonly senderRunId: string
  readonly timer: ReturnType<typeof setTimeout>
}

const DEFAULT_AGENT_MESSAGE_DEFER_MS = 45_000

interface ActiveSessionState {
  readonly adapter: RuntimeAdapter
  readonly session: RuntimeSession
  readonly token?: string
  needsHandover: boolean
  idleTimer?: ReturnType<typeof setTimeout>
}

const DEFAULT_MEMBER_MEMORY_TEMPLATE =
  '# Member Memory\n\nKeep this index concise (<= 8 KiB). Put detailed notes in `notes/`.\n'
const MEMBER_MEMORY_INDEX_MAX_BYTES = 8 * 1024
const MEMBER_MEMORY_NOTE_MAX_BYTES = 64 * 1024
const TEAM_SUMMARY_REL_PATH = '.team-buddy/SUMMARY.md'
const VERIFY_CMD_TIMEOUT_MS = 120_000
const VERIFY_OUTPUT_TAIL_MAX_CHARS = 2000
const ACTIVE_BLACKBOARD_KINDS: readonly TeamSummaryKind[] = Object.freeze([
  'task_merged',
  'project_spec_updated',
  'contract_approved',
  'shared_blackboard',
  'task_reviewed',
])

const execAsync = promisify(exec)

async function runVerificationCommand(
  command: string,
  cwd: string,
  timeoutMs = VERIFY_CMD_TIMEOUT_MS,
): Promise<VerificationCommandResult> {
  const started = Date.now()
  try {
    const res = await execAsync(command, {
      cwd,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    })
    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
    const outputTail =
      combined.length > VERIFY_OUTPUT_TAIL_MAX_CHARS
        ? `…${combined.slice(-VERIFY_OUTPUT_TAIL_MAX_CHARS)}`
        : combined
    return {
      command,
      exitCode: 0,
      passed: true,
      durationMs: Math.max(0, Date.now() - started),
      outputTail,
    }
  } catch (error) {
    const err = error as Error & { code?: number | string; stdout?: string; stderr?: string; killed?: boolean }
    const exitCode = typeof err.code === 'number' ? err.code : 1
    const combined = [err.stdout ?? '', err.stderr ?? '', err.killed ? '(command timed out)' : '']
      .filter(Boolean)
      .join('\n')
      .trim() || err.message
    const outputTail =
      combined.length > VERIFY_OUTPUT_TAIL_MAX_CHARS
        ? `…${combined.slice(-VERIFY_OUTPUT_TAIL_MAX_CHARS)}`
        : combined
    return {
      command,
      exitCode,
      passed: false,
      durationMs: Math.max(0, Date.now() - started),
      outputTail,
    }
  }
}

interface DirLockState {
  writerMemberId?: string
  readonly readerMemberIds: Set<string>
}

interface TeamHopGuardState {
  noProgressHops: number
  totalAutoHops: number
  readonly countedRunIds: Set<string>
  readonly recentPairs: Array<{ readonly pairKey: string; readonly senderId: string; readonly recipientId: string }>
}

type HopGuardrailReason = 'ok' | 'no_progress' | 'ping_pong' | 'total_cap'

interface HopCheckResult {
  readonly allowed: boolean
  readonly reason: HopGuardrailReason
  readonly currentHops: number
  readonly maxHops: number
}

function normalizeDirLockKey(targetPath: string): string {
  const abs = resolve(targetPath).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

const MENTION_REGEX =
  /(?:^|[\s(（【\[「『《*`~'"，,：:；;、/—>]|(?<=^|\s)_)@([\p{L}\p{N}](?:[\p{L}\p{N}._-]{0,46}[\p{L}\p{N}])?)/gu

export function isHumanHandle(raw: string): boolean {
  return HUMAN_MENTION_ALIASES.has(raw.trim().replace(/^@/, '').toLowerCase())
}

export function extractMentions(body: string): string[] {
  const found = new Set<string>()
  for (const match of body.matchAll(MENTION_REGEX)) {
    const rawHandle = match[1]
    if (!rawHandle) continue
    const normalized = rawHandle.toLowerCase()
    found.add(HUMAN_MENTION_ALIASES.has(normalized) ? HUMAN_ACTOR_ID : normalized)
  }
  return [...found]
}

export class TeamBuddyEngine {
  readonly store: TeamBuddyStoreRouter
  readonly rolePacks: RolePackStore
  readonly worktrees: WorktreeManager
  readonly bridgeServer: TeamBridgeServer
  readonly fileLeases = new SharedFileLeaseManager()
  private readonly conflictTracker = new SharedDirConflictTracker()

  private readonly dataDir: string
  private readonly bridgeScriptPath: string
  private readonly dshVersion: string
  private readonly agentMessageDeferMs: number
  private readonly adapters: Map<RuntimeKind, RuntimeAdapter>
  private readonly resolveSecret: (key: string) => string | undefined
  private readonly activeSessions = new Map<string, ActiveSessionState>()
  private readonly dshSessionToMember = new Map<string, string>()
  private readonly changeListeners = new Set<(event: ChangeNotification) => void>()
  private readonly memberRunLocks = new Set<string>()
  private readonly dirLocks = new Map<string, DirLockState>()
  private readonly memberDirLock = new Map<string, { readonly dirKey: string; readonly mode: 'read' | 'write' }>()
  private readonly memberWaitingDirLockBy = new Map<string, string>()
  private readonly teamHopGuards = new Map<string, TeamHopGuardState>()
  private readonly memoryWriteRequestIds = new Set<string>()
  private static readonly MAX_TOTAL_AUTO_HOPS = 32
  private static readonly PING_PONG_THRESHOLD = 4
  private readonly queueClaimIdempotency = new Map<string, Readonly<Record<string, unknown>>>()
  private readonly verifyRunIdempotency = new Map<string, Readonly<Record<string, unknown>>>()
  private readonly blackboardPostIdempotency = new Map<string, Readonly<Record<string, unknown>>>()
  private readonly activeRunClaimedDeliveries = new Map<string, Delivery[]>()
  private readonly deferredDeliveries = new Map<string, DeferredDeliveryHold>()
  private readonly activeBatches = new Set<Promise<void>>()
  private readonly healthCache = new Map<RuntimeKind, RuntimeProbeResult>()
  private readonly runtimeModelsCache = new Map<RuntimeKind, { readonly entry: RuntimeModelsEntry; readonly fetchedAtMs: number }>()
  private readonly runtimeModelsInFlight = new Map<RuntimeKind, Promise<RuntimeModelsEntry>>()
  private probeInFlight?: Promise<HealthSnapshot>
  private lastHealthProbeAt = 0
  private static readonly FAILED_HEALTH_RETRY_MS = 15_000
  private static readonly MODEL_CACHE_TTL_MS = 5 * 60 * 1000
  private static readonly MODEL_ERROR_CACHE_TTL_MS = 30_000
  private writeQueueTail: Promise<unknown> = Promise.resolve()
  private scheduleTail: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(options: TeamBuddyEngineOptions) {
    this.dataDir = resolve(options.dataDir)
    this.bridgeScriptPath = resolve(options.bridgeScriptPath)
    this.dshVersion = options.dshVersion ?? '0.2.2-rc.5'
    this.agentMessageDeferMs = options.agentMessageDeferMs ?? DEFAULT_AGENT_MESSAGE_DEFER_MS
    this.resolveSecret = options.resolveSecret ?? (key => process.env[key.toUpperCase().replaceAll('.', '_')])
    this.adapters = new Map(
      Object.entries(options.adapters).filter(([, v]) => v !== undefined) as Array<[RuntimeKind, RuntimeAdapter]>,
    )

    this.store = new TeamBuddyStoreRouter(join(this.dataDir, 'registry.sqlite'))
    this.rolePacks = new RolePackStore(join(this.dataDir, 'roles'), options.bundledRolesDir)
    this.worktrees = new WorktreeManager(join(this.dataDir, 'worktrees'))
    this.bridgeServer = new TeamBridgeServer({
      dispatch: async ({ memberId, toolName, args }) => this.executeToolCall(memberId, toolName, args),
      canMemberExecute: (memberId, toolName) => this.checkMemberBridgeAccess(memberId, toolName),
    })
  }

  async start(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true })
    await this.loadPersistedRuntimeModelsCache()
    await this.rolePacks.ensureSeeded()
    await this.store.migrateLegacyGlobalDbIfNeeded({
      legacyDbPath: join(this.dataDir, 'team-buddy.sqlite'),
      legacyTeamsDir: join(this.dataDir, 'teams'),
    })
    this.store.mountAllActiveProjects()
    this.store.recoverInterruptedRuns()
    for (const team of this.store.listTeams()) {
      await this.ensureProjectExclude(team.workspacePath)
      await this.hydrateAndSyncProjectRoles(team)
      await this.ensureMemberDmThreads(team.id)
    }
    await this.bridgeServer.start()
  }

  private get runtimeModelsCacheFile(): string {
    return join(this.dataDir, 'runtime-models-cache.json')
  }

  private async loadPersistedRuntimeModelsCache(): Promise<void> {
    try {
      const raw = await readFile(this.runtimeModelsCacheFile, 'utf8')
      const parsed = JSON.parse(raw) as Partial<Record<RuntimeKind, RuntimeModelsEntry>>
      for (const kind of ['dsh', 'codex', 'antigravity', 'claude', 'qoder'] as const) {
        const entry = parsed?.[kind]
        if (entry && Array.isArray(entry.models) && entry.models.length > 0) {
          // Load with fetchedAtMs=0 so background warmup still refreshes it,
          // while immediate modal opens after restart see last-known-good models instantly.
          this.runtimeModelsCache.set(kind, {
            entry: {
              runtime: kind,
              models: entry.models,
              fetchedAt: entry.fetchedAt || new Date().toISOString(),
            },
            fetchedAtMs: 0,
          })
        }
      }
    } catch {
      // No disk cache yet
    }
  }

  private async persistRuntimeModelsCache(): Promise<void> {
    try {
      const snapshot: Partial<Record<RuntimeKind, RuntimeModelsEntry>> = {}
      for (const kind of ['dsh', 'codex', 'antigravity', 'claude', 'qoder'] as const) {
        const cached = this.runtimeModelsCache.get(kind)
        if (cached && cached.entry.models.length > 0) {
          snapshot[kind] = {
            runtime: kind,
            models: cached.entry.models,
            fetchedAt: cached.entry.fetchedAt,
          }
        }
      }
      await writeFile(this.runtimeModelsCacheFile, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
    } catch {
      // best-effort disk persistence
    }
  }

  /**
   * Ensure every non-archived member in a team has a dedicated DM conversation named after its handle.
   * Backfills members created before auto-DM thread support was introduced.
   */
  async ensureMemberDmThreads(teamId: string): Promise<void> {
    const members = this.store.listMembers(teamId).filter(m => m.state !== 'archived')
    const threads = this.store.listThreads(teamId)
    const missing: Array<{ member: Member; threadId: string }> = []

    for (const m of members) {
      if (m.dmThreadId === '__deleted__') continue
      const existing = threads.find(
        th =>
          th.kind === 'dm' &&
          (th.id === m.dmThreadId ||
            (th.participants.includes(HUMAN_ACTOR_ID) && th.participants.includes(m.id)) ||
            th.title.toLowerCase() === m.handle.toLowerCase()),
      )
      if (!existing) {
        missing.push({ member: m, threadId: m.dmThreadId ?? `thread-dm-${m.id}` })
      }
    }

    if (missing.length === 0) return

    await this.enqueueWrite(() => {
      for (const { member, threadId } of missing) {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `member-dm-thread:${member.id}`,
          opType: 'thread/started',
          payload: {
            threadId,
            kind: 'dm',
            title: member.handle,
            participants: [HUMAN_ACTOR_ID, member.id],
          },
        })
        if (member.dmThreadId !== threadId) {
          this.store.commitOp({
            teamId,
            actor: 'system',
            idempotencyKey: `member-dm-link:${member.id}:${threadId}`,
            opType: 'member/updated',
            payload: { memberId: member.id, dmThreadId: threadId },
          })
        }
      }
    })
    this.emitChange(teamId, ['members', 'threads'])
  }

  async stop(): Promise<void> {
    this.disposed = true
    for (const hold of this.deferredDeliveries.values()) {
      clearTimeout(hold.timer)
    }
    this.deferredDeliveries.clear()
    this.dirLocks.clear()
    this.memberDirLock.clear()
    this.memberWaitingDirLockBy.clear()
    this.fileLeases.clear()
    this.conflictTracker.clear()
    await this.scheduleTail.catch(() => undefined)
    for (const [memberId] of [...this.activeSessions.entries()]) {
      await this.disposeMemberSession(memberId)
    }
    if (this.activeBatches.size > 0) {
      await Promise.allSettled([...this.activeBatches])
    }
    await this.writeQueueTail.catch(() => undefined)
    await this.bridgeServer.stop()
    this.store.close()
  }

  registerDshSessionBinding(memberId: string, sessionId: string): void {
    this.dshSessionToMember.set(sessionId, memberId)
  }

  resolveMemberByDshSession(sessionId: string): string | undefined {
    const cached = this.dshSessionToMember.get(sessionId)
    if (cached) return cached
    for (const team of this.store.listTeams()) {
      for (const m of this.store.listMembers(team.id)) {
        if (m.binding?.sessionId === sessionId) {
          this.dshSessionToMember.set(sessionId, m.id)
          return m.id
        }
      }
    }
    return undefined
  }

  onChange(listener: (event: ChangeNotification) => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private emitChange(teamId: string, scopes: readonly ChangeScope[]): void {
    const notice: ChangeNotification = {
      version: this.store.getChangeVersion(),
      teamId,
      scopes,
      at: new Date().toISOString(),
    }
    for (const listener of this.changeListeners) {
      try {
        listener(notice)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private enqueueWrite<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.writeQueueTail.then(fn, fn)
    this.writeQueueTail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private memberPrivateDir(teamId: string, memberId: string): string {
    const team = this.store.getTeam(teamId)
    if (team) {
      return join(projectMembersMemoryRoot(team.workspacePath), memberDirName(memberId))
    }
    return join(this.dataDir, 'teams', teamDirName(teamId), 'members', memberDirName(memberId))
  }

  private memberRuntimeDir(teamId: string, memberId: string): string {
    return join(this.dataDir, 'runtime-cache', teamDirName(teamId), memberDirName(memberId))
  }

  private async ensureProjectExclude(workspacePath: string): Promise<void> {
    try {
      if (await this.worktrees.isGitRepoRoot(workspacePath)) {
        await this.worktrees.syncManagedExclude(workspacePath, 'project-metadata', ['.team-buddy/'])
      }
    } catch {
      // Non-fatal on non-Git or read-only directories
    }
  }

  private async syncProjectGlobalRoleSnapshots(team: Team): Promise<void> {
    const globalRoleIds = new Set(
      this.store
        .listMembers(team.id)
        .filter(m => m.state !== 'archived' && m.roleScope === 'global')
        .map(m => m.roleId),
    )
    for (const roleId of globalRoleIds) {
      try {
        await this.rolePacks.snapshotGlobalRoleForProject(team.workspacePath, roleId)
      } catch {
        // Non-fatal best-effort snapshot
      }
    }
  }

  private async hydrateAndSyncProjectRoles(team: Team): Promise<void> {
    const activeGlobalMembers = this.store
      .listMembers(team.id)
      .filter(m => m.state !== 'archived' && m.roleScope === 'global')
    const globalRoleIds = [...new Set(activeGlobalMembers.map(m => m.roleId))]
    if (globalRoleIds.length > 0) {
      const hydrated = await this.rolePacks.hydrateGlobalRolesForProject(team.workspacePath, globalRoleIds)
      const switchedToProject = new Set([
        ...hydrated.hydratedProjectOverride,
        ...hydrated.fallbackPlaceholders,
      ])
      if (switchedToProject.size > 0) {
        const stamp = Date.now()
        await this.enqueueWrite(() => {
          for (const member of activeGlobalMembers) {
            if (!switchedToProject.has(member.roleId)) continue
            this.store.commitOp({
              teamId: team.id,
              actor: 'system',
              idempotencyKey: `hydrate-role-override:${team.id}:${member.id}:${member.roleId}:${stamp}`,
              opType: 'member/updated',
              payload: { memberId: member.id, roleScope: 'project' },
            })
          }
        })
      }

      // Ensure newly hydrated global or project override roles are indexed in `roles_index`.
      const hydratedAll = [
        ...hydrated.hydratedGlobal.map(id => ({ id, scope: 'global' as const })),
        ...hydrated.hydratedProjectOverride.map(id => ({ id, scope: 'project' as const })),
        ...hydrated.fallbackPlaceholders.map(id => ({ id, scope: 'project' as const })),
      ]
      for (const item of hydratedAll) {
        try {
          const loaded = await this.rolePacks.loadRolePack(item.id, item.scope, team.workspacePath, team.id)
          await this.enqueueWrite(() => {
            this.store.commitOp({
              teamId: team.id,
              actor: 'system',
              idempotencyKey: `hydrate-role-index:${team.id}:${item.scope}:${loaded.id}:${loaded.packHash}`,
              opType: 'role/registered',
              payload: {
                roleId: loaded.id,
                scope: loaded.scope,
                packPath: loaded.packPath,
                packHash: loaded.packHash,
              },
            })
          })
        } catch {
          // ignore if role couldn't be indexed
        }
      }
    }
    await this.syncProjectGlobalRoleSnapshots(team)
  }

  private async ensureMemberPrivateSpace(teamId: string, memberId: string): Promise<string> {
    const dir = this.memberPrivateDir(teamId, memberId)
    await mkdir(join(dir, 'notes'), { recursive: true })
    await mkdir(this.memberRuntimeDir(teamId, memberId), { recursive: true })
    try {
      await writeFile(
        join(dir, 'memory.md'),
        DEFAULT_MEMBER_MEMORY_TEMPLATE,
        { flag: 'wx' },
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    return dir
  }

  private get workflowTemplatesDir(): string {
    return join(this.dataDir, 'workflow-templates')
  }

  async listWorkflowTemplates(): Promise<WorkflowTemplateRecord[]> {
    return listWorkflowTemplates(this.workflowTemplatesDir)
  }

  async saveWorkflowTemplate(input: SaveWorkflowTemplateInput): Promise<WorkflowTemplateRecord> {
    const saved = await saveCustomWorkflowTemplate(this.workflowTemplatesDir, input)
    for (const team of this.store.listTeams()) {
      this.emitChange(team.id, ['settings'])
    }
    return saved
  }

  async deleteWorkflowTemplate(templateId: string): Promise<void> {
    await deleteCustomWorkflowTemplate(this.workflowTemplatesDir, templateId)
    for (const team of this.store.listTeams()) {
      this.emitChange(team.id, ['settings'])
    }
  }

  async saveProjectSpec(teamId: string, content: string): Promise<{ readonly content: string }> {
    const team = this.requireTeam(teamId)
    await writeProjectSpecContent(team.workspacePath, content)
    this.emitChange(team.id, ['settings'])
    await this.recordTeamSummary(team, {
      kind: 'project_spec_updated',
      actor: HUMAN_ACTOR_ID,
      actorHandle: HUMAN_ACTOR_ID,
      title: 'Project Specification Updated',
      summary: 'Updated .team-buddy/PROJECT.md project-wide specification; review latest rules before modifying files.',
      artifacts: [PROJECT_SPEC_REL_PATH],
    })
    return { content }
  }

  async detectProjectVerificationCommands(workspacePath: string): Promise<string[]> {
    return detectDefaultVerificationCommands(workspacePath)
  }

  async getTaskDiff(teamId: string, taskId: string): Promise<TaskDiffResult> {
    const team = this.requireTeam(teamId)
    const task = this.store.getTask(taskId)
    if (!task || task.teamId !== team.id) {
      throw new TeamBuddyError('task/not-found', `Task "${taskId}" not found`)
    }
    const targetRef =
      task.verificationEvidence?.commitSha ??
      task.sourceCommitSha ??
      task.commitSha ??
      task.sourceBranch ??
      task.branch
    if (!targetRef) {
      return {
        taskId: task.id,
        ...(task.verificationEvidence?.diffStat ? { diffStat: task.verificationEvidence.diffStat } : {}),
        diffText: '',
        truncated: false,
      }
    }
    const baseBranch = (await this.worktrees.isGitRepo(team.workspacePath))
      ? await this.worktrees.resolveHeadBranch(team.workspacePath)
      : undefined
    const effectiveBase = baseBranch && baseBranch !== targetRef ? baseBranch : undefined
    let diff = await this.worktrees.getCommitDiff(team.workspacePath, targetRef, effectiveBase)
    if (!diff.diffText && task.ownerMemberId && task.ownerMemberId !== HUMAN_ACTOR_ID) {
      const owner = this.store.getMember(task.ownerMemberId)
      if (owner?.worktree?.path && owner.worktree.path !== team.workspacePath) {
        diff = await this.worktrees.getCommitDiff(owner.worktree.path, targetRef, owner.worktree.base)
      }
    }
    return {
      taskId: task.id,
      ...diff,
    }
  }

  async scanProjectSpec(teamId: string, persist = false): Promise<ProjectSpecScanResult> {
    const team = this.requireTeam(teamId)
    const settings = this.store.getSettings(teamId)
    const workMode: WorkMode = settings.workMode === 'office' ? 'office' : 'code'
    const result = await scanWorkspaceAndGenerateProjectSpec(team.workspacePath, team.name, workMode)
    if (persist) {
      await writeProjectSpecContent(team.workspacePath, result.content)
      this.emitChange(team.id, ['settings'])
    }
    return result
  }

  // ---- Team & Role APIs ----

  async initTeam(params: {
    workspaceId: string
    name: string
    workspacePath: string
    workMode?: WorkMode
    workflowTemplate?: string
    humanGateMode?: HumanGateMode
    humanGateDescription?: string
    workflowContent?: string
    verificationCommands?: readonly string[]
    requireValidatorTests?: boolean
    maxDebateRounds?: number
    requestId?: string
  }): Promise<Team> {
    const resolvedPath = resolve(params.workspacePath)
    const initResult = await this.enqueueWrite(async () => {
      const mountRes = await this.store.mountOrInitProject({
        workspaceId: params.workspaceId,
        name: params.name,
        workspacePath: resolvedPath,
        requestId: params.requestId,
      })
      if (mountRes.created) {
        const roles = await this.rolePacks.listEffectiveRoles(mountRes.team.workspacePath, mountRes.team.id)
        for (const role of roles) {
          this.store.commitOp({
            teamId: mountRes.team.id,
            actor: 'system',
            idempotencyKey: `seed-role:${mountRes.team.id}:${role.scope}:${role.id}:${role.packHash}`,
            opType: 'role/registered',
            payload: { roleId: role.id, scope: role.scope, packPath: role.packPath, packHash: role.packHash },
          })
        }
        this.emitChange(mountRes.team.id, ['teams', 'roles', 'threads', 'settings'])
      } else if (mountRes.restored) {
        this.emitChange(mountRes.team.id, ['teams', 'members', 'roles', 'threads', 'tasks', 'runs', 'approvals', 'settings'])
      }
      return mountRes
    })

    await this.ensureProjectExclude(initResult.team.workspacePath)

    if (initResult.created) {
      await this.seedGlobalMembersIntoTeam(initResult.team.id)
      const resolvedWorkMode: WorkMode = params.workMode === 'office' ? 'office' : 'code'
      const chosenTemplate = params.workflowTemplate?.trim() || 'freeform'
      const resolvedTpl =
        chosenTemplate !== 'custom' ? await getWorkflowTemplate(this.workflowTemplatesDir, chosenTemplate) : undefined
      const resolvedContent =
        typeof params.workflowContent === 'string' && params.workflowContent.trim().length > 0
          ? params.workflowContent
          : resolvedTpl?.content ?? getBuiltinWorkflowTemplate(chosenTemplate)
      const resolvedHumanGateMode =
        params.humanGateMode ?? resolvedTpl?.defaultHumanGateMode ?? DEFAULT_TEAM_SETTINGS.humanGateMode
      const resolvedHumanGateDesc =
        params.humanGateDescription !== undefined
          ? params.humanGateDescription.trim()
          : resolvedTpl?.defaultHumanGateDescription ?? ''

      const resolvedVerificationCommands =
        params.verificationCommands !== undefined
          ? params.verificationCommands.map(c => c.trim()).filter(Boolean)
          : DEFAULT_TEAM_SETTINGS.verificationCommands
      const resolvedRequireValidatorTests =
        params.requireValidatorTests !== undefined
          ? Boolean(params.requireValidatorTests)
          : DEFAULT_TEAM_SETTINGS.requireValidatorTests
      const resolvedMaxDebateRounds =
        params.maxDebateRounds !== undefined && Number.isFinite(params.maxDebateRounds)
          ? Math.max(1, Math.min(10, Math.floor(params.maxDebateRounds)))
          : DEFAULT_TEAM_SETTINGS.maxDebateRounds

      await this.updateSettings(initResult.team.id, {
        workMode: resolvedWorkMode,
        workflowTemplate: chosenTemplate,
        humanGateMode: resolvedHumanGateMode,
        humanGateDescription: resolvedHumanGateDesc,
        workflowContent: resolvedContent,
        verificationCommands: resolvedVerificationCommands,
        requireValidatorTests: resolvedRequireValidatorTests,
        maxDebateRounds: resolvedMaxDebateRounds,
      })

      // Automatically scan workspace directories/files and initialize `.team-buddy/PROJECT.md`
      // unless the workspace already has an existing project specification on disk.
      const existingSpec = await readProjectSpecContent(initResult.team.workspacePath)
      if (!existingSpec.trim()) {
        const scanned = await scanWorkspaceAndGenerateProjectSpec(
          initResult.team.workspacePath,
          initResult.team.name,
          resolvedWorkMode,
        )
        await writeProjectSpecContent(initResult.team.workspacePath, scanned.content)
      }
      await this.syncProjectGlobalRoleSnapshots(initResult.team)
    } else if (initResult.restored) {
      await this.hydrateAndSyncProjectRoles(initResult.team)
      await this.ensureMemberDmThreads(initResult.team.id)

      // Repair member private spaces and any worktrees cleared during relocation/migration/rekey.
      const restoredSettings = this.store.getSettings(initResult.team.id)
      const stamp = Date.now()
      for (const member of this.store.listMembers(initResult.team.id)) {
        if (member.state === 'archived') continue
        await this.ensureMemberPrivateSpace(initResult.team.id, member.id)
        if (!member.worktree || initResult.migratedPath || initResult.rekeyed) {
          try {
            const role = await this.resolveRoleForMember(initResult.team, member)
            const wt = await this.worktrees.ensureWorktree({
              teamId: initResult.team.id,
              memberId: member.id,
              workspacePath: initResult.team.workspacePath,
              mode: role.config.workspace.mode,
              branchPrefix: role.config.workspace.branchPrefix,
              customWorktreeRoot: restoredSettings.worktreeRoot || undefined,
            })
            await this.enqueueWrite(() => {
              this.store.commitOp({
                teamId: initResult.team.id,
                actor: 'system',
                idempotencyKey: `worktree-restored:${member.id}:${wt.branch}:${stamp}`,
                opType: 'member/worktree-bound',
                payload: { memberId: member.id, worktree: wt },
              })
            })
          } catch {
            // Non-fatal: worktree will auto-recover on next member turn
          }
        }
      }

      const existingSpec = await readProjectSpecContent(initResult.team.workspacePath)
      if (!existingSpec.trim()) {
        const restoredMode: WorkMode = restoredSettings.workMode === 'office' ? 'office' : 'code'
        const scanned = await scanWorkspaceAndGenerateProjectSpec(
          initResult.team.workspacePath,
          initResult.team.name,
          restoredMode,
        )
        await writeProjectSpecContent(initResult.team.workspacePath, scanned.content)
      }
      this.emitChange(initResult.team.id, ['teams', 'members', 'roles', 'threads', 'tasks', 'settings'])
    }
    return initResult.team
  }

  /**
   * Unlink a project working directory from Team Buddy metadata without deleting any
   * workspace files, local `.team-buddy/team-buddy.sqlite`, members, roles, tasks, or history.
   */
  async removeTeam(params: { teamId: string; requestId?: string }): Promise<void> {
    const team = this.requireTeam(params.teamId)
    for (const member of this.store.listMembers(team.id)) {
      if (member.activeRunId) {
        try {
          await this.cancelRun(team.id, member.activeRunId)
        } catch {
          // best-effort cancel before unmounting
        }
      }
      this.memberWaitingDirLockBy.delete(member.id)
      await this.disposeMemberSession(member.id)
    }
    await this.enqueueWrite(() => {
      const stamp = Date.now()
      for (const approval of this.store.listApprovals(team.id, true)) {
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `remove-team-expire-apr:${approval.id}:${stamp}`,
          opType: 'approval/decided',
          payload: { approvalId: approval.id, state: 'timed_out', decidedBy: 'system' },
        })
      }
      for (const member of this.store.listMembers(team.id)) {
        if (member.state === 'running' || member.state === 'waiting_approval' || member.state === 'provisioning') {
          this.store.commitOp({
            teamId: team.id,
            actor: 'system',
            idempotencyKey: `remove-team-reset-member:${member.id}:${stamp}`,
            opType: 'member/state-changed',
            payload: { memberId: member.id, state: 'idle', clearError: false },
          })
        }
      }
      this.store.unmountProject(team.id, params.requestId)
    })
    this.emitChange(team.id, ['teams'])
  }

  /**
   * After initializing a new project team, clone any active global members into it so
   * global members remain available across every project with their own DM thread & worktree.
   */
  private async seedGlobalMembersIntoTeam(teamId: string): Promise<void> {
    const seen = new Map<string, Member>()
    for (const other of this.store.listTeams()) {
      if (other.id === teamId) continue
      for (const m of this.store.listMembers(other.id)) {
        if (m.memberScope === 'global' && m.state !== 'archived') {
          const key = m.handle.toLowerCase()
          if (!seen.has(key)) seen.set(key, m)
        }
      }
    }
    for (const tmpl of seen.values()) {
      if (this.store.hasMemberHandle(teamId, tmpl.handle)) continue
      try {
        await this.provisionMemberInTeam({
          teamId,
          memberScope: 'global',
          roleId: tmpl.roleId,
          roleScope: 'global',
          runtime: tmpl.runtime,
          handle: tmpl.handle,
          displayName: tmpl.displayName,
          modelOverride: tmpl.modelOverride,
          reasoningEffort: tmpl.reasoningEffort,
          avatar: tmpl.avatar,
        })
      } catch {
        // Skip if global role was removed or archived in target team
      }
    }
  }

  async saveRolePack(teamId: string, input: Omit<RolePackSaveInput, 'workspacePath'>): Promise<LoadedRolePack> {
    const team = this.requireTeam(teamId)
    const saved = await this.rolePacks.saveRolePack({
      ...input,
      workspacePath: team.workspacePath,
    })
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `role-save:${teamId}:${saved.scope}:${saved.id}:${saved.packHash}:${Date.now()}`,
        opType: 'role/updated',
        payload: {
          roleId: saved.id,
          scope: saved.scope,
          packPath: saved.packPath,
          packHash: saved.packHash,
        },
      })
    })
    if (saved.scope === 'global') {
      for (const mountedTeam of this.store.listTeams()) {
        const usesRole = this.store
          .listMembers(mountedTeam.id)
          .some(m => m.state !== 'archived' && m.roleScope === 'global' && m.roleId === saved.id)
        if (usesRole) {
          await this.rolePacks.snapshotGlobalRoleForProject(mountedTeam.workspacePath, saved.id).catch(() => undefined)
        }
      }
    }
    this.emitChange(teamId, ['roles', 'members'])
    return {
      ...saved,
      archived: this.store.isRoleArchived(teamId, saved.id, saved.scope),
    }
  }

  private listAssociatedMembersForRole(teamId: string, roleId: string, scope: RoleScope, crossTeamForGlobal: boolean): Member[] {
    if (crossTeamForGlobal && scope === 'global') {
      const associated: Member[] = []
      for (const t of this.store.listTeams()) {
        for (const m of this.store.listMembers(t.id)) {
          if (m.state !== 'archived' && m.roleId === roleId && m.roleScope === scope) {
            associated.push(m)
          }
        }
      }
      return associated
    }
    return this.store
      .listMembers(teamId)
      .filter(m => m.state !== 'archived' && m.roleId === roleId && m.roleScope === scope)
  }

  async setRoleArchived(teamId: string, roleId: string, scope: RoleScope, archived: boolean): Promise<LoadedRolePack> {
    const team = this.requireTeam(teamId)
    const pack = await this.rolePacks.loadRolePack(roleId, scope, team.workspacePath, team.id)
    if (archived) {
      const associated = this.listAssociatedMembersForRole(teamId, pack.id, scope, false)
      if (associated.length > 0) {
        const handles = associated.map(m => `@${m.handle}`).join(', ')
        throw new TeamBuddyError(
          'role/in-use',
          `RolePack "${pack.id}" cannot be archived while referenced by active member(s): ${handles}`,
        )
      }
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `role-${archived ? 'archive' : 'restore'}:${teamId}:${scope}:${pack.id}:${Date.now()}`,
        opType: archived ? 'role/archived' : 'role/restored',
        payload: {
          roleId: pack.id,
          scope,
          packPath: pack.packPath,
          packHash: pack.packHash,
        },
      })
    })
    this.emitChange(teamId, ['roles'])
    return { ...pack, archived }
  }

  async deleteRolePack(teamId: string, roleId: string, scope: RoleScope): Promise<void> {
    const team = this.requireTeam(teamId)
    const pack = await this.rolePacks.loadRolePack(roleId, scope, team.workspacePath, team.id)
    const associated = this.listAssociatedMembersForRole(teamId, pack.id, scope, true)
    if (associated.length > 0) {
      const handles = associated.map(m => `@${m.handle}`).join(', ')
      throw new TeamBuddyError(
        'role/in-use',
        `RolePack "${pack.id}" cannot be deleted while referenced by active member(s): ${handles}`,
      )
    }
    await this.rolePacks.deleteRolePack(pack.id, scope, team.workspacePath)
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `role-delete:${teamId}:${scope}:${pack.id}:${Date.now()}`,
        opType: 'role/deleted',
        payload: { roleId: pack.id, scope },
      })
    })
    this.emitChange(teamId, ['roles'])
  }

  async previewRolePack(teamId: string, roleId: string, scope: RoleScope): Promise<MaterializationPreview> {
    const team = this.requireTeam(teamId)
    const pack = await this.rolePacks.loadRolePack(roleId, scope, team.workspacePath, team.id)
    return this.rolePacks.buildMaterializationPreview(pack)
  }

  // ---- Member Lifecycle APIs ----

  async addMember(params: {
    teamId: string
    memberScope?: MemberScope
    roleId: string
    roleScope?: RoleScope
    runtime?: RuntimeKind
    handle: string
    displayName?: string
    modelOverride?: string
    reasoningEffort?: string
    avatar?: string
    requestId?: string
  }): Promise<Member> {
    const trimmedHandle = params.handle.trim().replace(/^@/, '')
    if (!trimmedHandle) {
      throw new TeamBuddyError('member/invalid-handle', 'Member handle must not be empty')
    }
    if (isHumanHandle(trimmedHandle)) {
      throw new TeamBuddyError('member/reserved-handle', `Handle "@${trimmedHandle}" is reserved for the human user`)
    }

    const memberScope: MemberScope = params.memberScope ?? 'project'
    if (memberScope === 'global') {
      if (this.store.hasMemberHandleAnywhere(trimmedHandle)) {
        throw new TeamBuddyError('member/duplicate-handle', `Member handle "@${trimmedHandle}" already exists`)
      }
      const allTeams = this.store.listTeams()
      if (allTeams.length === 0) {
        throw new TeamBuddyError('team/not-found', `Team "${params.teamId}" not found`)
      }
      let primaryMember: Member | undefined
      for (const t of allTeams) {
        const created = await this.provisionMemberInTeam({
          teamId: t.id,
          memberScope: 'global',
          roleId: params.roleId,
          roleScope: 'global',
          runtime: params.runtime,
          handle: trimmedHandle,
          displayName: params.displayName,
          modelOverride: params.modelOverride,
          reasoningEffort: params.reasoningEffort,
          avatar: params.avatar,
          requestId: params.requestId ? `${params.requestId}:${t.id}` : undefined,
        })
        if (t.id === params.teamId) {
          primaryMember = created
        }
      }
      return primaryMember ?? this.store.getMemberByHandle(params.teamId, trimmedHandle)!
    }

    if (this.store.hasMemberHandle(params.teamId, trimmedHandle)) {
      throw new TeamBuddyError('member/duplicate-handle', `Member handle "@${trimmedHandle}" already exists in this project`)
    }

    return this.provisionMemberInTeam({
      ...params,
      memberScope: 'project',
      handle: trimmedHandle,
    })
  }

  private async provisionMemberInTeam(params: {
    teamId: string
    memberScope: MemberScope
    roleId: string
    roleScope?: RoleScope
    runtime?: RuntimeKind
    handle: string
    displayName?: string
    modelOverride?: string
    reasoningEffort?: string
    avatar?: string
    requestId?: string
  }): Promise<Member> {
    const team = this.requireTeam(params.teamId)
    const roles = await this.rolePacks.listEffectiveRoles(team.workspacePath, team.id)
    const role = params.roleScope
      ? await this.rolePacks.loadRolePack(params.roleId, params.roleScope, team.workspacePath, team.id)
      : roles.find(r => r.id === params.roleId)
    if (!role) {
      throw new TeamBuddyError('role/not-found', `RolePack "${params.roleId}" was not found`)
    }
    if (this.store.isRoleArchived(team.id, role.id, role.scope)) {
      throw new TeamBuddyError('role/archived', `RolePack "${role.id}" (${role.scope}) is archived and cannot be selected`)
    }

    const runtime = params.runtime ?? role.config.runtime.default
    if (!role.config.runtime.allowed.includes(runtime)) {
      throw new TeamBuddyError('member/runtime-disallowed', `Role "${role.id}" does not allow runtime "${runtime}"`)
    }

    const memberId = `member-${randomUUID()}`
    const dmThreadId = `thread-dm-${memberId}`
    const handle = params.handle.trim()

    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: 'human',
        idempotencyKey: params.requestId ?? `add-member:${team.id}:${handle}:${memberId}`,
        opType: 'member/added',
        payload: {
          memberId,
          memberScope: params.memberScope,
          roleId: role.id,
          roleScope: role.scope,
          runtime,
          handle,
          displayName: params.displayName?.trim() || handle,
          state: 'provisioning',
          dmThreadId,
          modelOverride: params.modelOverride,
          reasoningEffort: params.reasoningEffort?.trim() || undefined,
          avatar: params.avatar?.trim() || undefined,
          configHash: role.packHash,
        },
      })
      // Automatically create a dedicated member conversation named after the member's handle.
      this.store.commitOp({
        teamId: team.id,
        actor: 'human',
        idempotencyKey: `member-dm-thread:${memberId}`,
        opType: 'thread/started',
        payload: {
          threadId: dmThreadId,
          kind: 'dm',
          title: handle,
          participants: [HUMAN_ACTOR_ID, memberId],
        },
      })
    })

    // Side effects happen strictly AFTER commit.
    await this.ensureMemberPrivateSpace(team.id, memberId)
    const settings = this.store.getSettings(team.id)
    const wt = await this.worktrees.ensureWorktree({
      teamId: team.id,
      memberId,
      workspacePath: team.workspacePath,
      mode: role.config.workspace.mode,
      branchPrefix: role.config.workspace.branchPrefix,
      customWorktreeRoot: settings.worktreeRoot || undefined,
    })

    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `worktree-bound:${memberId}:${wt.branch}`,
        opType: 'member/worktree-bound',
        payload: { memberId, worktree: wt },
      })
      this.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `member-ready:${memberId}`,
        opType: 'member/state-changed',
        payload: { memberId, state: 'idle', clearError: true },
      })
    })

    if (role.scope === 'global') {
      await this.rolePacks.snapshotGlobalRoleForProject(team.workspacePath, role.id).catch(() => undefined)
    }

    this.emitChange(team.id, ['members', 'threads'])
    return this.store.getMember(memberId)!
  }

  async setMemberState(params: {
    teamId: string
    memberId: string
    state: 'idle' | 'paused' | 'archived'
    requestId?: string
  }): Promise<Member> {
    const member = this.requireMember(params.memberId)
    if (params.state === 'paused' || params.state === 'archived') {
      this.memberWaitingDirLockBy.delete(member.id)
      await this.disposeMemberSession(member.id)
    }
    if (params.state === 'archived' && member.worktree) {
      const team = this.requireTeam(member.teamId)
      const role = await this.resolveRoleForMember(team, member)
      if (role.config.workspace.cleanup === 'remove-on-archive') {
        await this.worktrees.removeWorktree(team.workspacePath, member.worktree, memberDirName(member.id))
      } else {
        await this.worktrees.dematerializeWorktreeEntries(
          member.worktree.path,
          memberDirName(member.id),
          member.worktree.managedExcludeEntries,
        )
      }
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: 'human',
        idempotencyKey: params.requestId ?? `member-state:${member.id}:${params.state}:${Date.now()}`,
        opType: 'member/state-changed',
        payload: { memberId: member.id, state: params.state, clearError: params.state === 'idle' },
      })
    })
    this.emitChange(params.teamId, ['members'])
    if (params.state === 'idle') {
      void this.schedulePendingDeliveries(params.teamId, { triggerByHuman: true })
    }
    return this.store.getMember(member.id)!
  }

  async clearMemberQueue(params: {
    teamId: string
    memberId: string
    requestId?: string
  }): Promise<{ readonly cleared: number }> {
    const team = this.requireTeam(params.teamId)
    const member = this.requireMember(params.memberId)
    if (member.teamId !== team.id) {
      throw new TeamBuddyError('member/not-found', `Member "${params.memberId}" does not belong to team "${params.teamId}"`)
    }
    const pending = this.store.listPendingDeliveries(team.id).filter(d => d.memberId === member.id)
    if (pending.length === 0) {
      return { cleared: 0 }
    }
    for (const del of pending) {
      const hold = this.deferredDeliveries.get(del.id)
      if (hold) {
        clearTimeout(hold.timer)
        this.deferredDeliveries.delete(del.id)
      }
    }
    const stamp = Date.now()
    await this.enqueueWrite(() => {
      for (const del of pending) {
        this.store.commitOp({
          teamId: team.id,
          actor: HUMAN_ACTOR_ID,
          idempotencyKey: params.requestId ? `${params.requestId}:${del.id}` : `clear-queue:${member.id}:${del.id}:${stamp}`,
          opType: 'delivery/updated',
          payload: {
            deliveryId: del.id,
            state: 'failed',
            lastError: 'Cleared by human',
          },
        })
      }
    })
    this.emitChange(team.id, ['members', 'runs'])
    return { cleared: pending.length }
  }

  async renameMember(params: {
    teamId: string
    memberId: string
    displayName: string
    requestId?: string
  }): Promise<Member> {
    const member = this.requireMember(params.memberId)
    if (member.teamId !== params.teamId) {
      throw new TeamBuddyError('member/not-found', `Member "${params.memberId}" does not belong to team "${params.teamId}"`)
    }
    const trimmed = params.displayName.trim()
    if (!trimmed) {
      throw new TeamBuddyError('member/invalid-display-name', 'Display name must not be empty')
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: 'human',
        idempotencyKey: params.requestId ?? `rename-member:${member.id}:${Date.now()}`,
        opType: 'member/updated',
        payload: { memberId: member.id, displayName: trimmed },
      })
    })
    this.emitChange(params.teamId, ['members'])
    return this.store.getMember(member.id)!
  }

  async updateMember(params: {
    teamId: string
    memberId: string
    runtime?: RuntimeKind
    displayName?: string
    modelOverride?: string
    reasoningEffort?: string
    avatar?: string
    requestId?: string
  }): Promise<Member> {
    const team = this.requireTeam(params.teamId)
    const member = this.requireMember(params.memberId)
    if (member.teamId !== team.id) {
      throw new TeamBuddyError('member/not-found', `Member "${params.memberId}" does not belong to team "${params.teamId}"`)
    }
    if (member.state !== 'paused') {
      throw new TeamBuddyError(
        'member/must-be-paused',
        `Member "@${member.handle}" must be paused before editing (current state: ${member.state})`,
      )
    }

    const role = await this.resolveRoleForMember(team, member)
    const nextRuntime = params.runtime ?? member.runtime
    if (params.runtime && !role.config.runtime.allowed.includes(params.runtime)) {
      throw new TeamBuddyError(
        'member/runtime-disallowed',
        `Runtime "${params.runtime}" is not allowed for role "${role.id}" (allowed: ${role.config.runtime.allowed.join(', ')})`,
      )
    }

    const nextDisplayName =
      params.displayName !== undefined ? (params.displayName.trim() || member.handle) : undefined
    const nextModelOverride =
      params.modelOverride !== undefined ? params.modelOverride.trim() : undefined
    const nextReasoningEffort =
      params.reasoningEffort !== undefined ? params.reasoningEffort.trim() : undefined
    const nextAvatar =
      params.avatar !== undefined ? params.avatar.trim() : undefined

    const runtimeChanged = nextRuntime !== member.runtime
    const modelChanged = nextModelOverride !== undefined && nextModelOverride !== (member.modelOverride ?? '')
    const effortChanged =
      nextReasoningEffort !== undefined && nextReasoningEffort !== (member.reasoningEffort ?? '')
    const sessionConfigChanged = runtimeChanged || modelChanged || effortChanged

    if (sessionConfigChanged) {
      const oldSessionId = member.binding?.sessionId
      await this.disposeMemberSession(member.id)
      if (oldSessionId) {
        this.dshSessionToMember.delete(oldSessionId)
      }
    }

    const updatePayload: Record<string, unknown> = { memberId: member.id }
    if (params.runtime !== undefined) updatePayload.runtime = nextRuntime
    if (nextDisplayName !== undefined) updatePayload.displayName = nextDisplayName
    if (nextModelOverride !== undefined) updatePayload.modelOverride = nextModelOverride
    if (nextReasoningEffort !== undefined) updatePayload.reasoningEffort = nextReasoningEffort
    if (nextAvatar !== undefined) updatePayload.avatar = nextAvatar

    const stamp = Date.now()
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: 'human',
        idempotencyKey: params.requestId ?? `update-member:${member.id}:${stamp}`,
        opType: 'member/updated',
        payload: updatePayload,
      })
      if (sessionConfigChanged && member.binding !== undefined) {
        this.store.commitOp({
          teamId: team.id,
          actor: 'human',
          idempotencyKey: params.requestId
            ? `${params.requestId}:unbind`
            : `unbind-on-update:${member.id}:${stamp}`,
          opType: 'member/bound',
          payload: { memberId: member.id, binding: null },
        })
      }
    })
    this.emitChange(team.id, ['members'])
    return this.store.getMember(member.id)!
  }

  async deleteMember(params: {
    teamId: string
    memberId: string
    requestId?: string
  }): Promise<void> {
    const member = this.requireMember(params.memberId)
    if (member.teamId !== params.teamId) {
      throw new TeamBuddyError('member/not-found', `Member "${params.memberId}" does not belong to team "${params.teamId}"`)
    }
    if (member.activeRunId) {
      try {
        await this.cancelRun(params.teamId, member.activeRunId)
      } catch {
        // best-effort cancel before removal
      }
    }
    const oldSessionId = member.binding?.sessionId
    this.memberWaitingDirLockBy.delete(member.id)
    await this.disposeMemberSession(member.id)
    if (oldSessionId) {
      this.dshSessionToMember.delete(oldSessionId)
    }
    if (member.worktree) {
      try {
        await this.worktrees.dematerializeWorktreeEntries(
          member.worktree.path,
          memberDirName(member.id),
          member.worktree.managedExcludeEntries,
        )
      } catch {
        // non-fatal cleanup when deleting member
      }
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: 'human',
        idempotencyKey: params.requestId ?? `delete-member:${member.id}:${Date.now()}`,
        opType: 'member/deleted',
        payload: {
          memberId: member.id,
          dmThreadId: member.dmThreadId,
          handle: member.handle,
        },
      })
    })
    this.emitChange(params.teamId, ['members', 'threads', 'messages', 'tasks'])
  }

  async rebuildMemberSession(teamId: string, memberId: string): Promise<Member> {
    const team = this.requireTeam(teamId)
    const member = this.requireMember(memberId)
    const role = await this.resolveRoleForMember(team, member)
    if (this.store.isRoleArchived(teamId, role.id, role.scope)) {
      throw new TeamBuddyError('role/archived', `RolePack "${role.id}" (${role.scope}) is archived; restore the role before rebuilding this member`)
    }
    const oldSessionId = member.binding?.sessionId
    await this.disposeMemberSession(memberId)
    if (oldSessionId) {
      this.dshSessionToMember.delete(oldSessionId)
    }

    // Re-ensure private memory directory and git worktree (especially important after archiving).
    await this.ensureMemberPrivateSpace(team.id, memberId)
    const settings = this.store.getSettings(team.id)
    const wt = await this.worktrees.ensureWorktree({
      teamId: team.id,
      memberId,
      workspacePath: team.workspacePath,
      mode: role.config.workspace.mode,
      branchPrefix: role.config.workspace.branchPrefix,
      customWorktreeRoot: settings.worktreeRoot || undefined,
    })

    const stamp = Date.now()
    const shouldClearMismatchedBinding =
      member.binding !== undefined && member.binding.runtime !== member.runtime
    await this.enqueueWrite(() => {
      if (shouldClearMismatchedBinding) {
        this.store.commitOp({
          teamId,
          actor: 'human',
          idempotencyKey: `unbind-on-rebuild:${memberId}:${stamp}`,
          opType: 'member/bound',
          payload: { memberId, binding: null },
        })
      }
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `worktree-rebound:${memberId}:${wt.branch}:${stamp}`,
        opType: 'member/worktree-bound',
        payload: { memberId, worktree: wt },
      })
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `rebuild-member:${memberId}:${role.packHash}:${stamp}`,
        opType: 'member/updated',
        payload: { memberId, configHash: role.packHash },
      })
      if (member.state === 'error' || member.state === 'archived' || member.state === 'paused') {
        this.store.commitOp({
          teamId,
          actor: 'human',
          idempotencyKey: `recover-on-rebuild:${memberId}:${stamp}`,
          opType: 'member/state-changed',
          payload: { memberId, state: 'idle', clearError: true },
        })
      }
    })
    this.emitChange(teamId, ['members'])
    return this.store.getMember(memberId)!
  }

  // ---- Messaging, Tasks & Approvals APIs ----

  async createThread(params: {
    teamId: string
    title: string
    kind?: ThreadKind
    requestId?: string
  }): Promise<Thread> {
    const team = this.requireTeam(params.teamId)
    const title = params.title.trim()
    if (!title) {
      throw new TeamBuddyError('thread/invalid-title', 'Conversation title must not be empty')
    }
    const kind: ThreadKind = params.kind && params.kind !== 'main' ? params.kind : 'discussion'
    const threadId = `thread-${randomUUID()}`
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: HUMAN_ACTOR_ID,
        idempotencyKey: params.requestId ?? `thread-create:${threadId}`,
        opType: 'thread/started',
        payload: {
          threadId,
          kind,
          title,
          participants: [HUMAN_ACTOR_ID],
        },
      })
    })
    this.emitChange(team.id, ['threads'])
    return this.store.listThreads(team.id).find(t => t.id === threadId)!
  }

  async deleteThread(params: { teamId: string; threadId: string; requestId?: string }): Promise<void> {
    const team = this.requireTeam(params.teamId)
    const thread = this.store.getThread(params.threadId)
    if (!thread || thread.teamId !== team.id) {
      throw new TeamBuddyError('thread/not-found', `Thread "${params.threadId}" not found`)
    }
    if (thread.kind === 'main') {
      throw new TeamBuddyError('thread/cannot-delete-main', 'The project main conversation cannot be deleted')
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: HUMAN_ACTOR_ID,
        idempotencyKey: params.requestId ?? `thread-delete:${params.threadId}:${Date.now()}`,
        opType: 'thread/deleted',
        payload: { threadId: params.threadId },
      })
    })
    this.emitChange(team.id, ['threads', 'messages', 'members'])
  }

  async updateTask(params: {
    teamId: string
    taskId: string
    status?: TaskStatus
    ownerMemberId?: string
    reviewerMemberId?: string
    wakeOwner?: boolean
    requestId?: string
  }): Promise<Task> {
    const team = this.requireTeam(params.teamId)
    const existing = this.store.getTask(params.taskId)
    if (!existing || existing.teamId !== team.id) {
      throw new TeamBuddyError('task/not-found', `Task "${params.taskId}" not found`)
    }
    const isPausing = params.status === 'paused' && existing.status !== 'paused'
    const isResuming = existing.status === 'paused' && params.status === 'in_progress'
    const isWakingOwner = params.wakeOwner === true
    const effectiveStatus =
      params.status !== undefined
        ? params.status
        : isWakingOwner && (existing.status === 'paused' || existing.status === 'blocked')
          ? 'in_progress'
          : undefined
    const isCompleting = effectiveStatus === 'done' && existing.status !== 'done'
    const nextOwnerId = params.ownerMemberId !== undefined ? params.ownerMemberId : existing.ownerMemberId
    const shouldWake = (isResuming || isWakingOwner) && !isPausing && !isCompleting

    const relatedPending = isCompleting
      ? this.store.listPendingDeliveries(team.id).filter(d => d.taskId === existing.id)
      : []
    for (const del of relatedPending) {
      const hold = this.deferredDeliveries.get(del.id)
      if (hold) {
        clearTimeout(hold.timer)
        this.deferredDeliveries.delete(del.id)
      }
    }

    if (shouldWake) {
      this.resetTeamHopGuard(team.id)
    }

    let resumeNoticeWake = false
    await this.enqueueWrite(() => {
      const opKey = params.requestId ?? `task-update:${params.taskId}:${Date.now()}:${randomUUID().slice(0, 6)}`
      if (effectiveStatus !== undefined || params.ownerMemberId !== undefined || params.reviewerMemberId !== undefined) {
        this.store.commitOp({
          teamId: params.teamId,
          actor: HUMAN_ACTOR_ID,
          idempotencyKey: opKey,
          opType: 'task/updated',
          payload: {
            taskId: params.taskId,
            ...(effectiveStatus !== undefined ? { status: effectiveStatus } : {}),
            ...(params.ownerMemberId !== undefined ? { ownerMemberId: params.ownerMemberId } : {}),
            ...(params.reviewerMemberId !== undefined ? { reviewerMemberId: params.reviewerMemberId } : {}),
          },
        })
      }

      for (const del of relatedPending) {
        this.store.commitOp({
          teamId: team.id,
          actor: HUMAN_ACTOR_ID,
          idempotencyKey: `${opKey}:done-del:${del.id}`,
          opType: 'delivery/updated',
          payload: {
            deliveryId: del.id,
            state: 'failed',
            lastError: 'Task marked done by human',
          },
        })
      }

      if (shouldWake && nextOwnerId && nextOwnerId !== HUMAN_ACTOR_ID) {
        const owner = this.store.getMember(nextOwnerId)
        if (owner && owner.state !== 'paused' && owner.state !== 'archived') {
          const hasPendingForTask = this.store
            .listPendingDeliveries(team.id)
            .some(d => d.memberId === owner.id && d.taskId === existing.id)
          if (hasPendingForTask) {
            resumeNoticeWake = true
          } else {
            const mainThreadId = this.store.getMainThread(team.id)?.id ?? existing.threadId
            const messageId = `msg-${randomUUID()}`
            const body = isResuming
              ? `@${owner.handle} Task "${existing.title}" (\`${existing.id}\`) has been resumed by @${HUMAN_ACTOR_ID}. Please continue working on it.`
              : `@${owner.handle} Task "${existing.title}" (\`${existing.id}\`) was woken by @${HUMAN_ACTOR_ID}. Please continue working on it or update its status.`
            this.store.commitOp({
              teamId: team.id,
              actor: HUMAN_ACTOR_ID,
              idempotencyKey: `task-wake-msg:${existing.id}:${Date.now()}:${randomUUID().slice(0, 6)}`,
              opType: 'message/posted',
              payload: {
                messageId,
                threadId: mainThreadId,
                author: HUMAN_ACTOR_ID,
                body,
                mentions: [owner.handle],
                taskId: existing.id,
              },
            })
            this.store.commitOp({
              teamId: team.id,
              actor: 'system',
              idempotencyKey: `task-wake-del:${messageId}:${owner.id}`,
              opType: 'delivery/created',
              payload: {
                deliveryId: `del-${randomUUID()}`,
                memberId: owner.id,
                messageIds: [messageId],
                threadIds: [mainThreadId],
                taskId: existing.id,
                kind: 'task_assigned',
                priority: 0,
                sourceActor: HUMAN_ACTOR_ID,
              },
            })
            resumeNoticeWake = true
          }
        }
      }
    })

    if (isPausing && existing.ownerMemberId && existing.ownerMemberId !== HUMAN_ACTOR_ID) {
      const owner = this.store.getMember(existing.ownerMemberId)
      if (owner?.activeRunId) {
        await this.cancelRun(team.id, owner.activeRunId).catch(() => undefined)
      }
    }

    this.emitChange(params.teamId, shouldWake ? ['tasks', 'messages', 'members'] : ['tasks', 'members'])
    if (resumeNoticeWake) {
      void this.schedulePendingDeliveries(team.id, { triggerByHuman: true })
    }
    if (isCompleting) {
      await this.unlockReadyDependentTasks(team, existing.id, HUMAN_ACTOR_ID)
    }
    return this.store.getTask(params.taskId)!
  }

  async deleteTask(params: { teamId: string; taskId: string; requestId?: string }): Promise<void> {
    const team = this.requireTeam(params.teamId)
    const existing = this.store.getTask(params.taskId)
    if (!existing || existing.teamId !== team.id) {
      throw new TeamBuddyError('task/not-found', `Task "${params.taskId}" not found`)
    }
    if (existing.status !== 'paused') {
      throw new TeamBuddyError('task/must-be-paused', 'Only paused tasks can be removed; pause the task first')
    }
    const relatedPending = this.store.listPendingDeliveries(team.id).filter(d => d.taskId === params.taskId)
    for (const del of relatedPending) {
      const hold = this.deferredDeliveries.get(del.id)
      if (hold) {
        clearTimeout(hold.timer)
        this.deferredDeliveries.delete(del.id)
      }
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: HUMAN_ACTOR_ID,
        idempotencyKey: params.requestId ?? `task-delete:${params.taskId}`,
        opType: 'task/deleted',
        payload: { taskId: params.taskId },
      })
      for (const del of relatedPending) {
        this.store.commitOp({
          teamId: team.id,
          actor: HUMAN_ACTOR_ID,
          idempotencyKey: `${params.requestId ?? `task-delete:${params.taskId}`}:del:${del.id}`,
          opType: 'delivery/updated',
          payload: {
            deliveryId: del.id,
            state: 'failed',
            lastError: 'Task removed by human',
          },
        })
      }
    })
    this.emitChange(team.id, ['tasks', 'threads', 'members'])
  }

  async postHumanMessage(params: {
    teamId: string
    threadId?: string
    body: string
    replyTo?: string
    steer?: boolean
    requestId?: string
  }): Promise<Message> {
    const team = this.requireTeam(params.teamId)
    const threadId = params.threadId ?? this.store.getMainThread(team.id)?.id
    if (!threadId) throw new TeamBuddyError('thread/not-found', 'Main stream thread not initialized')

    const messageId = `msg-${randomUUID()}`
    const mentions = extractMentions(params.body)
    const recipients = this.resolveMessageRecipients(team.id, threadId, 'human', mentions)
    this.resetTeamHopGuard(team.id)

    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: 'human',
        idempotencyKey: params.requestId ?? `human-post:${messageId}`,
        opType: 'message/posted',
        payload: {
          messageId,
          threadId,
          author: 'human',
          body: params.body,
          mentions,
          ...(params.replyTo ? { replyTo: params.replyTo } : {}),
        },
      })

      for (const memberId of recipients) {
        const deliveryId = `del-${randomUUID()}`
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `del-create:${messageId}:${memberId}`,
          opType: 'delivery/created',
          payload: {
            deliveryId,
            memberId,
            messageIds: [messageId],
            threadIds: [threadId],
            kind: 'human_message',
            priority: 0,
            sourceActor: HUMAN_ACTOR_ID,
          },
        })
      }
    })

    this.emitChange(team.id, ['messages', 'threads'])
    if (recipients.length > 0) {
      void this.schedulePendingDeliveries(team.id, { steer: params.steer === true, triggerByHuman: true })
    }
    return this.store.listMessages(team.id, threadId).find(m => m.id === messageId)!
  }

  async createTask(params: {
    teamId: string
    title: string
    description: string
    acceptance: string
    stage?: string
    ownerMemberId?: string
    reviewerMemberId?: string
    workspaceMode?: WorkspaceMode
    requestId?: string
  }): Promise<Task> {
    const team = this.requireTeam(params.teamId)
    const taskId = `task-${randomUUID()}`
    const threadId = this.store.getMainThread(team.id)?.id ?? `thread-main-${team.id}`
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: team.id,
        actor: 'human',
        idempotencyKey: params.requestId ?? `task-create:${taskId}`,
        opType: 'task/created',
        payload: {
          taskId,
          threadId,
          title: params.title,
          description: params.description,
          acceptance: params.acceptance,
          ...(params.stage ? { stage: params.stage } : {}),
          status: params.ownerMemberId ? 'in_progress' : 'open',
          ownerMemberId: params.ownerMemberId,
          reviewerMemberId: params.reviewerMemberId,
          workspaceMode: params.workspaceMode ?? 'worktree',
        },
      })
    })
    this.emitChange(team.id, ['tasks', 'threads'])
    return this.store.getTask(taskId)!
  }

  async reviewTask(params: {
    teamId: string
    taskId: string
    approved: boolean
    reviewerActor: string
    note?: string
    mergeToMain?: boolean
    wakeOwner?: boolean
    requestId?: string
  }): Promise<Task> {
    const team = this.requireTeam(params.teamId)
    const beforeTask = this.store.getTask(params.taskId)
    if (!beforeTask || beforeTask.teamId !== team.id) {
      throw new TeamBuddyError('task/not-found', `Task "${params.taskId}" not found`)
    }

    if (params.reviewerActor === HUMAN_ACTOR_ID) {
      this.resetTeamHopGuard(params.teamId)
    }

    let mergeResult: { targetBranch: string; sourceRef: string; mergeCommitSha: string } | undefined
    if (params.approved && params.mergeToMain) {
      mergeResult = await this.worktrees.mergeCommitIntoMainWorkspace({
        workspacePath: team.workspacePath,
        sourceCommitSha: beforeTask.sourceCommitSha ?? beforeTask.commitSha,
        sourceBranch: beforeTask.sourceBranch ?? beforeTask.branch,
        taskTitle: beforeTask.title,
      })
    }

    const ownerMember =
      beforeTask.ownerMemberId && beforeTask.ownerMemberId !== HUMAN_ACTOR_ID
        ? this.store.getMember(beforeTask.ownerMemberId)
        : undefined
    const canWakeOwner =
      ownerMember !== undefined &&
      ownerMember.id !== params.reviewerActor &&
      ownerMember.state !== 'archived' &&
      ownerMember.state !== 'paused' &&
      ownerMember.state !== 'error'
    // Approved reviews close the task without waking the original owner by default
    // (prevents redundant post-approval handoff loops); callers may opt in via `wakeOwner: true`.
    const shouldWakeOwner = canWakeOwner && (!params.approved || params.wakeOwner === true)

    const reviewerMember =
      params.reviewerActor !== HUMAN_ACTOR_ID ? this.store.getMember(params.reviewerActor) : undefined
    const reviewerLabel =
      params.reviewerActor === HUMAN_ACTOR_ID
        ? `@${HUMAN_ACTOR_ID}`
        : reviewerMember
          ? `@${reviewerMember.handle}`
          : params.reviewerActor

    const mainThreadId = this.store.getMainThread(team.id)?.id ?? beforeTask.threadId
    const stamp = Date.now()
    const opKey = params.requestId ?? `task-review:${params.taskId}:${stamp}`

    const receipt = await this.enqueueWrite(() => {
      const r = this.store.commitOp({
        teamId: params.teamId,
        actor: params.reviewerActor,
        idempotencyKey: opKey,
        opType: 'task/reviewed',
        payload: {
          taskId: params.taskId,
          approved: params.approved,
          reviewerMemberId: params.reviewerActor,
          ...(mergeResult ? { mergeCommitSha: mergeResult.mergeCommitSha } : {}),
          note: params.note,
        },
      })
      if (r.committed && mainThreadId) {
        const noticeId = `msg-${randomUUID()}`
        const ownerMention =
          shouldWakeOwner && ownerMember
            ? `@${ownerMember.handle}`
            : !params.approved && beforeTask.ownerMemberId === HUMAN_ACTOR_ID
              ? `@${HUMAN_ACTOR_ID}`
              : ''
        const mergeLine = mergeResult
          ? `\nMerged into main branch \`${mergeResult.targetBranch}\` (merge commit \`${mergeResult.mergeCommitSha.slice(0, 12)}\`).`
          : ''
        const nextActionHint = params.approved
          ? mergeResult
            ? shouldWakeOwner
              ? 'Deliverables have been merged into the main branch. Only continue if there is an explicit follow-up; do NOT initiate another handoff or @human confirmation if all work is complete.'
              : 'Deliverables have been merged into the main branch and the task is closed.'
            : shouldWakeOwner
              ? 'Review approved. Only continue if there is an uncompleted downstream stage or explicit follow-up; if all work is complete, do NOT initiate another `tb_handoff` or `@human` confirmation.'
              : 'Task approved and closed.'
          : 'Please address the review feedback on your branch, `git commit` the fixes, and re-submit for review.'
        const body = [
          `${ownerMention ? `${ownerMention} ` : ''}Task "${beforeTask.title}" (\`${beforeTask.id}\`) was **${params.approved ? 'APPROVED' : 'REQUESTED CHANGES'}** by ${reviewerLabel}.${mergeLine}`,
          ...(params.note ? ['', `Review note: ${params.note}`] : []),
          '',
          nextActionHint,
        ].join('\n')

        this.store.commitOp({
          teamId: team.id,
          actor: params.reviewerActor,
          idempotencyKey: `${opKey}:review-notice`,
          opType: 'message/posted',
          payload: {
            messageId: noticeId,
            threadId: mainThreadId,
            author: params.reviewerActor,
            body,
            mentions:
              shouldWakeOwner && ownerMember
                ? [ownerMember.handle.toLowerCase()]
                : !params.approved && beforeTask.ownerMemberId === HUMAN_ACTOR_ID
                  ? [HUMAN_ACTOR_ID]
                  : [],
            taskId: beforeTask.id,
          },
        })

        if (shouldWakeOwner && ownerMember) {
          this.store.commitOp({
            teamId: team.id,
            actor: 'system',
            idempotencyKey: `del-create:${noticeId}:${ownerMember.id}`,
            opType: 'delivery/created',
            payload: {
              deliveryId: `del-${randomUUID()}`,
              memberId: ownerMember.id,
              messageIds: [noticeId],
              threadIds: [mainThreadId],
              taskId: beforeTask.id,
              kind: 'review_feedback',
              priority: params.reviewerActor === HUMAN_ACTOR_ID ? 0 : 1,
              sourceActor: params.reviewerActor,
            },
          })
        }
      }
      return r
    })

    this.emitChange(params.teamId, ['tasks', 'messages', 'threads'])
    if (receipt.committed) {
      const reviewerHandle =
        params.reviewerActor === HUMAN_ACTOR_ID
          ? HUMAN_ACTOR_ID
          : reviewerMember?.handle ?? params.reviewerActor
      await this.recordTeamSummary(team, {
        kind: 'task_reviewed',
        actor: params.reviewerActor,
        actorHandle: reviewerHandle,
        stage: beforeTask.stage,
        taskId: beforeTask.id,
        title: beforeTask.title,
        summary: `${params.approved ? 'Approved' : 'Requested changes on'} task "${beforeTask.title}"${ownerMember ? ` (owner @${ownerMember.handle})` : ''}${params.note ? ` — ${params.note}` : ''}`,
        artifacts: beforeTask.artifacts,
        branch: beforeTask.sourceBranch ?? beforeTask.branch,
        commitSha: beforeTask.sourceCommitSha ?? beforeTask.commitSha,
      })
      if (params.approved && beforeTask.stage === 'contract') {
        await this.recordTeamSummary(team, {
          kind: 'contract_approved',
          actor: params.reviewerActor,
          actorHandle: reviewerHandle,
          stage: 'contract',
          taskId: beforeTask.id,
          title: beforeTask.title,
          summary: `Contract "${beforeTask.title}" approved by @${reviewerHandle}${params.note ? ` — ${params.note}` : ''}`,
          artifacts: beforeTask.artifacts,
          branch: beforeTask.sourceBranch ?? beforeTask.branch,
          commitSha: beforeTask.sourceCommitSha ?? beforeTask.commitSha,
        })
      }
      if (mergeResult) {
        await this.recordTeamSummary(team, {
          kind: 'task_merged',
          actor: params.reviewerActor,
          actorHandle: reviewerHandle,
          stage: beforeTask.stage,
          taskId: beforeTask.id,
          title: beforeTask.title,
          summary: `Merged task "${beforeTask.title}" into main branch ${mergeResult.targetBranch} (${mergeResult.mergeCommitSha.slice(0, 12)})`,
          artifacts: beforeTask.artifacts,
          branch: mergeResult.targetBranch,
          commitSha: mergeResult.mergeCommitSha,
        })
      }
    }
    if (receipt.committed && shouldWakeOwner) {
      void this.schedulePendingDeliveries(team.id, { triggerByHuman: params.reviewerActor === HUMAN_ACTOR_ID })
    }
    if (receipt.committed && params.approved) {
      await this.unlockReadyDependentTasks(team, beforeTask.id, params.reviewerActor)
    }
    return this.store.getTask(params.taskId)!
  }

  async mergeTaskToMain(params: {
    teamId: string
    taskId: string
    requestId?: string
  }): Promise<Task> {
    const team = this.requireTeam(params.teamId)
    const task = this.store.getTask(params.taskId)
    if (!task || task.teamId !== team.id) {
      throw new TeamBuddyError('task/not-found', `Task "${params.taskId}" not found`)
    }
    if (task.mergeCommitSha) {
      return task
    }
    const sourceCommitSha = task.sourceCommitSha ?? task.commitSha
    const sourceBranch = task.sourceBranch ?? task.branch
    if (!sourceCommitSha && !sourceBranch) {
      throw new TeamBuddyError(
        'worktree/missing-merge-ref',
        `Task "${task.title}" has no committed branch or commit SHA to merge.`,
      )
    }

    this.resetTeamHopGuard(team.id)
    const mergeResult = await this.worktrees.mergeCommitIntoMainWorkspace({
      workspacePath: team.workspacePath,
      sourceCommitSha,
      sourceBranch,
      taskTitle: task.title,
    })

    const mainThreadId = this.store.getMainThread(team.id)?.id ?? task.threadId
    const opKey = params.requestId ?? `task-merge-main:${task.id}:${mergeResult.mergeCommitSha}`
    await this.enqueueWrite(() => {
      const r = this.store.commitOp({
        teamId: team.id,
        actor: HUMAN_ACTOR_ID,
        idempotencyKey: opKey,
        opType: 'task/updated',
        payload: {
          taskId: task.id,
          mergeCommitSha: mergeResult.mergeCommitSha,
          ...(task.status === 'review' ? { status: 'done' } : {}),
        },
      })
      if (r.committed && mainThreadId) {
        this.store.commitOp({
          teamId: team.id,
          actor: HUMAN_ACTOR_ID,
          idempotencyKey: `${opKey}:merge-notice`,
          opType: 'message/posted',
          payload: {
            messageId: `msg-${randomUUID()}`,
            threadId: mainThreadId,
            author: HUMAN_ACTOR_ID,
            body: `Task "${task.title}" (\`${task.id}\`) merged into main branch \`${mergeResult.targetBranch}\` (source \`${sourceBranch ?? sourceCommitSha?.slice(0, 12)}\`, merge commit \`${mergeResult.mergeCommitSha.slice(0, 12)}\`).`,
            mentions: [],
            taskId: task.id,
          },
        })
      }
    })
    this.emitChange(team.id, ['tasks', 'messages', 'threads'])
    await this.recordTeamSummary(team, {
      kind: 'task_merged',
      actor: HUMAN_ACTOR_ID,
      actorHandle: HUMAN_ACTOR_ID,
      stage: task.stage,
      taskId: task.id,
      title: task.title,
      summary: `Merged task "${task.title}" into main branch ${mergeResult.targetBranch} (source ${sourceBranch ?? sourceCommitSha?.slice(0, 12) ?? 'HEAD'}, merge ${mergeResult.mergeCommitSha.slice(0, 12)})`,
      artifacts: task.artifacts,
      branch: mergeResult.targetBranch,
      commitSha: mergeResult.mergeCommitSha,
    })
    if (task.status === 'review') {
      await this.unlockReadyDependentTasks(team, task.id, HUMAN_ACTOR_ID)
    }
    return this.store.getTask(task.id)!
  }

  private async expireStaleApprovals(teamId: string): Promise<boolean> {
    const nowMs = Date.now()
    const pending = this.store.listApprovals(teamId, true)
    if (pending.length === 0) return false
    const runsById = new Map(this.store.listRuns(teamId).map(r => [r.id, r]))
    const expired = pending.filter(a => {
      const expiresMs = Date.parse(a.expiresAt)
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) return true
      const run = runsById.get(a.runId)
      if (run && run.status !== 'running' && run.status !== 'starting' && run.status !== 'queued') {
        return true
      }
      return false
    })
    if (expired.length === 0) return false
    await this.enqueueWrite(() => {
      for (const item of expired) {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `approval-timeout:${item.id}`,
          opType: 'approval/decided',
          payload: {
            approvalId: item.id,
            state: 'timed_out',
            decidedBy: 'system',
          },
        })
      }
    })
    this.emitChange(teamId, ['approvals', 'members'])
    return true
  }

  async decideApproval(params: {
    teamId: string
    approvalId: string
    decision: PermissionDecision
    decidedBy?: string
    requestId?: string
  }): Promise<Approval> {
    await this.expireStaleApprovals(params.teamId)
    const approvals = this.store.listApprovals(params.teamId)
    const target = approvals.find(a => a.id === params.approvalId)
    if (!target) throw new TeamBuddyError('approval/not-found', `Approval "${params.approvalId}" not found`)
    if (target.state !== 'pending') {
      return target
    }

    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: params.decidedBy ?? 'human',
        idempotencyKey: params.requestId ?? `approval-decide:${params.approvalId}`,
        opType: 'approval/decided',
        payload: {
          approvalId: params.approvalId,
          state: params.decision,
          decidedBy: params.decidedBy ?? 'human',
        },
      })
    })

    const active = this.activeSessions.get(target.memberId)
    if (active?.session.respondPermission) {
      await active.session.respondPermission(target.id, params.decision)
    }

    this.emitChange(params.teamId, ['approvals', 'members'])
    const approvalTeam = this.store.getTeam(params.teamId)
    if (approvalTeam) {
      const targetMember = this.store.getMember(target.memberId)
      const decider = params.decidedBy ?? HUMAN_ACTOR_ID
      const deciderMember = decider === HUMAN_ACTOR_ID ? undefined : this.store.getMember(decider)
      await this.recordTeamSummary(approvalTeam, {
        kind: 'approval_decided',
        actor: decider,
        actorHandle: decider === HUMAN_ACTOR_ID ? HUMAN_ACTOR_ID : deciderMember?.handle ?? decider,
        title: `Approval ${params.decision}: ${target.action}`,
        summary: `Approval for @${targetMember?.handle ?? target.memberId} (${target.action}: ${target.summary}) -> ${params.decision}`,
      })
    }
    return this.store.listApprovals(params.teamId).find(a => a.id === params.approvalId)!
  }

  async cancelRun(teamId: string, runId: string): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.teamId !== teamId) throw new TeamBuddyError('run/not-found', `Run "${runId}" not found`)
    const active = this.activeSessions.get(run.memberId)
    if (active) {
      await active.adapter.cancel(active.session)
    }
    if (run.status === 'running' || run.status === 'starting' || run.status === 'queued') {
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId,
          actor: 'human',
          idempotencyKey: `run-cancel:${runId}`,
          opType: 'run/ended',
          payload: { runId, memberId: run.memberId, status: 'cancelled' },
        })
      })
      this.emitChange(teamId, ['runs', 'members'])
    }
  }

  async emergencyStop(teamId: string): Promise<void> {
    await this.updateSettings(teamId, { emergencyStopped: true })
    const runs = this.store.listRuns(teamId).filter(r => r.status === 'running' || r.status === 'starting')
    for (const run of runs) {
      await this.cancelRun(teamId, run.id)
    }
  }

  async resumeScheduling(teamId: string): Promise<void> {
    this.resetTeamHopGuard(teamId)
    await this.updateSettings(teamId, { emergencyStopped: false })
    void this.schedulePendingDeliveries(teamId)
  }

  async updateSettings(teamId: string, patch: Partial<TeamSettings>): Promise<TeamSettings> {
    const team = this.requireTeam(teamId)
    let effectivePatch: Partial<TeamSettings> = patch
    if (typeof patch.workflowContent === 'string') {
      const trimmed = patch.workflowContent.trim()
      if (trimmed.length > 0) {
        await writeTeamWorkflowContent(team.workspacePath, patch.workflowContent)
      }
    } else if (patch.workflowTemplate && patch.workflowTemplate !== 'custom') {
      const tpl = await getWorkflowTemplate(this.workflowTemplatesDir, patch.workflowTemplate)
      const templateBody = tpl?.content ?? getBuiltinWorkflowTemplate(patch.workflowTemplate)
      await writeTeamWorkflowContent(team.workspacePath, templateBody)
      effectivePatch = { ...patch, workflowContent: templateBody }
    }
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `settings:${teamId}:${Date.now()}:${randomUUID().slice(0, 8)}`,
        opType: 'settings/updated',
        payload: { settings: effectivePatch },
      })
    })
    this.emitChange(teamId, ['settings'])
    return this.store.getSettings(teamId)
  }

  async probeHealth(): Promise<HealthSnapshot> {
    if (this.probeInFlight) {
      return this.probeInFlight
    }
    const run = (async (): Promise<HealthSnapshot> => {
      const [dsh, codex, antigravity, claude, qoder] = await Promise.all([
        this.probeSingleRuntime('dsh'),
        this.probeSingleRuntime('codex'),
        this.probeSingleRuntime('antigravity'),
        this.probeSingleRuntime('claude'),
        this.probeSingleRuntime('qoder'),
      ])
      const runtimes: Record<RuntimeKind, RuntimeProbeResult> = { dsh, codex, antigravity, claude, qoder }
      for (const [k, v] of Object.entries(runtimes) as Array<[RuntimeKind, RuntimeProbeResult]>) {
        this.healthCache.set(k, v)
      }
      this.lastHealthProbeAt = Date.now()
      // Warm up runtime model lists asynchronously for available adapters (never blocks probeHealth).
      if (!this.disposed) {
        for (const kind of ['dsh', 'codex', 'antigravity', 'claude', 'qoder'] as const) {
          const cached = this.runtimeModelsCache.get(kind)
          const needsWarmup = !cached || cached.fetchedAtMs === 0
          if (runtimes[kind].available && needsWarmup) {
            const adapter = this.adapters.get(kind)
            if (typeof adapter?.listModels === 'function') {
              void this.fetchRuntimeModelsSingle(kind, false).catch(() => undefined)
            }
          }
        }
      }
      return {
        dshVersion: this.dshVersion,
        dshCompatible: this.dshVersion.startsWith('0.2.2'),
        ...(this.bridgeServer.endpoint ? { bridgeEndpoint: this.bridgeServer.endpoint } : {}),
        sqlitePath: this.store.dbPath,
        sqliteOk: this.disposed ? false : this.store.checkIntegrity(),
        runtimes,
      }
    })()
    this.probeInFlight = run
    try {
      return await run
    } finally {
      if (this.probeInFlight === run) {
        this.probeInFlight = undefined
      }
    }
  }

  private async probeSingleRuntime(kind: RuntimeKind): Promise<RuntimeProbeResult> {
    const adapter = this.adapters.get(kind)
    if (!adapter) {
      return {
        runtime: kind,
        available: false,
        capabilities: [],
        guidance: `Adapter "${kind}" is not registered in this host.`,
        checkedAt: new Date().toISOString(),
      }
    }
    return adapter.probe({ dshVersion: this.dshVersion })
  }

  private async fetchRuntimeModelsSingle(kind: RuntimeKind, forceRefresh: boolean): Promise<RuntimeModelsEntry> {
    const now = Date.now()
    const cached = this.runtimeModelsCache.get(kind)
    if (!forceRefresh && cached) {
      const ttl = cached.entry.error ? TeamBuddyEngine.MODEL_ERROR_CACHE_TTL_MS : TeamBuddyEngine.MODEL_CACHE_TTL_MS
      if (cached.fetchedAtMs > 0 && now - cached.fetchedAtMs < ttl) {
        return cached.entry
      }
      // If we have a persisted disk snapshot (fetchedAtMs === 0) and a background refresh is NOT explicitly forced,
      // return the last-known-good list immediately and trigger a non-blocking background refresh!
      if (cached.fetchedAtMs === 0 && cached.entry.models.length > 0 && !this.runtimeModelsInFlight.has(kind)) {
        void this.fetchRuntimeModelsSingle(kind, true).catch(() => undefined)
        return cached.entry
      }
    }

    const existingFlight = this.runtimeModelsInFlight.get(kind)
    if (existingFlight && !forceRefresh) {
      return existingFlight
    }

    const adapter = this.adapters.get(kind)
    if (!adapter || typeof adapter.listModels !== 'function') {
      const entry: RuntimeModelsEntry = {
        runtime: kind,
        models: [],
        fetchedAt: new Date().toISOString(),
        ...(!adapter ? { error: `Adapter "${kind}" is not registered in this host.` } : {}),
      }
      this.runtimeModelsCache.set(kind, { entry, fetchedAtMs: Date.now() })
      return entry
    }

    const run = (async (): Promise<RuntimeModelsEntry> => {
      try {
        const models = await adapter.listModels!({ dshVersion: this.dshVersion })
        const prevModels = this.runtimeModelsCache.get(kind)?.entry.models ?? []
        const effectiveModels = models.length > 0 ? models : prevModels
        const entry: RuntimeModelsEntry = {
          runtime: kind,
          models: effectiveModels,
          fetchedAt: new Date().toISOString(),
        }
        this.runtimeModelsCache.set(kind, { entry, fetchedAtMs: Date.now() })
        if (effectiveModels.length > 0) {
          void this.persistRuntimeModelsCache()
        }
        return entry
      } catch (error) {
        const prev = this.runtimeModelsCache.get(kind)?.entry
        const preservedModels = prev && prev.models.length > 0 ? prev.models : []
        const entry: RuntimeModelsEntry = {
          runtime: kind,
          models: preservedModels,
          fetchedAt: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error),
        }
        this.runtimeModelsCache.set(kind, { entry, fetchedAtMs: Date.now() })
        return entry
      }
    })()

    this.runtimeModelsInFlight.set(kind, run)
    try {
      return await run
    } finally {
      if (this.runtimeModelsInFlight.get(kind) === run) {
        this.runtimeModelsInFlight.delete(kind)
      }
    }
  }

  async listRuntimeModels(
    opts: { readonly runtime?: RuntimeKind; readonly refresh?: boolean } = {},
  ): Promise<RuntimeModelsSnapshot> {
    const forceRefresh = opts.refresh === true
    const targets: readonly RuntimeKind[] = opts.runtime
      ? [opts.runtime]
      : ['dsh', 'codex', 'antigravity', 'claude', 'qoder']
    await Promise.all(targets.map(kind => this.fetchRuntimeModelsSingle(kind, forceRefresh)))

    const empty = (runtime: RuntimeKind): RuntimeModelsEntry => ({
      runtime,
      models: [],
      fetchedAt: '',
    })
    return {
      dsh: this.runtimeModelsCache.get('dsh')?.entry ?? empty('dsh'),
      codex: this.runtimeModelsCache.get('codex')?.entry ?? empty('codex'),
      antigravity: this.runtimeModelsCache.get('antigravity')?.entry ?? empty('antigravity'),
      claude: this.runtimeModelsCache.get('claude')?.entry ?? empty('claude'),
      qoder: this.runtimeModelsCache.get('qoder')?.entry ?? empty('qoder'),
    }
  }

  async getSnapshot(teamId: string): Promise<TeamSnapshot> {
    const team = this.requireTeam(teamId)
    await this.ensureMemberDmThreads(teamId)
    const archivedKeys = this.store.getArchivedRoleKeys(teamId)
    const roles = (await this.rolePacks.listAllScopedRoles(team.workspacePath, team.id)).map(r => ({
      ...r,
      archived: archivedKeys.has(`${r.scope}:${r.id}`),
    }))
    const health = this.healthCache.size === 5
      ? {
          dshVersion: this.dshVersion,
          dshCompatible: this.dshVersion.startsWith('0.2.2'),
          ...(this.bridgeServer.endpoint ? { bridgeEndpoint: this.bridgeServer.endpoint } : {}),
          sqlitePath: this.store.dbPath,
          sqliteOk: this.store.checkIntegrity(),
          runtimes: {
            dsh: this.healthCache.get('dsh')!,
            codex: this.healthCache.get('codex')!,
            antigravity: this.healthCache.get('antigravity')!,
            claude: this.healthCache.get('claude')!,
            qoder: this.healthCache.get('qoder')!,
          },
        }
      : await this.probeHealth()

    if (
      !this.disposed &&
      !this.probeInFlight &&
      this.healthCache.size === 5 &&
      Date.now() - this.lastHealthProbeAt >= TeamBuddyEngine.FAILED_HEALTH_RETRY_MS
    ) {
      const hasUnavailable = (['dsh', 'codex', 'antigravity', 'claude', 'qoder'] as const).some(
        kind => this.healthCache.get(kind)?.available === false,
      )
      if (hasUnavailable) {
        const before = {
          dsh: this.healthCache.get('dsh')?.available,
          codex: this.healthCache.get('codex')?.available,
          antigravity: this.healthCache.get('antigravity')?.available,
          claude: this.healthCache.get('claude')?.available,
          qoder: this.healthCache.get('qoder')?.available,
        }
        void this.probeHealth()
          .then(next => {
            if (this.disposed) return
            if (
              next.runtimes.dsh.available !== before.dsh ||
              next.runtimes.codex.available !== before.codex ||
              next.runtimes.antigravity.available !== before.antigravity ||
              next.runtimes.claude.available !== before.claude ||
              next.runtimes.qoder.available !== before.qoder
            ) {
              this.emitChange(teamId, ['settings'])
            }
          })
          .catch(() => undefined)
      }
    }

    const pausedTaskIds = new Set(
      this.store
        .listTasks(teamId)
        .filter(t => t.status === 'paused')
        .map(t => t.id),
    )
    const pendingAll = this.store
      .listPendingDeliveries(teamId)
      .filter(d => !this.deferredDeliveries.has(d.id) && (!d.taskId || !pausedTaskIds.has(d.taskId)))
    const pendingByMember = new Map<string, Delivery[]>()
    for (const del of pendingAll) {
      const list = pendingByMember.get(del.memberId) ?? []
      list.push(del)
      pendingByMember.set(del.memberId, list)
    }
    const members = this.store.listMembers(teamId).map(m => {
      const waitingBy = this.memberWaitingDirLockBy.get(m.id)
      const memberPending = pendingByMember.get(m.id) ?? []
      const plan =
        memberPending.length > 0 ? this.planPendingBucketsForMember(teamId, m.id, memberPending) : undefined
      const pendingBuckets = plan ? plan.allBuckets.map(toQueuedBucketPreview) : []
      const pendingQueueCount = pendingBuckets.length
      return {
        ...m,
        ...(waitingBy ? { waitingDirLockBy: waitingBy } : {}),
        ...(pendingQueueCount > 0 ? { pendingQueueCount, pendingBuckets } : {}),
      }
    })
    await this.expireStaleApprovals(teamId)
    const settings = this.store.getSettings(teamId)
    const projectSpecContent = await readProjectSpecContent(team.workspacePath)
    const workflowContent = await readTeamWorkflowContent(team.workspacePath, settings, this.workflowTemplatesDir)
    const workflowTemplates = await listWorkflowTemplates(this.workflowTemplatesDir)
    const workspaceIsGitRepo = await this.worktrees.isGitRepoRoot(team.workspacePath)

    return {
      version: this.store.getChangeVersion(),
      team,
      teams: this.store.listTeams(),
      members,
      threads: this.store.listThreads(teamId),
      messages: this.store.listMessages(teamId),
      tasks: this.store.listTasks(teamId),
      roles,
      runs: this.store.listRuns(teamId),
      approvals: this.store.listApprovals(teamId),
      settings,
      projectSpecContent,
      workflowContent,
      workflowTemplates,
      workspaceIsGitRepo,
      tokenUsage: this.store.getTeamTokenUsage(teamId),
      health,
    }
  }

  // ---- Shared `tb_*` Tool Handler (Native DSH + External MCP Bridge) ----

  private checkMemberBridgeAccess(memberId: string, toolName: string): { allowed: boolean; reason?: string } {
    const member = this.store.getMember(memberId)
    if (!member) return { allowed: false, reason: 'Member does not exist' }
    if (member.state === 'archived' || member.state === 'paused') {
      return { allowed: false, reason: `Member is ${member.state}` }
    }
    const isWrite = [
      'tb_post',
      'tb_reply',
      'tb_dm',
      'tb_task_create',
      'tb_task_claim',
      'tb_task_update',
      'tb_handoff',
      'tb_verify_run',
      'tb_blackboard_post',
      'tb_file_lock',
      'tb_file_unlock',
    ].includes(toolName)
    if (isWrite && !member.activeRunId) {
      return { allowed: false, reason: 'Mutating tb_* tool calls require an active run' }
    }
    return { allowed: true }
  }

  private normalizeStringList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return []
    return [...new Set(raw.map(item => String(item ?? '').trim()).filter(Boolean))]
  }

  private normalizeChecklist(raw: unknown): AcceptanceChecklistItem[] | undefined {
    if (!Array.isArray(raw)) return undefined
    const out: AcceptanceChecklistItem[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const obj = entry as Record<string, unknown>
      const item = String(obj.item ?? '').trim()
      const status = String(obj.status ?? '').trim()
      if (!item || (status !== 'pass' && status !== 'warn' && status !== 'fail')) continue
      const evidence = typeof obj.evidence === 'string' && obj.evidence.trim() ? obj.evidence.trim() : undefined
      out.push({ item, status, ...(evidence ? { evidence } : {}) })
    }
    return out
  }

  private async getMemberTriadTrack(team: Team, member: Member): Promise<TriadTrack | undefined> {
    try {
      const role = await this.resolveRoleForMember(team, member)
      return role.config.triadTrack
    } catch {
      return undefined
    }
  }

  private async assertValidatorTestFilesExist(
    worktreePath: string,
    workspacePath: string,
    files: readonly string[],
  ): Promise<void> {
    for (const rel of files) {
      const normalized = rel.replaceAll('\\', '/').trim()
      if (!normalized) continue
      const checkIn = async (root: string): Promise<boolean> => {
        try {
          const target = assertInsideRoot(resolve(root), resolve(root, normalized))
          return (await stat(target)).isFile()
        } catch {
          return false
        }
      }
      const existsInWt = await checkIn(worktreePath)
      const existsInWs = existsInWt || (worktreePath !== workspacePath && (await checkIn(workspacePath)))
      if (!existsInWs) {
        throw new TeamBuddyError(
          'verify/missing-test-file',
          `Independent validator test file "${normalized}" was not found on disk.`,
          'Create and commit the independent test file in your worktree before running tb_verify_run or approving.',
        )
      }
    }
  }

  private buildEvidencePatchFromArgs(args: Readonly<Record<string, unknown>>): VerificationEvidence | undefined {
    const checklist = this.normalizeChecklist(args.checklist)
    const validatorTestFiles =
      args.validatorTestFiles !== undefined ? this.normalizeStringList(args.validatorTestFiles) : undefined
    const auditSummary =
      typeof args.auditSummary === 'string' && args.auditSummary.trim() ? args.auditSummary.trim() : undefined
    const risks = args.risks !== undefined ? this.normalizeStringList(args.risks) : undefined

    if (
      checklist === undefined &&
      validatorTestFiles === undefined &&
      auditSummary === undefined &&
      risks === undefined
    ) {
      return undefined
    }
    return {
      ...(checklist !== undefined ? { checklist } : {}),
      ...(validatorTestFiles !== undefined ? { validatorTestFiles } : {}),
      ...(auditSummary !== undefined ? { auditSummary } : {}),
      ...(risks !== undefined ? { risks } : {}),
    }
  }

  private async enforceTriadGates(params: {
    readonly team: Team
    readonly settings: TeamSettings
    readonly caller: Member
    readonly target?: Member
    readonly toHuman?: boolean
    readonly task?: Task
    readonly action: 'approve' | 'request_changes' | 'handoff'
    readonly nextStage?: string
    readonly evidencePatch?: VerificationEvidence
    readonly debateRound?: number
  }): Promise<VerificationEvidence | undefined> {
    if (params.settings.workflowTemplate !== 'triad-contract') {
      return params.evidencePatch
    }

    const callerTrack = await this.getMemberTriadTrack(params.team, params.caller)
    const targetTrack = params.target ? await this.getMemberTriadTrack(params.team, params.target) : undefined
    const maxDebateRounds = params.settings.maxDebateRounds || 2

    // 1. Intra-role adversarial debate guardrails:
    //    - Strictly forbidden for Builders (builder -> builder debate or debateRound on builder).
    //    - Bounded by maxDebateRounds for Auditors and Validators.
    if (callerTrack === 'builder' && (targetTrack === 'builder' || params.debateRound !== undefined)) {
      throw new TeamBuddyError(
        'triad/builder-debate-forbidden',
        'Intra-role adversarial debate is disabled for Builder members. Builders work on distinct subtasks and escalate design questions via an Auditor review task.',
        'Hand off or submit a review task to an Auditor instead of debating directly with another Builder.',
      )
    }
    if (params.debateRound !== undefined) {
      if (callerTrack !== 'auditor' && callerTrack !== 'validator') {
        throw new TeamBuddyError(
          'triad/debate-not-allowed',
          `Intra-role adversarial debate is only enabled for Auditor and Validator tracks (current track: ${callerTrack ?? 'none'}).`,
        )
      }
      if (params.debateRound > maxDebateRounds) {
        throw new TeamBuddyError(
          'triad/debate-limit-exceeded',
          `Intra-role debate round ${params.debateRound} exceeds maxDebateRounds (${maxDebateRounds}). Converge into a single unified deliverable now.`,
          'Synthesize the final consensus artifact and submit it without further debate rounds.',
        )
      }
    }

    const mergedEvidence: VerificationEvidence = {
      ...(params.task?.verificationEvidence ?? {}),
      ...(params.evidencePatch ?? {}),
    }

    const isValidatorIntraDebate =
      params.action === 'handoff' && callerTrack === 'validator' && targetTrack === 'validator'
    const isValidatorRejectToBuilder =
      params.action === 'request_changes' || (params.action === 'handoff' && targetTrack === 'builder')

    // 2. Validator release gate:
    //    Enforced when a Validator approves a task or hands off from validate -> final_audit / auditor / human.
    const isValidatorRelease =
      !isValidatorIntraDebate &&
      !isValidatorRejectToBuilder &&
      (callerTrack === 'validator' || params.task?.stage === 'validate') &&
      (params.action === 'approve' ||
        (params.action === 'handoff' &&
          (params.nextStage === 'final_audit' || targetTrack === 'auditor' || params.toHuman === true)))

    if (isValidatorRelease) {
      if (params.settings.verificationCommands.length > 0) {
        if (!mergedEvidence.commands || mergedEvidence.commands.length === 0 || mergedEvidence.allPassed !== true) {
          throw new TeamBuddyError(
            'triad/verification-required',
            'Validator release requires passing Host objective verification evidence (`tb_verify_run`) before approving or handing off to Auditor.',
            'Call `tb_verify_run({ requestId, taskId, validatorTestFiles? })` and ensure all configured verification commands exit with code 0.',
          )
        }
      }
      if (params.settings.requireValidatorTests) {
        const testFiles = mergedEvidence.validatorTestFiles ?? []
        if (testFiles.length === 0) {
          throw new TeamBuddyError(
            'triad/validator-tests-required',
            'This Triad project requires independent Validator test files (`requireValidatorTests: true`).',
            'Create independent verification test file(s) and pass their relative paths in `tb_verify_run(validatorTestFiles: [...])` or `validatorTestFiles`.',
          )
        }
        await this.assertValidatorTestFilesExist(
          params.caller.worktree?.path ?? params.team.workspacePath,
          params.team.workspacePath,
          testFiles,
        )
      }
      const checklist = mergedEvidence.checklist ?? []
      if (checklist.length === 0) {
        throw new TeamBuddyError(
          'triad/checklist-required',
          'Validator release requires a structured acceptance `checklist` (`[{ item, status, evidence }]`).',
          'Pass every acceptance criterion with status "pass" / "warn" / "fail" and concrete evidence.',
        )
      }
      const failedItems = checklist.filter(c => c.status === 'fail')
      if (failedItems.length > 0) {
        throw new TeamBuddyError(
          'triad/checklist-has-failures',
          `Cannot approve/advance while ${failedItems.length} acceptance checklist item(s) have status "fail" (${failedItems.map(i => i.item).join('; ')}).`,
          'Use `tb_task_update(action: "request_changes")` to return the defects to the Builder.',
        )
      }
    }

    // 3. Auditor Final Audit release gate:
    //    Enforced when Auditor submits final_audit to @human (NOT triggered on upfront `contract` sign-off).
    const isContractStage = params.nextStage === 'contract' || params.task?.stage === 'contract'
    const isAuditorFinalRelease =
      !isContractStage &&
      callerTrack === 'auditor' &&
      params.action !== 'request_changes' &&
      (params.toHuman === true || params.nextStage === 'final_audit' || params.task?.stage === 'final_audit')

    if (isAuditorFinalRelease) {
      if (params.settings.verificationCommands.length > 0 && mergedEvidence.allPassed !== true) {
        throw new TeamBuddyError(
          'triad/final-audit-missing-verification',
          'Auditor cannot submit final audit to @human without passing Host verification evidence (`tb_verify_run`).',
          'Ensure the Validator completed `tb_verify_run` with all configured commands passing before final audit.',
        )
      }
      if (params.settings.requireValidatorTests && (!mergedEvidence.validatorTestFiles || mergedEvidence.validatorTestFiles.length === 0)) {
        throw new TeamBuddyError(
          'triad/final-audit-missing-validator-tests',
          'Auditor cannot submit final audit to @human without recorded independent Validator test files.',
        )
      }
      const checklist = mergedEvidence.checklist ?? []
      if (checklist.length === 0 || checklist.some(c => c.status === 'fail')) {
        throw new TeamBuddyError(
          'triad/final-audit-checklist-invalid',
          'Auditor final audit requires a non-empty acceptance checklist with zero "fail" items.',
        )
      }
      if (!mergedEvidence.auditSummary || mergedEvidence.auditSummary.trim().length === 0) {
        throw new TeamBuddyError(
          'triad/audit-summary-required',
          'Auditor final audit submission to @human requires a concise `auditSummary` (and optional `risks`) so the human reviewer can decide quickly.',
          'Pass `auditSummary` (e.g. key changes, verification coverage, and residual risks) in `tb_handoff` or `tb_task_update`.',
        )
      }
    }

    return Object.keys(mergedEvidence).length > 0 ? mergedEvidence : undefined
  }

  private resolveActorHandle(teamId: string, rawHandle: unknown): { actorId?: string; member?: Member; error?: string } {
    const cleaned = String(rawHandle ?? '').trim().replace(/^@/, '')
    if (!cleaned) return {}
    if (isHumanHandle(cleaned)) return { actorId: HUMAN_ACTOR_ID }
    const m = this.store.getMember(cleaned) ?? this.store.getMemberByHandle(teamId, cleaned)
    if (!m) return { error: `Member "@${cleaned}" not found` }
    if (m.state === 'archived') return { error: `Member "@${m.handle}" is archived` }
    return { actorId: m.id, member: m }
  }

  private async assertWorktreeCommittedForSync(
    member: Member,
  ): Promise<{ branch?: string; commitSha?: string; isGitRepo: boolean }> {
    if (!member.worktree) return { isGitRepo: false }
    if (member.worktree.managedExcludeEntries.length > 0) {
      await this.worktrees.assertNoManagedPollutionInGit(member.worktree.path, member.worktree.managedExcludeEntries)
    }
    const commitState = await this.worktrees.inspectWorktreeCommitState(
      member.worktree.path,
      member.worktree.managedExcludeEntries,
    )
    if (member.worktree.mode === 'worktree' && commitState.isGitRepo && !commitState.clean) {
      const sample = commitState.dirtyFiles.slice(0, 6).join(', ')
      const extra = commitState.dirtyFiles.length > 6 ? ` (+${commitState.dirtyFiles.length - 6} more)` : ''
      throw new TeamBuddyError(
        'worktree/uncommitted-changes',
        `Worktree "${member.worktree.path}" has uncommitted changes (${sample}${extra}).`,
        'Save your deliverables via `git add` and `git commit` on your worktree branch before submitting or handing off so downstream teammates and reviewers can inspect or merge the commit.',
      )
    }
    if (!commitState.isGitRepo) {
      return { isGitRepo: false }
    }
    const fallbackBranch =
      member.worktree.branch && member.worktree.branch.toUpperCase() !== 'HEAD' ? member.worktree.branch : undefined
    const resolvedBranch = commitState.branch || fallbackBranch
    return {
      isGitRepo: true,
      ...(resolvedBranch ? { branch: resolvedBranch } : {}),
      ...(commitState.commitSha ? { commitSha: commitState.commitSha } : {}),
    }
  }

  private getOrCreateHopGuard(teamId: string): TeamHopGuardState {
    let state = this.teamHopGuards.get(teamId)
    if (!state) {
      state = { noProgressHops: 0, totalAutoHops: 0, countedRunIds: new Set(), recentPairs: [] }
      this.teamHopGuards.set(teamId, state)
    }
    return state
  }

  private resetTeamHopGuard(teamId: string): void {
    this.teamHopGuards.set(teamId, {
      noProgressHops: 0,
      totalAutoHops: 0,
      countedRunIds: new Set(),
      recentPairs: [],
    })
  }

  private recordTeamProgress(teamId: string): void {
    const state = this.getOrCreateHopGuard(teamId)
    state.noProgressHops = 0
    state.recentPairs.length = 0
  }

  private isPingPongLoop(
    recentPairs: readonly { readonly pairKey: string; readonly senderId: string; readonly recipientId: string }[],
    nextPairKey: string,
    nextSenderId: string,
  ): boolean {
    const threshold = TeamBuddyEngine.PING_PONG_THRESHOLD
    if (recentPairs.length < threshold) return false
    const tail = recentPairs.slice(-threshold)
    for (let i = 0; i < tail.length; i++) {
      const entry = tail[i]!
      if (entry.pairKey !== nextPairKey) return false
      if (i > 0 && entry.senderId === tail[i - 1]!.senderId) return false
    }
    return tail[tail.length - 1]!.senderId !== nextSenderId
  }

  private tryConsumeAutoHandoffHop(
    teamId: string,
    recipientIds: readonly string[],
    opts?: { readonly senderId?: string; readonly senderRunId?: string; readonly hadProgress?: boolean },
  ): HopCheckResult {
    const settings = this.store.getSettings(teamId)
    const maxHops = settings.maxAutoHandoffHops
    const state = this.getOrCreateHopGuard(teamId)
    const hadProgress = opts?.hadProgress === true

    if (recipientIds.length === 0 || maxHops <= 0) {
      if (hadProgress) {
        state.noProgressHops = 0
        state.recentPairs.length = 0
      }
      return { allowed: true, reason: 'ok', currentHops: state.noProgressHops, maxHops }
    }

    const senderRunId = opts?.senderRunId
    if (senderRunId && state.countedRunIds.has(senderRunId)) {
      // Fan-out within the same agent run counts as a single hop wave.
      if (hadProgress) {
        state.noProgressHops = 0
        state.recentPairs.length = 0
      }
      return { allowed: true, reason: 'ok', currentHops: state.noProgressHops, maxHops }
    }

    const totalCap = Math.max(TeamBuddyEngine.MAX_TOTAL_AUTO_HOPS, maxHops)
    if (state.totalAutoHops >= totalCap) {
      return { allowed: false, reason: 'total_cap', currentHops: state.totalAutoHops, maxHops: totalCap }
    }

    if (hadProgress) {
      state.noProgressHops = 0
      state.recentPairs.length = 0
      state.totalAutoHops += 1
      if (senderRunId) state.countedRunIds.add(senderRunId)
      return { allowed: true, reason: 'ok', currentHops: 0, maxHops }
    }

    if (state.noProgressHops >= maxHops) {
      return { allowed: false, reason: 'no_progress', currentHops: state.noProgressHops, maxHops }
    }

    const senderId = opts?.senderId
    if (senderId && recipientIds.length === 1) {
      const targetId = recipientIds[0]!
      const pairKey = senderId < targetId ? `${senderId}|${targetId}` : `${targetId}|${senderId}`
      if (this.isPingPongLoop(state.recentPairs, pairKey, senderId)) {
        return {
          allowed: false,
          reason: 'ping_pong',
          currentHops: state.recentPairs.length,
          maxHops: TeamBuddyEngine.PING_PONG_THRESHOLD,
        }
      }
      state.recentPairs.push({ pairKey, senderId, recipientId: targetId })
      if (state.recentPairs.length > 8) {
        state.recentPairs.splice(0, state.recentPairs.length - 8)
      }
    } else if (recipientIds.length > 1) {
      state.recentPairs.length = 0
    }

    state.noProgressHops += 1
    state.totalAutoHops += 1
    if (senderRunId) state.countedRunIds.add(senderRunId)
    return { allowed: true, reason: 'ok', currentHops: state.noProgressHops, maxHops }
  }

  private commitHopGuardrailAlert(
    teamId: string,
    threadId: string,
    actorHandle: string,
    currentHops: number,
    maxHops: number,
    requestKey: string,
    reason: HopGuardrailReason = 'no_progress',
  ): void {
    const body =
      reason === 'ping_pong'
        ? `@${HUMAN_ACTOR_ID} Auto-handoff ping-pong guardrail triggered (${currentHops} consecutive back-and-forth exchanges without task progress at @${actorHandle}). Further automatic teammate wakeups are paused to break the loop. Post a reply to reset and continue.`
        : reason === 'total_cap'
          ? `@${HUMAN_ACTOR_ID} Auto-handoff total safety cap reached (${currentHops}/${maxHops} automatic teammate wakeups since last human checkpoint at @${actorHandle}). Further automatic teammate wakeups are paused. Post a reply to reset and continue.`
          : `@${HUMAN_ACTOR_ID} Auto-handoff guardrail reached (${currentHops}/${maxHops} consecutive agent-to-agent wakeups without task progress at @${actorHandle}). Further automatic teammate wakeups are paused to prevent runaway loops. Post a reply to reset the hop counter and continue.`
    this.store.commitOp({
      teamId,
      actor: 'system',
      idempotencyKey: `hop-guardrail:${requestKey}`,
      opType: 'message/posted',
      payload: {
        messageId: `msg-${randomUUID()}`,
        threadId,
        author: 'system',
        body,
        mentions: [HUMAN_ACTOR_ID],
      },
    })
  }

  private async unlockReadyDependentTasks(team: Team, completedTaskId: string, actorId: string): Promise<void> {
    const readyTasks = this.store
      .listTasks(team.id)
      .filter(
        t =>
          t.id !== completedTaskId &&
          t.status === 'open' &&
          Array.isArray(t.dependsOn) &&
          t.dependsOn.includes(completedTaskId) &&
          t.dependsOn.every(depId => this.store.getTask(depId)?.status === 'done'),
      )
    if (readyTasks.length === 0) return

    const mainThreadId = this.store.getMainThread(team.id)?.id
    let unlockedAny = false
    for (const depTask of readyTasks) {
      const owner =
        depTask.ownerMemberId && depTask.ownerMemberId !== HUMAN_ACTOR_ID
          ? this.store.getMember(depTask.ownerMemberId)
          : undefined
      const canWake =
        owner !== undefined &&
        owner.state !== 'archived' &&
        owner.state !== 'paused' &&
        owner.state !== 'error'
      if (!canWake || !owner) continue

      if (actorId !== HUMAN_ACTOR_ID) {
        const actorMember = this.store.getMember(actorId)
        const hopCheck = this.tryConsumeAutoHandoffHop(team.id, [owner.id], {
          senderId: actorId,
          senderRunId: actorMember?.activeRunId,
          hadProgress: true,
        })
        if (!hopCheck.allowed) {
          if (mainThreadId) {
            await this.enqueueWrite(() => {
              this.commitHopGuardrailAlert(
                team.id,
                mainThreadId,
                actorMember?.handle ?? actorId,
                hopCheck.currentHops,
                hopCheck.maxHops,
                `dep-unlock:${completedTaskId}:${depTask.id}`,
                hopCheck.reason,
              )
            })
            this.emitChange(team.id, ['messages', 'threads'])
          }
          break
        }
      }

      const targetThreadId = mainThreadId ?? depTask.threadId
      const noticeId = `msg-${randomUUID()}`
      const unlockKey = `dep-unlock:${completedTaskId}:${depTask.id}`
      const committed = await this.enqueueWrite(() => {
        const upd = this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: unlockKey,
          opType: 'task/updated',
          payload: {
            taskId: depTask.id,
            status: 'in_progress',
          },
        })
        if (upd.committed && targetThreadId) {
          this.store.commitOp({
            teamId: team.id,
            actor: 'system',
            idempotencyKey: `${unlockKey}:notice`,
            opType: 'message/posted',
            payload: {
              messageId: noticeId,
              threadId: targetThreadId,
              author: 'system',
              body: `@${owner.handle} Prerequisite task \`${completedTaskId}\` is now done. Task "${depTask.title}" (\`${depTask.id}\`) is unblocked and ready for you to start.`,
              mentions: [owner.handle.toLowerCase()],
              taskId: depTask.id,
            },
          })
          this.store.commitOp({
            teamId: team.id,
            actor: 'system',
            idempotencyKey: `del-create:${noticeId}:${owner.id}`,
            opType: 'delivery/created',
            payload: {
              deliveryId: `del-${randomUUID()}`,
              memberId: owner.id,
              messageIds: [noticeId],
              threadIds: [targetThreadId],
              taskId: depTask.id,
              kind: 'task_assigned',
              priority: actorId === HUMAN_ACTOR_ID ? 1 : 2,
              sourceActor: actorId,
            },
          })
        }
        return upd.committed
      })
      if (committed) {
        unlockedAny = true
      }
    }

    if (unlockedAny) {
      this.emitChange(team.id, ['tasks', 'messages', 'threads'])
      void this.schedulePendingDeliveries(team.id, { triggerByHuman: actorId === HUMAN_ACTOR_ID })
    }
  }

  async executeToolCall(
    memberId: string,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ToolResult> {
    try {
      const member = this.store.getMember(memberId)
      if (!member) return errResult('member/not-found', `Member "${memberId}" does not exist`)
      if (member.state === 'archived' || member.state === 'paused') {
        return errResult('member/inactive', `Member "@${member.handle}" is ${member.state}`)
      }
      const team = this.requireTeam(member.teamId)

      switch (toolName) {
        case 'tb_context': {
          const limit = Number(args.includeMessagesLimit ?? 20)
          const settings = this.store.getSettings(team.id)
          const projectSpecContent = await readProjectSpecContent(team.workspacePath)
          const workflowContent = await readTeamWorkflowContent(team.workspacePath, settings, this.workflowTemplatesDir)
          const roster = await this.buildTeammateRoster(team)
          const selfEntry = roster.find(t => t.id === member.id)
          const teammates = roster.filter(t => t.id !== member.id)
          return okResult({
            team,
            self: {
              id: member.id,
              handle: member.handle,
              ...(member.displayName ? { displayName: member.displayName } : {}),
              roleId: member.roleId,
              ...(selfEntry ? { roleName: selfEntry.roleName, roleDescription: selfEntry.roleDescription } : {}),
              runtime: member.runtime,
              ...(selfEntry?.capabilities ? { capabilities: selfEntry.capabilities } : {}),
              skills: selfEntry?.skills ?? [],
              worktree: member.worktree,
            },
            projectSpec: {
              path: PROJECT_SPEC_REL_PATH,
              content: projectSpecContent,
            },
            workflow: {
              template: settings.workflowTemplate,
              humanGateMode: settings.humanGateMode,
              humanGateDescription: settings.humanGateDescription,
              maxAutoHandoffHops: settings.maxAutoHandoffHops,
              maxTaskRejections: settings.maxTaskRejections,
              content: workflowContent,
            },
            teammates,
            threads: this.store.listThreads(team.id),
            tasks: this.store.listTasks(team.id),
            recentMessages: this.store.listMessages(team.id, undefined, limit),
          })
        }
        case 'tb_inbox': {
          const limit = Number(args.limit ?? 30)
          const unread = this.store.listUnreadMessagesForMember(team.id, member.id, limit)
          if (args.markRead === true && unread.length > 0) {
            await this.enqueueWrite(() => {
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `read:${member.id}:${unread.map(m => m.id).join(',')}`,
                opType: 'message/read',
                payload: { memberId: member.id, messageIds: unread.map(m => m.id) },
              })
            })
          }
          const assignedTasks = this.store.listTasks(team.id).filter(
            t => (t.ownerMemberId === member.id || t.reviewerMemberId === member.id) && t.status !== 'done',
          )
          return okResult({ unread, assignedTasks })
        }
        case 'tb_post':
        case 'tb_reply': {
          const requestId = String(args.requestId ?? '').trim()
          const body = String(args.body ?? '').trim()
          if (!requestId || !body) return errResult('tool/invalid-args', 'requestId and body are required')
          const threadId = args.threadId ? String(args.threadId) : this.store.getMainThread(team.id)?.id
          if (!threadId || !this.store.getThread(threadId)) {
            return errResult('thread/not-found', `Thread "${String(args.threadId ?? '')}" does not exist`)
          }
          const replyTo = toolName === 'tb_reply' ? String(args.replyTo ?? '') : undefined
          if (toolName === 'tb_reply' && !replyTo) return errResult('tool/invalid-args', 'tb_reply requires replyTo')

          const messageId = `msg-${randomUUID()}`
          const mentions = extractMentions(body)
          const recipients = this.resolveMessageRecipients(team.id, threadId, member.id, mentions)
          const hopCheck = this.tryConsumeAutoHandoffHop(team.id, recipients, {
            senderId: member.id,
            senderRunId: member.activeRunId,
            hadProgress: false,
          })

          const createdDeliveries: Array<{ readonly deliveryId: string; readonly recipientId: string }> = []
          const receipt = await this.enqueueWrite(() => {
            const r = this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'message/posted',
              payload: {
                messageId,
                threadId,
                author: member.id,
                body,
                mentions,
                ...(replyTo ? { replyTo } : {}),
                ...(member.activeRunId ? { runId: member.activeRunId } : {}),
              },
            })
            if (r.committed && recipients.length > 0) {
              if (hopCheck.allowed) {
                for (const targetId of recipients) {
                  const deliveryId = `del-${randomUUID()}`
                  this.store.commitOp({
                    teamId: team.id,
                    actor: 'system',
                    idempotencyKey: `del-create:${messageId}:${targetId}`,
                    opType: 'delivery/created',
                    payload: {
                      deliveryId,
                      memberId: targetId,
                      messageIds: [messageId],
                      threadIds: [threadId],
                      kind: 'agent_message',
                      priority: 2,
                      sourceActor: member.id,
                      ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                    },
                  })
                  createdDeliveries.push({ deliveryId, recipientId: targetId })
                }
              } else {
                this.commitHopGuardrailAlert(
                  team.id,
                  threadId,
                  member.handle,
                  hopCheck.currentHops,
                  hopCheck.maxHops,
                  messageId,
                  hopCheck.reason,
                )
              }
            }
            return r
          })

          this.emitChange(team.id, ['messages', 'threads', 'runs'])
          if (receipt.committed && createdDeliveries.length > 0 && hopCheck.allowed) {
            const shouldDefer =
              Boolean(member.activeRunId) &&
              this.memberRunLocks.has(member.id) &&
              this.agentMessageDeferMs > 0
            if (shouldDefer) {
              for (const item of createdDeliveries) {
                this.holdDeferredDelivery(team.id, item.deliveryId, item.recipientId, member.activeRunId!)
              }
            } else {
              void this.schedulePendingDeliveries(team.id)
            }
          }
          return okResult({
            messageId,
            threadId,
            mentions,
            committed: receipt.committed,
            seq: receipt.seq,
            ...(recipients.length > 0 && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
          })
        }
        case 'tb_dm': {
          const requestId = String(args.requestId ?? '').trim()
          const recipientRaw = String(args.recipient ?? '').trim().replace(/^@/, '')
          const body = String(args.body ?? '').trim()
          if (!requestId || !recipientRaw || !body) {
            return errResult('tool/invalid-args', 'requestId, recipient, and body are required')
          }
          const isHuman = isHumanHandle(recipientRaw)
          const targetMember = isHuman
            ? undefined
            : this.store.getMember(recipientRaw) ?? this.store.getMemberByHandle(team.id, recipientRaw)
          if (!isHuman && !targetMember) {
            return errResult('member/not-found', `DM recipient "${recipientRaw}" not found`)
          }
          const targetId = isHuman ? HUMAN_ACTOR_ID : targetMember!.id
          // Member-to-member collaboration ALWAYS happens in the Project Main Chat;
          // private DM threads exist strictly between Human <-> each Member.
          const mainThread = this.store.getMainThread(team.id)
          const threadId = isHuman
            ? member.dmThreadId && member.dmThreadId !== '__deleted__'
              ? member.dmThreadId
              : `thread-dm-${member.id}`
            : mainThread?.id ?? `thread-main-${team.id}`
          const routedBody = isHuman
            ? body
            : new RegExp(`@${targetMember!.handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(body)
              ? body
              : `@${targetMember!.handle} ${body}`
          const messageId = `msg-${randomUUID()}`
          const hopCheck = this.tryConsumeAutoHandoffHop(team.id, !isHuman ? [targetId] : [], {
            senderId: member.id,
            senderRunId: member.activeRunId,
            hadProgress: false,
          })

          let dmDeliveryId: string | undefined
          const receipt = await this.enqueueWrite(() => {
            if (isHuman && !this.store.getThread(threadId)) {
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `dm-thread:${threadId}`,
                opType: 'thread/started',
                payload: {
                  threadId,
                  kind: 'dm',
                  title: member.handle,
                  participants: [HUMAN_ACTOR_ID, member.id],
                },
              })
            }
            const r = this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'message/posted',
              payload: {
                messageId,
                threadId,
                author: member.id,
                body: routedBody,
                mentions: isHuman ? [HUMAN_ACTOR_ID] : [targetMember!.handle],
                ...(member.activeRunId ? { runId: member.activeRunId } : {}),
              },
            })
            if (r.committed && !isHuman) {
              if (hopCheck.allowed) {
                dmDeliveryId = `del-${randomUUID()}`
                this.store.commitOp({
                  teamId: team.id,
                  actor: 'system',
                  idempotencyKey: `del-create:${messageId}:${targetId}`,
                  opType: 'delivery/created',
                  payload: {
                    deliveryId: dmDeliveryId,
                    memberId: targetId,
                    messageIds: [messageId],
                    threadIds: [threadId],
                    kind: 'agent_message',
                    priority: 2,
                    sourceActor: member.id,
                    ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                  },
                })
              } else {
                this.commitHopGuardrailAlert(
                  team.id,
                  threadId,
                  member.handle,
                  hopCheck.currentHops,
                  hopCheck.maxHops,
                  messageId,
                  hopCheck.reason,
                )
              }
            }
            return r
          })

          this.emitChange(team.id, ['messages', 'threads', 'runs'])
          if (receipt.committed && !isHuman && dmDeliveryId && hopCheck.allowed) {
            const shouldDefer =
              Boolean(member.activeRunId) &&
              this.memberRunLocks.has(member.id) &&
              this.agentMessageDeferMs > 0
            if (shouldDefer) {
              this.holdDeferredDelivery(team.id, dmDeliveryId, targetId, member.activeRunId!)
            } else {
              void this.schedulePendingDeliveries(team.id)
            }
          }
          return okResult({
            messageId,
            threadId,
            recipient: targetId,
            routedToMain: !isHuman,
            committed: receipt.committed,
            ...(!isHuman && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
          })
        }
        case 'tb_task_list': {
          const statusFilter = args.status ? String(args.status) : undefined
          const tasks = this.store.listTasks(team.id).filter(t => !statusFilter || t.status === statusFilter)
          return okResult({ tasks })
        }
        case 'tb_task_create': {
          const requestId = String(args.requestId ?? '').trim()
          const title = String(args.title ?? '').trim()
          if (!requestId || !title) {
            return errResult('tool/invalid-args', 'requestId and title are required')
          }
          const kind: TaskKind = args.kind === 'review_merge' ? 'review_merge' : 'work'
          const stage = args.stage ? String(args.stage).trim() : kind === 'review_merge' ? 'review_merge' : undefined
          const description = String(args.description ?? '').trim()
          const acceptance = String(args.acceptance ?? '').trim()
          const dependsOn = this.normalizeStringList(args.dependsOn)
          const artifacts = this.normalizeStringList(args.artifacts)
          const workspaceMode = (args.workspaceMode ? String(args.workspaceMode) : 'worktree') as WorkspaceMode

          const ownerRes = this.resolveActorHandle(team.id, args.ownerHandle)
          if (ownerRes.error) return errResult('member/not-found', ownerRes.error)
          const reviewerRes = this.resolveActorHandle(team.id, args.reviewerHandle)
          if (reviewerRes.error) return errResult('member/not-found', reviewerRes.error)

          const ownerMemberId = ownerRes.actorId ?? (kind === 'review_merge' ? member.id : undefined)
          // When an agent assigns a sub-task to another teammate without specifying a reviewer,
          // default reviewer to the assigning teammate so routine peer submissions go back to the
          // assigner instead of falling into the @human confirmation queue.
          const reviewerMemberId =
            reviewerRes.actorId ??
            (ownerMemberId && ownerMemberId !== member.id && ownerMemberId !== HUMAN_ACTOR_ID
              ? member.id
              : undefined)
          if (ownerMemberId && reviewerMemberId && ownerMemberId === reviewerMemberId) {
            return errResult('task/self-review-forbidden', 'Task reviewer cannot be the same member as the task owner')
          }

          let sourceBranch = args.sourceBranch ? String(args.sourceBranch).trim() : undefined
          let sourceCommitSha = args.sourceCommitSha ? String(args.sourceCommitSha).trim() : undefined
          if (kind === 'review_merge' && (!sourceBranch || !sourceCommitSha)) {
            const gitState = await this.assertWorktreeCommittedForSync(member)
            if (!sourceBranch && gitState.branch) sourceBranch = gitState.branch
            if (!sourceCommitSha && gitState.commitSha) sourceCommitSha = gitState.commitSha
          }

          const unmetDeps = dependsOn.filter(depId => this.store.getTask(depId)?.status !== 'done')
          const initialStatus: TaskStatus =
            kind === 'review_merge'
              ? 'review'
              : ownerMemberId && unmetDeps.length === 0
                ? 'in_progress'
                : 'open'

          const taskId = `task-${randomUUID()}`
          const threadId = this.store.getMainThread(team.id)?.id ?? `thread-main-${team.id}`
          const notifyTarget =
            args.notifyOwner === true
              ? kind === 'review_merge'
                ? reviewerRes.member
                : ownerRes.member
              : undefined
          const shouldWake =
            notifyTarget !== undefined &&
            notifyTarget.id !== member.id &&
            notifyTarget.state !== 'paused' &&
            notifyTarget.state !== 'archived'
          const hopCheck = this.tryConsumeAutoHandoffHop(
            team.id,
            shouldWake && notifyTarget ? [notifyTarget.id] : [],
            {
              senderId: member.id,
              senderRunId: member.activeRunId,
              hadProgress: true,
            },
          )

          const receipt = await this.enqueueWrite(() => {
            const r = this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'task/created',
              payload: {
                taskId,
                threadId,
                title,
                description,
                acceptance,
                kind,
                ...(stage ? { stage } : {}),
                status: initialStatus,
                ...(ownerMemberId ? { ownerMemberId } : {}),
                ...(reviewerMemberId ? { reviewerMemberId } : {}),
                dependsOn,
                artifacts,
                workspaceMode,
                ...(sourceBranch ? { branch: sourceBranch, sourceBranch } : {}),
                ...(sourceCommitSha ? { commitSha: sourceCommitSha, sourceCommitSha } : {}),
              },
            })
            if (r.committed && shouldWake && notifyTarget) {
              const noticeId = `msg-${randomUUID()}`
              const gitNote = sourceBranch
                ? ` (branch \`${sourceBranch}\`${sourceCommitSha ? ` @ \`${sourceCommitSha.slice(0, 10)}\`` : ''})`
                : ''
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}:notify`,
                opType: 'message/posted',
                payload: {
                  messageId: noticeId,
                  threadId,
                  author: member.id,
                  body: `@${notifyTarget.handle} ${kind === 'review_merge' ? 'Review & merge task' : 'Task'} "${title}" (\`${taskId}\`)${gitNote} has been assigned to you.${artifacts.length > 0 ? `\nArtifacts: ${artifacts.join(', ')}` : ''}`,
                  mentions: [notifyTarget.handle.toLowerCase()],
                  taskId,
                  ...(member.activeRunId ? { runId: member.activeRunId } : {}),
                },
              })
              if (hopCheck.allowed) {
                this.store.commitOp({
                  teamId: team.id,
                  actor: 'system',
                  idempotencyKey: `del-create:${noticeId}:${notifyTarget.id}`,
                  opType: 'delivery/created',
                  payload: {
                    deliveryId: `del-${randomUUID()}`,
                    memberId: notifyTarget.id,
                    messageIds: [noticeId],
                    threadIds: [threadId],
                    taskId,
                    kind: kind === 'review_merge' ? 'review_requested' : 'task_assigned',
                    priority: kind === 'review_merge' ? 1 : 2,
                    sourceActor: member.id,
                    ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                  },
                })
              } else {
                this.commitHopGuardrailAlert(
                  team.id,
                  threadId,
                  member.handle,
                  hopCheck.currentHops,
                  hopCheck.maxHops,
                  noticeId,
                  hopCheck.reason,
                )
              }
            }
            return r
          })

          this.emitChange(team.id, ['tasks', 'threads', 'messages'])
          if (receipt.committed && shouldWake && notifyTarget && hopCheck.allowed) {
            this.releaseDeferredDeliveries({
              teamId: team.id,
              recipientId: notifyTarget.id,
              ...(member.activeRunId ? { senderRunId: member.activeRunId } : {}),
            })
            void this.schedulePendingDeliveries(team.id)
          }
          return okResult({
            task: this.store.getTask(taskId),
            committed: receipt.committed,
            ...(shouldWake && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
          })
        }
        case 'tb_task_claim': {
          const requestId = String(args.requestId ?? '').trim()
          const taskId = String(args.taskId ?? '').trim()
          if (!requestId || !taskId) return errResult('tool/invalid-args', 'requestId and taskId are required')
          const task = this.store.getTask(taskId)
          if (!task) return errResult('task/not-found', `Task "${taskId}" not found`)
          if (task.ownerMemberId && task.ownerMemberId !== member.id) {
            return errResult('task/already-claimed', `Task "${taskId}" is already owned by ${task.ownerMemberId}`)
          }
          if (task.dependsOn && task.dependsOn.length > 0) {
            const unmet = task.dependsOn.filter(depId => this.store.getTask(depId)?.status !== 'done')
            if (unmet.length > 0) {
              return errResult(
                'task/dependencies-unmet',
                `Task "${taskId}" cannot be claimed until prerequisite task(s) are done: ${unmet.join(', ')}`,
                'Wait for the upstream tasks to complete (or check `tb_task_list`) before claiming this task.',
              )
            }
          }
          const receipt = await this.enqueueWrite(() =>
            this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'task/updated',
              payload: { taskId, ownerMemberId: member.id, status: 'in_progress' },
            }),
          )
          this.emitChange(team.id, ['tasks'])
          return okResult({ task: this.store.getTask(taskId), committed: receipt.committed })
        }
        case 'tb_task_update': {
          const requestId = String(args.requestId ?? '').trim()
          const taskId = String(args.taskId ?? '').trim()
          const action = String(args.action ?? 'update')
          if (!requestId || !taskId) return errResult('tool/invalid-args', 'requestId and taskId are required')

          const beforeTask = this.store.getTask(taskId)
          if (!beforeTask) return errResult('task/not-found', `Task "${taskId}" not found`)
          const artifacts = args.artifacts !== undefined ? this.normalizeStringList(args.artifacts) : undefined

          if (action === 'submit') {
            const gitState = await this.assertWorktreeCommittedForSync(member)
            const branch = args.branch
              ? String(args.branch).trim() || undefined
              : gitState.isGitRepo
                ? gitState.branch
                : undefined
            const commitSha = args.commitSha
              ? String(args.commitSha).trim() || undefined
              : gitState.isGitRepo
                ? gitState.commitSha
                : undefined

            const settings = this.store.getSettings(team.id)
            const effectiveExceptionsOnly =
              settings.humanGateMode === 'exceptions_only' ||
              (settings.humanGateMode === 'custom' && !(settings.humanGateDescription ?? '').trim())
            const reviewerMember =
              beforeTask.reviewerMemberId && beforeTask.reviewerMemberId !== HUMAN_ACTOR_ID
                ? this.store.getMember(beforeTask.reviewerMemberId)
                : undefined
            const notifyHuman =
              beforeTask.reviewerMemberId === HUMAN_ACTOR_ID ||
              (!beforeTask.reviewerMemberId && !effectiveExceptionsOnly)
            const autoCompleteUnreviewed = !beforeTask.reviewerMemberId && effectiveExceptionsOnly
            const canWakeReviewer =
              reviewerMember !== undefined &&
              reviewerMember.id !== member.id &&
              reviewerMember.state !== 'archived' &&
              reviewerMember.state !== 'paused' &&
              reviewerMember.state !== 'error'
            const hopCheck = this.tryConsumeAutoHandoffHop(
              team.id,
              canWakeReviewer && reviewerMember ? [reviewerMember.id] : [],
              {
                senderId: member.id,
                senderRunId: member.activeRunId,
                hadProgress: true,
              },
            )

            const receipt = await this.enqueueWrite(() => {
              const r = this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}`,
                opType: 'task/submitted',
                payload: {
                  taskId,
                  branch,
                  commitSha,
                  sourceBranch: branch,
                  sourceCommitSha: commitSha,
                  ...(artifacts !== undefined ? { artifacts } : {}),
                },
              })
              if (r.committed && autoCompleteUnreviewed) {
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:auto-done`,
                  opType: 'task/updated',
                  payload: {
                    taskId,
                    status: 'done',
                  },
                })
              } else if (r.committed && notifyHuman) {
                const targetThreadId = beforeTask.threadId || this.store.getMainThread(team.id)?.id
                if (targetThreadId) {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:human-notice`,
                    opType: 'message/posted',
                    payload: {
                      messageId: `msg-${randomUUID()}`,
                      threadId: targetThreadId,
                      author: member.id,
                      body: `@${HUMAN_ACTOR_ID} Task "${beforeTask.title}" (\`${beforeTask.id}\`) has been submitted for your confirmation${branch ? ` (branch \`${branch}\`${commitSha ? ` @ \`${commitSha.slice(0, 10)}\`` : ''})` : ''}.${args.note ? `\n\n${String(args.note)}` : ''}`,
                      mentions: [HUMAN_ACTOR_ID],
                      taskId: beforeTask.id,
                      ...(member.activeRunId ? { runId: member.activeRunId } : {}),
                    },
                  })
                }
              } else if (r.committed && reviewerMember) {
                const targetThreadId = this.store.getMainThread(team.id)?.id ?? beforeTask.threadId
                if (targetThreadId) {
                  const noticeId = `msg-${randomUUID()}`
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:reviewer-notice`,
                    opType: 'message/posted',
                    payload: {
                      messageId: noticeId,
                      threadId: targetThreadId,
                      author: member.id,
                      body: `@${reviewerMember.handle} Task "${beforeTask.title}" (\`${beforeTask.id}\`) has been submitted for your review${branch ? ` (branch \`${branch}\`${commitSha ? ` @ \`${commitSha.slice(0, 10)}\`` : ''})` : ''}.${args.note ? `\n\n${String(args.note)}` : ''}`,
                      mentions: [reviewerMember.handle.toLowerCase()],
                      taskId: beforeTask.id,
                      ...(member.activeRunId ? { runId: member.activeRunId } : {}),
                    },
                  })
                  if (canWakeReviewer) {
                    if (hopCheck.allowed) {
                      this.store.commitOp({
                        teamId: team.id,
                        actor: 'system',
                        idempotencyKey: `del-create:${noticeId}:${reviewerMember.id}`,
                        opType: 'delivery/created',
                        payload: {
                          deliveryId: `del-${randomUUID()}`,
                          memberId: reviewerMember.id,
                          messageIds: [noticeId],
                          threadIds: [targetThreadId],
                          taskId: beforeTask.id,
                          kind: 'review_requested',
                          priority: 1,
                          sourceActor: member.id,
                          ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                        },
                      })
                    } else {
                      this.commitHopGuardrailAlert(
                        team.id,
                        targetThreadId,
                        member.handle,
                        hopCheck.currentHops,
                        hopCheck.maxHops,
                        noticeId,
                        hopCheck.reason,
                      )
                    }
                  }
                }
              }
              return r
            })
            this.emitChange(team.id, ['tasks', 'messages', 'threads'])
            if (receipt.committed) {
              this.recordTeamProgress(team.id)
              const updatedTask = this.store.getTask(taskId)
              await this.recordTeamSummary(team, {
                kind: 'task_submitted',
                actor: member.id,
                actorHandle: member.handle,
                stage: updatedTask?.stage ?? beforeTask.stage,
                taskId,
                title: beforeTask.title,
                summary: `Submitted task "${beforeTask.title}" for review${branch ? ` on ${branch}${commitSha ? ` @ ${commitSha.slice(0, 10)}` : ''}` : ''}${args.note ? ` — ${String(args.note)}` : ''}`,
                artifacts: artifacts ?? updatedTask?.artifacts ?? beforeTask.artifacts,
                branch,
                commitSha,
              })
              if (autoCompleteUnreviewed) {
                await this.unlockReadyDependentTasks(team, taskId, member.id)
              } else if (canWakeReviewer && reviewerMember && hopCheck.allowed) {
                this.releaseDeferredDeliveries({
                  teamId: team.id,
                  recipientId: reviewerMember.id,
                  ...(member.activeRunId ? { senderRunId: member.activeRunId } : {}),
                })
                void this.schedulePendingDeliveries(team.id)
              }
            }
            return okResult({
              task: this.store.getTask(taskId),
              committed: receipt.committed,
              ...(canWakeReviewer && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
            })
          }

          if (action === 'approve' || action === 'request_changes') {
            const settings = this.store.getSettings(team.id)
            const evidencePatch = this.buildEvidencePatchFromArgs(args)
            const debateRound =
              args.debateRound !== undefined && Number.isFinite(Number(args.debateRound))
                ? Math.floor(Number(args.debateRound))
                : undefined
            const mergedEvidence = await this.enforceTriadGates({
              team,
              settings,
              caller: member,
              task: beforeTask,
              action,
              evidencePatch,
              debateRound,
            })
            const maxRejections = settings.maxTaskRejections
            const nextRejectionCount = (beforeTask.rejectionCount ?? 0) + (action === 'request_changes' ? 1 : 0)
            const autoBlocked =
              action === 'request_changes' && maxRejections > 0 && nextRejectionCount >= maxRejections

            const ownerMember =
              beforeTask.ownerMemberId && beforeTask.ownerMemberId !== HUMAN_ACTOR_ID
                ? this.store.getMember(beforeTask.ownerMemberId)
                : undefined
            const shouldWakeOwner =
              !autoBlocked &&
              ownerMember !== undefined &&
              ownerMember.id !== member.id &&
              ownerMember.state !== 'archived' &&
              ownerMember.state !== 'paused' &&
              ownerMember.state !== 'error'
            const hopCheck = this.tryConsumeAutoHandoffHop(
              team.id,
              shouldWakeOwner && ownerMember ? [ownerMember.id] : [],
              {
                senderId: member.id,
                senderRunId: member.activeRunId,
                hadProgress: action === 'approve',
              },
            )
            const mainThreadId = this.store.getMainThread(team.id)?.id ?? beforeTask.threadId

            const receipt = await this.enqueueWrite(() => {
              const r = this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}`,
                opType: 'task/reviewed',
                payload: {
                  taskId,
                  approved: action === 'approve',
                  blocked: autoBlocked,
                  reviewerMemberId: member.id,
                  ...(args.mergeCommitSha ? { mergeCommitSha: String(args.mergeCommitSha) } : {}),
                  ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                  note: args.note ? String(args.note) : undefined,
                },
              })
              if (r.committed && autoBlocked) {
                if (mainThreadId) {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: 'system',
                    idempotencyKey: `tool:${member.id}:${requestId}:max-rejections`,
                    opType: 'message/posted',
                    payload: {
                      messageId: `msg-${randomUUID()}`,
                      threadId: mainThreadId,
                      author: 'system',
                      body: `@${HUMAN_ACTOR_ID} Task "${beforeTask.title}" (\`${beforeTask.id}\`) reached the rejection limit (${nextRejectionCount}/${maxRejections}) and has been marked \`blocked\` to prevent ping-pong loops. Please review and arbitrate.${args.note ? `\n\nLatest review note: ${String(args.note)}` : ''}`,
                      mentions: [HUMAN_ACTOR_ID],
                      taskId: beforeTask.id,
                    },
                  })
                }
              } else if (r.committed && mainThreadId) {
                const noticeId = `msg-${randomUUID()}`
                const ownerMention = ownerMember
                  ? `@${ownerMember.handle}`
                  : beforeTask.ownerMemberId === HUMAN_ACTOR_ID
                    ? `@${HUMAN_ACTOR_ID}`
                    : ''
                const nextActionHint =
                  action === 'approve'
                    ? 'Review approved. Only continue if there is an uncompleted downstream stage in WORKFLOW.md; if all work is complete, do NOT send another `tb_handoff` or `@human` confirmation.'
                    : 'Please address the review feedback on your branch, `git commit` the fixes, and re-submit for review.'
                const body = [
                  `${ownerMention ? `${ownerMention} ` : ''}Task "${beforeTask.title}" (\`${beforeTask.id}\`) was **${action === 'approve' ? 'APPROVED' : 'REQUESTED CHANGES'}** by @${member.handle}.`,
                  ...(args.note ? ['', `Review note: ${String(args.note)}`] : []),
                  '',
                  nextActionHint,
                ].join('\n')

                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:review-notice`,
                  opType: 'message/posted',
                  payload: {
                    messageId: noticeId,
                    threadId: mainThreadId,
                    author: member.id,
                    body,
                    mentions: ownerMember
                      ? [ownerMember.handle.toLowerCase()]
                      : beforeTask.ownerMemberId === HUMAN_ACTOR_ID
                        ? [HUMAN_ACTOR_ID]
                        : [],
                    taskId: beforeTask.id,
                    ...(member.activeRunId ? { runId: member.activeRunId } : {}),
                  },
                })

                if (shouldWakeOwner && ownerMember) {
                  if (hopCheck.allowed) {
                    this.store.commitOp({
                      teamId: team.id,
                      actor: 'system',
                      idempotencyKey: `del-create:${noticeId}:${ownerMember.id}`,
                      opType: 'delivery/created',
                      payload: {
                        deliveryId: `del-${randomUUID()}`,
                        memberId: ownerMember.id,
                        messageIds: [noticeId],
                        threadIds: [mainThreadId],
                        taskId,
                        kind: 'review_feedback',
                        priority: 1,
                        sourceActor: member.id,
                        ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                      },
                    })
                  } else {
                    this.commitHopGuardrailAlert(
                      team.id,
                      mainThreadId,
                      member.handle,
                      hopCheck.currentHops,
                      hopCheck.maxHops,
                      noticeId,
                      hopCheck.reason,
                    )
                  }
                }
              }
              return r
            })
            this.emitChange(team.id, ['tasks', 'messages', 'threads'])
            if (receipt.committed) {
              await this.recordTeamSummary(team, {
                kind: 'task_reviewed',
                actor: member.id,
                actorHandle: member.handle,
                stage: beforeTask.stage,
                taskId,
                title: beforeTask.title,
                summary: `${action === 'approve' ? 'Approved' : autoBlocked ? 'Requested changes (auto-blocked)' : 'Requested changes on'} task "${beforeTask.title}"${ownerMember ? ` (owner @${ownerMember.handle})` : ''}${args.note ? ` — ${String(args.note)}` : ''}`,
                artifacts: beforeTask.artifacts,
                branch: beforeTask.sourceBranch ?? beforeTask.branch,
                commitSha: beforeTask.sourceCommitSha ?? beforeTask.commitSha,
              })
            }
            if (receipt.committed && shouldWakeOwner && ownerMember && hopCheck.allowed) {
              this.releaseDeferredDeliveries({
                teamId: team.id,
                recipientId: ownerMember.id,
                ...(member.activeRunId ? { senderRunId: member.activeRunId } : {}),
              })
              void this.schedulePendingDeliveries(team.id)
            }
            if (receipt.committed && action === 'approve') {
              await this.unlockReadyDependentTasks(team, taskId, member.id)
            }
            return okResult({
              task: this.store.getTask(taskId),
              committed: receipt.committed,
              ...(autoBlocked ? { escalatedToHuman: true, rejectionCount: nextRejectionCount } : {}),
              ...(shouldWakeOwner && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
            })
          }

          const evidencePatch = this.buildEvidencePatchFromArgs(args)
          const receipt = await this.enqueueWrite(() =>
            this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'task/updated',
              payload: {
                taskId,
                ...(args.status ? { status: String(args.status) } : {}),
                ...(args.stage ? { stage: String(args.stage) } : {}),
                ...(artifacts !== undefined ? { artifacts } : {}),
                ...(args.branch ? { branch: String(args.branch) } : {}),
                ...(args.commitSha ? { commitSha: String(args.commitSha) } : {}),
                ...(args.mergeCommitSha ? { mergeCommitSha: String(args.mergeCommitSha) } : {}),
                ...(evidencePatch ? { verificationEvidence: evidencePatch } : {}),
              },
            }),
          )
          this.emitChange(team.id, ['tasks'])
          if (
            receipt.committed &&
            ((args.status && String(args.status) !== beforeTask.status) ||
              (artifacts && artifacts.length > 0) ||
              Boolean(args.commitSha) ||
              Boolean(evidencePatch))
          ) {
            this.recordTeamProgress(team.id)
          }
          if (receipt.committed && String(args.status ?? '') === 'done' && beforeTask.status !== 'done') {
            const updatedTask = this.store.getTask(taskId)
            await this.recordTeamSummary(team, {
              kind: 'task_completed',
              actor: member.id,
              actorHandle: member.handle,
              stage: updatedTask?.stage ?? beforeTask.stage,
              taskId,
              title: beforeTask.title,
              summary: `Completed task "${beforeTask.title}"${args.note ? ` — ${String(args.note)}` : ''}`,
              artifacts: artifacts ?? updatedTask?.artifacts ?? beforeTask.artifacts,
              branch: args.branch ? String(args.branch) : updatedTask?.branch ?? beforeTask.branch,
              commitSha: args.commitSha ? String(args.commitSha) : updatedTask?.commitSha ?? beforeTask.commitSha,
            })
            await this.unlockReadyDependentTasks(team, taskId, member.id)
          }
          return okResult({ task: this.store.getTask(taskId), committed: receipt.committed })
        }
        case 'tb_handoff': {
          const requestId = String(args.requestId ?? '').trim()
          const toHandle = String(args.toHandle ?? '').trim().replace(/^@/, '')
          const summary = String(args.summary ?? '').trim()
          if (!requestId || !toHandle || !summary) {
            return errResult('tool/invalid-args', 'requestId, toHandle, and summary are required')
          }
          const toHuman = isHumanHandle(toHandle)
          const target = toHuman ? undefined : this.store.getMemberByHandle(team.id, toHandle)
          if (!toHuman && !target) return errResult('member/not-found', `Handoff target "@${toHandle}" not found`)
          if (target && (target.state === 'archived' || target.state === 'paused')) {
            return errResult(
              'member/inactive',
              `Handoff target "@${target.handle}" is ${target.state} and cannot be woken.`,
              'Choose another active teammate from the roster or hand off to "@human".',
            )
          }

          const createReviewTask = args.createReviewTask === true
          if (createReviewTask && target && target.id === member.id) {
            return errResult('task/self-review-forbidden', 'Cannot create a review_merge task assigned to yourself')
          }

          const gitState = await this.assertWorktreeCommittedForSync(member)
          const artifacts = this.normalizeStringList(args.artifacts)
          const nextStage = args.nextStage ? String(args.nextStage).trim() : undefined
          const transferOwnership = args.transferOwnership === true

          let task = args.taskId ? this.store.getTask(String(args.taskId)) : undefined
          const settings = this.store.getSettings(team.id)
          const evidencePatch = this.buildEvidencePatchFromArgs(args)
          const debateRound =
            args.debateRound !== undefined && Number.isFinite(Number(args.debateRound))
              ? Math.floor(Number(args.debateRound))
              : undefined
          const mergedEvidence = await this.enforceTriadGates({
            team,
            settings,
            caller: member,
            target,
            toHuman,
            task,
            action: 'handoff',
            nextStage,
            evidencePatch,
            debateRound,
          })
          const threadId = task?.threadId ?? (args.threadId ? String(args.threadId) : this.store.getMainThread(team.id)?.id)
          if (!threadId) return errResult('thread/not-found', 'No target thread for handoff')

          const branch = args.branch
            ? String(args.branch).trim() || undefined
            : gitState.isGitRepo
              ? gitState.branch
              : undefined
          const commitSha = args.commitSha
            ? String(args.commitSha).trim() || undefined
            : gitState.isGitRepo
              ? gitState.commitSha
              : undefined
          const targetLabel = toHuman ? HUMAN_ACTOR_ID : target!.handle
          const messageId = `msg-${randomUUID()}`
          const handoffHasProgress =
            createReviewTask ||
            toHuman ||
            transferOwnership ||
            artifacts.length > 0 ||
            Boolean(commitSha) ||
            Boolean(evidencePatch)
          const hopCheck = this.tryConsumeAutoHandoffHop(team.id, !toHuman && target ? [target.id] : [], {
            senderId: member.id,
            senderRunId: member.activeRunId,
            hadProgress: handoffHasProgress,
          })

          let createdReviewTaskId: string | undefined
          let createdHumanTaskId: string | undefined

          const receipt = await this.enqueueWrite(() => {
            if (task && evidencePatch) {
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}:update-evidence`,
                opType: 'task/updated',
                payload: {
                  taskId: task.id,
                  verificationEvidence: evidencePatch,
                },
              })
            }
            if (createReviewTask) {
              createdReviewTaskId = `task-${randomUUID()}`
              const titleLine =
                String(args.reviewTitle ?? '').trim() ||
                `Review & merge: ${task?.title ?? (summary.split(/\r?\n/)[0]?.trim().slice(0, 64) || 'Deliverables')}`
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}:create-review-task`,
                opType: 'task/created',
                payload: {
                  taskId: createdReviewTaskId,
                  threadId,
                  title: titleLine,
                  description: summary,
                  acceptance:
                    task?.acceptance ||
                    'Inspect committed deliverables on the source branch/commit, verify quality/tests, and approve or request changes.',
                  kind: 'review_merge',
                  stage: nextStage || 'review_merge',
                  status: 'review',
                  ownerMemberId: member.id,
                  reviewerMemberId: toHuman ? HUMAN_ACTOR_ID : target!.id,
                  dependsOn: task ? [task.id] : [],
                  artifacts: artifacts.length > 0 ? artifacts : task?.artifacts ?? [],
                  workspaceMode: member.worktree?.mode ?? 'worktree',
                  ...(branch ? { branch, sourceBranch: branch } : {}),
                  ...(commitSha ? { commitSha, sourceCommitSha: commitSha } : {}),
                  ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                },
              })
            } else if (toHuman) {
              if (task) {
                if (task.reviewerMemberId !== HUMAN_ACTOR_ID) {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:set-human-reviewer`,
                    opType: 'task/updated',
                    payload: {
                      taskId: task.id,
                      reviewerMemberId: HUMAN_ACTOR_ID,
                      ...(nextStage ? { stage: nextStage } : {}),
                    },
                  })
                }
                if (task.status !== 'review' && task.status !== 'done') {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:submit-for-human`,
                    opType: 'task/submitted',
                    payload: {
                      taskId: task.id,
                      branch,
                      commitSha,
                      sourceBranch: branch,
                      sourceCommitSha: commitSha,
                      ...(artifacts.length > 0 ? { artifacts } : {}),
                      ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                    },
                  })
                }
              } else {
                createdHumanTaskId = `task-${randomUUID()}`
                const titleLine = summary.split(/\r?\n/)[0]?.trim().slice(0, 80) || 'Confirmation requested'
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:create-human-task`,
                  opType: 'task/created',
                  payload: {
                    taskId: createdHumanTaskId,
                    threadId,
                    title: titleLine,
                    description: summary,
                    acceptance: 'Human confirmation required',
                    kind: 'work',
                    ...(nextStage ? { stage: nextStage } : {}),
                    ownerMemberId: member.id,
                    reviewerMemberId: HUMAN_ACTOR_ID,
                    artifacts,
                    workspaceMode: member.worktree?.mode ?? 'worktree',
                    ...(branch ? { branch, sourceBranch: branch } : {}),
                    ...(commitSha ? { commitSha, sourceCommitSha: commitSha } : {}),
                    ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                  },
                })
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:submit-human-task`,
                  opType: 'task/submitted',
                  payload: {
                    taskId: createdHumanTaskId,
                    branch,
                    commitSha,
                    sourceBranch: branch,
                    sourceCommitSha: commitSha,
                    ...(artifacts.length > 0 ? { artifacts } : {}),
                    ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                  },
                })
              }
            } else if (transferOwnership && task && target) {
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}:transfer-owner`,
                opType: 'task/updated',
                payload: {
                  taskId: task.id,
                  ownerMemberId: target.id,
                  ...(task.reviewerMemberId === target.id ? { reviewerMemberId: null } : {}),
                  ...(nextStage ? { stage: nextStage } : {}),
                  ...(artifacts.length > 0 ? { artifacts } : {}),
                  ...(branch ? { branch, sourceBranch: branch } : {}),
                  ...(commitSha ? { commitSha, sourceCommitSha: commitSha } : {}),
                  ...(mergedEvidence ? { verificationEvidence: mergedEvidence } : {}),
                },
              })
            }

            const effectiveTaskId = createdReviewTaskId ?? task?.id ?? createdHumanTaskId
            const metaLines: string[] = []
            if (nextStage) metaLines.push(`Stage: \`${nextStage}\``)
            if (artifacts.length > 0) metaLines.push(`Artifacts: ${artifacts.map(a => `\`${a}\``).join(', ')}`)
            if (branch || commitSha) {
              const refText = commitSha ? `${branch ?? 'HEAD'} @ ${commitSha.slice(0, 12)}` : branch!
              const syncHint = commitSha
                ? artifacts[0]
                  ? ` (inspect via \`git show ${commitSha.slice(0, 12)}:${artifacts[0]}\` or sync via \`git merge ${commitSha.slice(0, 12)}\`)`
                  : ` (inspect via \`git show ${commitSha.slice(0, 12)}\` or sync via \`git merge ${commitSha.slice(0, 12)}\`)`
                : ''
              metaLines.push(`Git Commit: \`${refText}\`${syncHint}`)
            }
            if (createdReviewTaskId) {
              metaLines.push(`Review & Merge Task: \`${createdReviewTaskId}\` (status: \`review\`, reviewer: @${targetLabel})`)
            }

            const body = [
              `Handoff to @${targetLabel}${effectiveTaskId ? ` on task \`${effectiveTaskId}\`` : ''}:`,
              ...(metaLines.length > 0 ? ['', ...metaLines] : []),
              '',
              summary,
            ].join('\n')

            const r = this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'message/posted',
              payload: {
                messageId,
                threadId,
                author: member.id,
                body,
                mentions: [targetLabel.toLowerCase()],
                ...(effectiveTaskId ? { taskId: effectiveTaskId } : {}),
                ...(member.activeRunId ? { runId: member.activeRunId } : {}),
              },
            })
            if (r.committed && target) {
              if (hopCheck.allowed) {
                const structuredTaskId = createReviewTask
                  ? createdReviewTaskId
                  : transferOwnership && task
                    ? task.id
                    : task &&
                        task.status !== 'done' &&
                        (task.ownerMemberId === target.id || task.reviewerMemberId === target.id)
                      ? task.id
                      : undefined
                this.store.commitOp({
                  teamId: team.id,
                  actor: 'system',
                  idempotencyKey: `del-create:${messageId}:${target.id}`,
                  opType: 'delivery/created',
                  payload: {
                    deliveryId: `del-${randomUUID()}`,
                    memberId: target.id,
                    messageIds: [messageId],
                    threadIds: [threadId],
                    ...(structuredTaskId ? { taskId: structuredTaskId } : {}),
                    kind: createReviewTask ? 'review_requested' : 'task_handoff',
                    priority: createReviewTask ? 1 : 2,
                    sourceActor: member.id,
                    ...(member.activeRunId ? { sourceRunId: member.activeRunId } : {}),
                  },
                })
              } else {
                this.commitHopGuardrailAlert(
                  team.id,
                  threadId,
                  member.handle,
                  hopCheck.currentHops,
                  hopCheck.maxHops,
                  messageId,
                  hopCheck.reason,
                )
              }
            }
            return r
          })

          if (args.taskId) task = this.store.getTask(String(args.taskId))
          this.emitChange(team.id, ['messages', 'threads', 'tasks'])
          if (receipt.committed) {
            const firstSummaryLine = summary.split(/\r?\n/)[0]?.trim() || summary.slice(0, 160)
            await this.recordTeamSummary(team, {
              kind: 'task_handoff',
              actor: member.id,
              actorHandle: member.handle,
              stage: nextStage ?? task?.stage,
              taskId: createdReviewTaskId ?? task?.id ?? createdHumanTaskId,
              title: task?.title ?? `Handoff to @${targetLabel}`,
              summary: `Handed off to @${targetLabel}${createReviewTask ? ' (with review_merge task)' : ''}: ${firstSummaryLine}`,
              artifacts: artifacts.length > 0 ? artifacts : task?.artifacts,
              branch,
              commitSha,
            })
          }
          if (receipt.committed && target && hopCheck.allowed) {
            this.releaseDeferredDeliveries({
              teamId: team.id,
              recipientId: target.id,
              ...(member.activeRunId ? { senderRunId: member.activeRunId } : {}),
            })
            void this.schedulePendingDeliveries(team.id)
          }
          return okResult({
            messageId,
            threadId,
            handedOffTo: toHuman ? HUMAN_ACTOR_ID : target!.id,
            ...(branch ? { branch } : {}),
            ...(commitSha ? { commitSha } : {}),
            ...(createdReviewTaskId ? { reviewTaskId: createdReviewTaskId } : {}),
            committed: receipt.committed,
            ...(!toHuman && target && !hopCheck.allowed ? { wakeupPausedByGuardrail: true } : {}),
          })
        }
        case 'tb_status': {
          const role = await this.resolveRoleForMember(team, member)
          return okResult({
            memberId: member.id,
            handle: member.handle,
            state: member.state,
            activeRunId: member.activeRunId,
            todayTokens: member.todayTokens,
            totalTokens: member.totalTokens,
            maxTokensPerDay: role.config.budget.maxTokensPerDay,
            maxTurnsPerRun: role.config.budget.maxTurnsPerRun,
          })
        }
        case 'tb_memory_read': {
          await this.ensureMemberPrivateSpace(team.id, member.id)
          const noteRaw = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : undefined
          const target = this.resolveMemberMemoryTarget(team.id, member.id, noteRaw)
          let content = ''
          let exists = false
          try {
            content = await readFile(target.filePath, 'utf8')
            exists = true
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          }
          const buf = Buffer.from(content, 'utf8')
          const truncated = buf.byteLength > target.maxBytes
          const returnedContent = truncated ? buf.subarray(0, target.maxBytes).toString('utf8') : content
          const listNotes = args.listNotes !== false
          const notes = listNotes ? await this.listMemberNoteSlugs(team.id, member.id) : undefined
          return okResult({
            scope: target.isIndex ? 'index' : 'note',
            ...(target.noteSlug ? { note: target.noteSlug } : {}),
            path: target.relPath,
            exists,
            content: returnedContent,
            bytes: buf.byteLength,
            maxBytes: target.maxBytes,
            truncated,
            ...(notes !== undefined ? { notes } : {}),
          })
        }
        case 'tb_memory_write': {
          const requestId = String(args.requestId ?? '').trim()
          const content = String(args.content ?? '')
          if (!requestId || !content.trim()) {
            return errResult('tool/invalid-args', 'requestId and non-empty content are required')
          }
          const mode = args.mode === 'append' ? 'append' : 'replace'
          const noteRaw = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : undefined
          await this.ensureMemberPrivateSpace(team.id, member.id)
          const target = this.resolveMemberMemoryTarget(team.id, member.id, noteRaw)
          const dedupKey = `${member.id}:${requestId}`
          if (this.memoryWriteRequestIds.has(dedupKey)) {
            let existing = ''
            try {
              existing = await readFile(target.filePath, 'utf8')
            } catch {
              existing = ''
            }
            return okResult({
              scope: target.isIndex ? 'index' : 'note',
              ...(target.noteSlug ? { note: target.noteSlug } : {}),
              path: target.relPath,
              bytes: Buffer.byteLength(existing, 'utf8'),
              committed: false,
            })
          }

          let nextContent = content
          if (mode === 'append') {
            let prev = ''
            try {
              prev = await readFile(target.filePath, 'utf8')
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            }
            const trimmedPrev = prev.trimEnd()
            nextContent = trimmedPrev ? `${trimmedPrev}\n\n${content.trimStart()}` : content
          }
          if (!nextContent.endsWith('\n')) {
            nextContent = `${nextContent}\n`
          }
          const byteLength = Buffer.byteLength(nextContent, 'utf8')
          if (byteLength > target.maxBytes) {
            return errResult(
              'memory/too-large',
              `${target.relPath} exceeds maximum size (${byteLength} > ${target.maxBytes} bytes).`,
              target.isIndex
                ? 'Keep memory.md concise (<= 8 KiB) as an index and store detailed notes via tb_memory_write with the "note" parameter.'
                : 'Split large notes into smaller topic-specific notes.',
            )
          }

          await writeFile(target.filePath, nextContent, 'utf8')
          this.memoryWriteRequestIds.add(dedupKey)
          return okResult({
            scope: target.isIndex ? 'index' : 'note',
            ...(target.noteSlug ? { note: target.noteSlug } : {}),
            path: target.relPath,
            mode,
            bytes: byteLength,
            maxBytes: target.maxBytes,
            committed: true,
          })
        }
        case 'tb_team_summary': {
          const limit = typeof args.limit === 'number' ? args.limit : Number(args.limit ?? 20)
          const stage = typeof args.stage === 'string' && args.stage.trim() ? args.stage.trim() : undefined
          const memberHandle =
            typeof args.memberHandle === 'string' && args.memberHandle.trim()
              ? args.memberHandle.trim().replace(/^@/, '')
              : undefined
          const kind = typeof args.kind === 'string' && args.kind.trim() ? (args.kind.trim() as TeamSummaryKind) : undefined
          const entries = this.store.listTeamSummaries(team.id, {
            limit: Number.isFinite(limit) ? limit : 20,
            ...(stage ? { stage } : {}),
            ...(memberHandle ? { memberHandle } : {}),
            ...(kind ? { kind } : {}),
          })
          return okResult({
            summaryFile: TEAM_SUMMARY_REL_PATH,
            totalReturned: entries.length,
            entries,
          })
        }
        case 'tb_queue_claim': {
          const requestId = String(args.requestId ?? '').trim()
          const requestedIds = this.normalizeStringList(args.queueIds)
          if (!requestId || requestedIds.length === 0) {
            return errResult('tool/invalid-args', 'requestId and non-empty queueIds are required')
          }
          const dedupKey = `${member.id}:${requestId}`
          const cached = this.queueClaimIdempotency.get(dedupKey)
          if (cached) {
            return okResult({ ...cached, committed: false })
          }

          const currentPlan = this.planPendingBucketsForMember(team.id, member.id)
          const bucketByQueueId = new Map<string, PlannedDeliveryBucket>()
          const bucketByDeliveryId = new Map<string, PlannedDeliveryBucket>()
          for (const bucket of currentPlan.allBuckets) {
            bucketByQueueId.set(bucket.queueId.toLowerCase(), bucket)
            for (const del of bucket.deliveries) {
              bucketByDeliveryId.set(del.id.toLowerCase(), bucket)
            }
          }

          const matchedBuckets: PlannedDeliveryBucket[] = []
          const seenBucketKeys = new Set<string>()
          const unmatchedQueueIds: string[] = []
          for (const rawId of requestedIds) {
            const key = rawId.toLowerCase()
            const bucket = bucketByQueueId.get(key) ?? bucketByDeliveryId.get(key)
            if (!bucket) {
              unmatchedQueueIds.push(rawId)
              continue
            }
            if (!seenBucketKeys.has(bucket.bucketKey)) {
              seenBucketKeys.add(bucket.bucketKey)
              matchedBuckets.push(bucket)
            }
          }

          const targetDeliveries = matchedBuckets.flatMap(b => b.deliveries)
          const hasActiveRun = this.activeRunClaimedDeliveries.has(member.id)
          const nextState: 'delivering' | 'delivered' = hasActiveRun ? 'delivering' : 'delivered'
          const claimedDeliveries: Delivery[] = []

          if (targetDeliveries.length > 0) {
            await this.enqueueWrite(() => {
              const livePending = new Map(
                this.store
                  .listPendingDeliveries(team.id)
                  .filter(d => d.memberId === member.id)
                  .map(d => [d.id, d]),
              )
              for (const del of targetDeliveries) {
                const fresh = livePending.get(del.id)
                if (!fresh) continue
                const nextAttempts = fresh.attempts + 1
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `queue-claim:${member.id}:${requestId}:${fresh.id}:${nextAttempts}`,
                  opType: 'delivery/updated',
                  payload: {
                    deliveryId: fresh.id,
                    state: nextState,
                    attempts: nextAttempts,
                  },
                })
                claimedDeliveries.push({ ...fresh, state: nextState, attempts: nextAttempts })
              }
            })
          }

          if (hasActiveRun && claimedDeliveries.length > 0) {
            this.activeRunClaimedDeliveries.get(member.id)!.push(...claimedDeliveries)
          }

          const claimedDeliveryIdSet = new Set(claimedDeliveries.map(d => d.id))
          const authorNames = this.buildAuthorNameMap(team.id)
          const claimedItems = matchedBuckets
            .filter(b => b.deliveries.some(d => claimedDeliveryIdSet.has(d.id)))
            .map(b => ({
              queueId: b.queueId,
              priorityLabel: b.priorityLabel,
              threadId: b.threadId,
              ...(b.taskId ? { taskId: b.taskId } : {}),
              fromHandles: b.fromHandles,
              messages: b.messages.map(m => ({
                messageId: m.id,
                threadId: m.threadId,
                authorHandle: authorNames.get(m.author) ?? m.author,
                ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                body: m.body,
                createdAt: m.createdAt,
              })),
            }))

          if (claimedDeliveries.length > 0) {
            this.emitChange(team.id, ['members'])
          }

          const remainingCount = this.planPendingBucketsForMember(team.id, member.id).allBuckets.length
          const resultPayload = {
            claimed: claimedItems,
            claimedCount: claimedItems.length,
            unmatchedQueueIds,
            remainingQueuedCount: remainingCount,
            deliveryGuidance:
              'Close out each absorbed task/origin separately via dedicated tb_handoff / tb_reply / tb_task_update mentioning the corresponding downstream @handle; keep Git commits cleanly scoped per reviewable unit.',
          }
          this.queueClaimIdempotency.set(dedupKey, resultPayload)
          return okResult({ ...resultPayload, committed: claimedDeliveries.length > 0 })
        }
        case 'tb_verify_run': {
          const requestId = String(args.requestId ?? '').trim()
          const taskId = String(args.taskId ?? '').trim()
          if (!requestId || !taskId) {
            return errResult('tool/invalid-args', 'requestId and taskId are required')
          }
          const dedupKey = `${member.id}:${requestId}`
          const cached = this.verifyRunIdempotency.get(dedupKey)
          if (cached) {
            return okResult({ ...cached, committed: false })
          }

          const task = this.store.getTask(taskId)
          if (!task || task.teamId !== team.id) {
            return errResult('task/not-found', `Task "${taskId}" not found`)
          }

          const settings = this.store.getSettings(team.id)
          const explicitCommands = this.normalizeStringList(args.commands)
          const commandsToRun = explicitCommands.length > 0 ? explicitCommands : [...settings.verificationCommands]
          const validatorTestFiles =
            args.validatorTestFiles !== undefined ? this.normalizeStringList(args.validatorTestFiles) : undefined

          const worktreePath = member.worktree?.path ?? team.workspacePath
          if (validatorTestFiles && validatorTestFiles.length > 0) {
            await this.assertValidatorTestFilesExist(worktreePath, team.workspacePath, validatorTestFiles)
          }

          const commandResults: VerificationCommandResult[] = []
          for (const cmd of commandsToRun) {
            const res = await runVerificationCommand(cmd, worktreePath)
            commandResults.push(res)
          }
          const allPassed = commandResults.every(r => r.passed)

          const isGit = await this.worktrees.isGitRepo(worktreePath)
          const commitSha = isGit ? await this.worktrees.resolveHeadCommitSha(worktreePath) : undefined
          const branch = isGit ? await this.worktrees.resolveHeadBranch(worktreePath) : undefined
          const diffTarget = commitSha ?? task.sourceCommitSha ?? task.commitSha ?? 'HEAD'
          const diffBase =
            member.worktree?.base && member.worktree.base !== branch ? member.worktree.base : undefined
          const diffStat = isGit
            ? await this.worktrees.getCommitDiffStat(worktreePath, diffTarget, diffBase)
            : undefined

          const evidence: VerificationEvidence = {
            verifiedAt: new Date().toISOString(),
            verifiedBy: member.id,
            verifiedByHandle: member.handle,
            ...(commitSha ? { commitSha } : {}),
            allPassed,
            commands: commandResults,
            ...(diffStat ? { diffStat } : {}),
            ...(validatorTestFiles !== undefined ? { validatorTestFiles } : {}),
          }

          const receipt = await this.enqueueWrite(() =>
            this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'task/updated',
              payload: {
                taskId: task.id,
                ...(branch ? { branch } : {}),
                ...(commitSha ? { commitSha } : {}),
                verificationEvidence: evidence,
              },
            }),
          )
          this.emitChange(team.id, ['tasks'])
          if (receipt.committed) {
            this.recordTeamProgress(team.id)
          }

          const payload = {
            task: this.store.getTask(task.id),
            evidence,
            allPassed,
            passedCount: commandResults.filter(c => c.passed).length,
            totalCommands: commandResults.length,
          }
          this.verifyRunIdempotency.set(dedupKey, payload)
          return okResult({ ...payload, committed: receipt.committed })
        }
        case 'tb_blackboard_post': {
          const requestId = String(args.requestId ?? '').trim()
          const topic = String(args.topic ?? '').trim()
          const summary = String(args.summary ?? '').trim()
          if (!requestId || !topic || !summary) {
            return errResult('tool/invalid-args', 'requestId, topic, and summary are required')
          }
          const dedupKey = `${member.id}:${requestId}`
          const cached = this.blackboardPostIdempotency.get(dedupKey)
          if (cached) {
            return okResult({ ...cached, committed: false })
          }

          const breaking = args.breaking === true
          const artifacts = this.normalizeStringList(args.artifacts)
          const seq = await this.recordTeamSummary(team, {
            kind: 'shared_blackboard',
            actor: member.id,
            actorHandle: member.handle,
            title: topic,
            summary,
            artifacts,
            breaking,
          })

          const steeredHandles = breaking
            ? await this.steerActiveBlackboardAlert(team, member, topic, summary, seq)
            : []

          const payload = {
            seq,
            topic,
            breaking,
            steeredHandles,
          }
          this.blackboardPostIdempotency.set(dedupKey, payload)
          return okResult({ ...payload, committed: true })
        }
        case 'tb_file_lock': {
          const targetPath = String(args.path ?? '').trim()
          if (!targetPath) return errResult('tool/invalid-args', 'path is required')
          if (this.isMemberInIsolatedWorktree(team, member)) {
            return okResult({
              acquired: true,
              isolatedWorktree: true,
              path: targetPath,
              note: 'Member runs in an isolated Git worktree; no cross-member file lock is required.',
            })
          }
          const dirRoot = member.worktree?.path ?? team.workspacePath
          const res = await this.fileLeases.acquire({
            dirRoot,
            relPath: targetPath,
            teamId: team.id,
            memberId: member.id,
            handle: member.handle,
            ...(member.activeRunId ? { runId: member.activeRunId } : {}),
            ...(typeof args.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}),
            ...(typeof args.ttlMs === 'number' && Number.isFinite(args.ttlMs) ? { ttlMs: args.ttlMs } : {}),
            ...(typeof args.waitMs === 'number' && Number.isFinite(args.waitMs) ? { waitMs: args.waitMs } : {}),
          })
          if (res.acquired && member.activeRunId) {
            this.conflictTracker.recordFileLock(member.activeRunId, res.path)
          }
          return okResult(res)
        }
        case 'tb_file_unlock': {
          const targetPath = String(args.path ?? '').trim()
          if (!targetPath) return errResult('tool/invalid-args', 'path is required')
          if (this.isMemberInIsolatedWorktree(team, member)) {
            return okResult({ released: true, isolatedWorktree: true, path: targetPath })
          }
          const dirRoot = member.worktree?.path ?? team.workspacePath
          const res = this.fileLeases.release({
            dirRoot,
            relPath: targetPath,
            memberId: member.id,
          })
          return okResult(res)
        }
        default:
          return errResult('tool/unknown', `Unknown Team Buddy tool: "${toolName}"`)
      }
    } catch (error) {
      if (error instanceof TeamBuddyError) {
        return { ok: false, error: error.toToolError() }
      }
      return errResult('tool/internal', error instanceof Error ? error.message : String(error))
    }
  }

  // ---- Scheduler & Delivery Execution ----

  private resolveMessageRecipients(
    teamId: string,
    threadId: string,
    authorId: string,
    mentions: readonly string[],
  ): string[] {
    const members = this.store.listMembers(teamId).filter(m => m.state !== 'archived' && m.state !== 'paused' && m.id !== authorId)
    const recipients = new Set<string>()

    for (const handle of mentions) {
      const m = members.find(x => x.handle.toLowerCase() === handle.toLowerCase())
      if (m) recipients.add(m.id)
    }

    const thread = this.store.getThread(threadId)
    if (thread?.kind === 'dm') {
      for (const participant of thread.participants) {
        if (participant !== authorId && participant !== 'human') {
          if (members.some(m => m.id === participant)) recipients.add(participant)
        }
      }
    }
    return [...recipients]
  }

  private isMemberInIsolatedWorktree(team: Team, member: Member): boolean {
    if (!member.worktree) return false
    if (member.worktree.mode === 'shared') return false
    return normalizeDirLockKey(member.worktree.path) !== normalizeDirLockKey(team.workspacePath)
  }

  private acquireDirLock(dirKey: string, memberId: string, mode: 'read' | 'write'): void {
    let entry = this.dirLocks.get(dirKey)
    if (!entry) {
      entry = { readerMemberIds: new Set() }
      this.dirLocks.set(dirKey, entry)
    }
    if (mode === 'write') {
      entry.writerMemberId = memberId
    } else {
      entry.readerMemberIds.add(memberId)
    }
    this.memberDirLock.set(memberId, { dirKey, mode })
  }

  private releaseDirLock(memberId: string): string | undefined {
    const held = this.memberDirLock.get(memberId)
    if (!held) return undefined
    this.memberDirLock.delete(memberId)
    const entry = this.dirLocks.get(held.dirKey)
    if (entry) {
      if (held.mode === 'write' && entry.writerMemberId === memberId) {
        entry.writerMemberId = undefined
      } else {
        entry.readerMemberIds.delete(memberId)
      }
      if (!entry.writerMemberId && entry.readerMemberIds.size === 0) {
        this.dirLocks.delete(held.dirKey)
      }
    }
    return held.dirKey
  }

  private formatDirLockHolders(dirKey: string): string {
    const entry = this.dirLocks.get(dirKey)
    if (!entry) return ''
    const ids: string[] = []
    if (entry.writerMemberId) ids.push(entry.writerMemberId)
    for (const r of entry.readerMemberIds) ids.push(r)
    return ids
      .map(id => {
        const m = this.store.getMember(id)
        return m ? `@${m.handle}` : id
      })
      .join(', ')
  }

  async schedulePendingDeliveries(
    teamId: string,
    opts: { steer?: boolean; triggerByHuman?: boolean } = {},
  ): Promise<void> {
    const run = this.scheduleTail.then(
      () => this.schedulePendingDeliveriesInner(teamId, opts),
      () => this.schedulePendingDeliveriesInner(teamId, opts),
    )
    this.scheduleTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async schedulePendingDeliveriesInner(
    teamId: string,
    opts: { steer?: boolean; triggerByHuman?: boolean } = {},
  ): Promise<void> {
    if (this.disposed) return
    const team = this.store.getTeam(teamId)
    if (!team) return
    const settings = this.store.getSettings(teamId)
    if (settings.emergencyStopped) return

    const pausedTaskIds = new Set(
      this.store
        .listTasks(teamId)
        .filter(t => t.status === 'paused')
        .map(t => t.id),
    )
    const pending = this.store
      .listPendingDeliveries(teamId)
      .filter(d => !this.deferredDeliveries.has(d.id) && (!d.taskId || !pausedTaskIds.has(d.taskId)))
    if (pending.length === 0) {
      let cleared = false
      for (const m of this.store.listMembers(teamId)) {
        if (this.memberWaitingDirLockBy.delete(m.id)) cleared = true
      }
      if (cleared) this.emitChange(teamId, ['members'])
      return
    }

    // Group pending deliveries by member, then plan priority-ordered smart buckets per member
    // (pop ONLY the highest-priority head bucket per run; keep remaining buckets pending for
    // `Queued Next` radar / `tb_queue_claim` / subsequent turns).
    const byMember = new Map<string, typeof pending>()
    for (const del of pending) {
      const list = byMember.get(del.memberId) ?? []
      list.push(del)
      byMember.set(del.memberId, list)
    }

    const teamMembers = this.store.listMembers(teamId)
    const dbActiveCount = teamMembers.filter(m => m.state === 'running' || m.state === 'waiting_approval').length
    const lockActiveCount = teamMembers.filter(m => this.memberRunLocks.has(m.id)).length
    let availableSlots = Math.max(0, settings.maxConcurrentRuns - Math.max(dbActiveCount, lockActiveCount))

    // Pre-resolve physical directory lock key and read/write mode for each pending member.
    interface Candidate {
      readonly memberId: string
      readonly member: Member
      readonly batch: readonly Delivery[]
      readonly dirKey: string
      readonly accessMode: 'read' | 'write'
    }
    const candidates: Candidate[] = []
    for (const [memberId, memberPending] of byMember.entries()) {
      const member = this.store.getMember(memberId)
      if (!member || member.state === 'archived' || member.state === 'paused' || member.state === 'error') {
        this.memberWaitingDirLockBy.delete(memberId)
        continue
      }
      const plan = this.planPendingBucketsForMember(teamId, memberId, memberPending)
      const headBatch = plan.headBucket?.deliveries
      if (!headBatch || headBatch.length === 0) continue

      if (this.memberRunLocks.has(memberId)) {
        if (opts.steer) {
          void this.steerActiveMember(teamId, member, headBatch)
        }
        continue
      }
      let accessMode: 'read' | 'write' = 'write'
      try {
        const role = await this.resolveRoleForMember(team, member)
        accessMode = role.config.capabilities.fs === 'write' ? 'write' : 'read'
      } catch {
        accessMode = 'write'
      }
      const dirKey = normalizeDirLockKey(member.worktree?.path ?? team.workspacePath)
      candidates.push({ memberId, member, batch: headBatch, dirKey, accessMode })
    }

    const useSerializedSharedDirLock = (settings.sharedDirLockMode ?? 'parallel') === 'serialized'

    // Fair per-physical-directory Read-Write Lock:
    // - Independent git worktrees have distinct dirKeys -> always run in full parallel, zero locking overhead.
    // - Shared/non-git directories:
    //   - `parallel` (default): run concurrently up to `maxConcurrentRuns` with cooperative `tb_file_lock` leases
    //     and automatic concurrent-write conflict detection + pre-overwrite backup.
    //   - `serialized`: single writer exclusive, multiple readers concurrent, queued writers prevent starvation.
    const queuedWriterDirs = new Set<string>()
    let waitHintsChanged = false

    for (const cand of candidates) {
      if (availableSlots <= 0) break

      const isolatedWorktree = this.isMemberInIsolatedWorktree(team, cand.member)
      const enforceDirLock = !isolatedWorktree && useSerializedSharedDirLock

      if (enforceDirLock) {
        const lock = this.dirLocks.get(cand.dirKey)
        const canAcquire =
          cand.accessMode === 'write'
            ? !lock || (!lock.writerMemberId && lock.readerMemberIds.size === 0)
            : (!lock || !lock.writerMemberId) && !queuedWriterDirs.has(cand.dirKey)

        if (!canAcquire) {
          if (cand.accessMode === 'write') {
            queuedWriterDirs.add(cand.dirKey)
          }
          const holders = this.formatDirLockHolders(cand.dirKey) || 'writer'
          if (this.memberWaitingDirLockBy.get(cand.memberId) !== holders) {
            this.memberWaitingDirLockBy.set(cand.memberId, holders)
            waitHintsChanged = true
          }
          continue
        }
      }

      if (this.memberWaitingDirLockBy.delete(cand.memberId)) {
        waitHintsChanged = true
      }

      availableSlots--
      this.memberRunLocks.add(cand.memberId)
      if (enforceDirLock) {
        this.acquireDirLock(cand.dirKey, cand.memberId, cand.accessMode)
      }

      const batchPromise = this.executeMemberBatch(teamId, cand.memberId, cand.batch, opts.triggerByHuman === true)
        .catch(() => undefined)
        .finally(() => {
          this.activeBatches.delete(batchPromise)
          this.memberRunLocks.delete(cand.memberId)
          this.releaseDirLock(cand.memberId)
          if (this.disposed) return
          if (this.store.listPendingDeliveries(teamId).length > 0) {
            void this.schedulePendingDeliveries(teamId)
          }
          // Also wake any other team waiting on the same physical directory.
          for (const other of this.store.listTeams()) {
            if (other.id !== teamId && this.store.listPendingDeliveries(other.id).length > 0) {
              void this.schedulePendingDeliveries(other.id)
            }
          }
        })
      this.activeBatches.add(batchPromise)
    }

    if (waitHintsChanged) {
      this.emitChange(teamId, ['members'])
    }
  }

  private async steerActiveMember(teamId: string, member: Member, batch: readonly Delivery[]): Promise<void> {
    const active = this.activeSessions.get(member.id)
    if (!active || !member.activeRunId) return
    const team = this.requireTeam(teamId)
    const role = await this.resolveRoleForMember(team, member)
    const prompt = await this.buildPromptForBatch(team, member, role, batch)
    const receipt = await active.adapter.deliver(
      active.session,
      {
        deliveryId: batch[0]!.id,
        runId: member.activeRunId,
        prompt,
        messageIds: batch.flatMap(b => b.messageIds),
        threadIds: [...new Set(batch.flatMap(b => b.threadIds))],
      },
      'steer',
    )
    // Only mark delivered when the adapter actually accepted mid-turn steering;
    // adapters without native steer (e.g. Antigravity ACP) return accepted:false so
    // the P0 message safely remains queued at head for the immediate next turn.
    if (receipt.accepted) {
      await this.markDeliveriesState(teamId, batch, 'delivered')
      this.emitChange(teamId, ['members'])
    }
  }

  private async executeMemberBatch(
    teamId: string,
    memberId: string,
    batch: readonly Delivery[],
    triggerByHuman: boolean,
  ): Promise<void> {
    if (this.disposed) return
    const team = this.requireTeam(teamId)
    const member = this.requireMember(memberId)
    const role = await this.resolveRoleForMember(team, member)
    if (this.disposed) return
    const settings = this.store.getSettings(teamId)

    // Budget gate
    if (member.todayTokens >= role.config.budget.maxTokensPerDay) {
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `budget-pause:${memberId}:${Date.now()}`,
          opType: 'member/state-changed',
          payload: {
            memberId,
            state: 'paused',
            error: `Daily token budget (${role.config.budget.maxTokensPerDay}) exceeded`,
          },
        })
      })
      this.emitChange(teamId, ['members'])
      return
    }

    const adapter = this.adapters.get(member.runtime)
    if (!adapter) {
      await this.markDeliveriesState(teamId, batch, 'failed', `No adapter registered for runtime "${member.runtime}"`)
      return
    }

    await this.markDeliveriesState(teamId, batch, 'delivering')
    this.activeRunClaimedDeliveries.set(memberId, [])
    const runId = `run-${randomUUID()}`
    const threadIds = [...new Set(batch.flatMap(b => b.threadIds))]
    const messageIds = [...new Set(batch.flatMap(b => b.messageIds))]
    const isIsolatedWorktree = this.isMemberInIsolatedWorktree(team, member)
    const trackSharedConflict = !isIsolatedWorktree && (settings.sharedDirLockMode ?? 'parallel') === 'parallel'
    const sharedDirPath = member.worktree?.path ?? team.workspacePath
    const sharedDirKey = normalizeDirLockKey(sharedDirPath)

    try {
      const active = await this.ensureActiveSession(team, member, role, adapter)
      this.clearIdleTimer(active)
      if (trackSharedConflict) {
        await this.conflictTracker.beginRun({
          dirKey: sharedDirKey,
          dirPath: sharedDirPath,
          memberId,
          handle: member.handle,
          runId,
        })
      }

      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `run-start:${runId}`,
          opType: 'run/started',
          payload: {
            runId,
            memberId,
            trigger: `delivery:${batch.map(b => b.id).join(',')}`,
            triggerThreadId: threadIds.length === 1 ? threadIds[0] : undefined,
            triggerByHuman,
            runtimeRef: active.session.binding,
          },
        })
      })
      this.emitChange(teamId, ['runs', 'members'])

      const handoverSection = active.needsHandover
        ? await this.buildMemberHandoverSection(team, member, batch)
        : undefined
      const blackboardPull = this.pullBlackboardUpdatesForMember(teamId, memberId)
      const remainingBuckets = this.planPendingBucketsForMember(teamId, memberId).allBuckets
      const queuedNextSection = formatQueuedNextPromptSection(remainingBuckets)
      const prompt = await this.buildPromptForBatch(
        team,
        member,
        role,
        batch,
        handoverSection,
        queuedNextSection,
        blackboardPull.section,
      )
      const outcomePromise = this.awaitRunCompletion(teamId, memberId, runId, active, settings)

      await adapter.deliver(
        active.session,
        {
          deliveryId: batch[0]!.id,
          runId,
          prompt,
          messageIds,
          threadIds,
        },
        'queue',
      )
      active.needsHandover = false
      if (blackboardPull.maxSeq > blackboardPull.prevCursor) {
        this.store.setMemberBlackboardCursor(teamId, memberId, blackboardPull.maxSeq)
      }

      await this.markDeliveriesState(teamId, batch, 'delivered')
      const outcome = await outcomePromise
      if (this.disposed) return

      const claimed = this.activeRunClaimedDeliveries.get(memberId) ?? []
      if (claimed.length > 0) {
        if (outcome.status === 'completed') {
          await this.markDeliveriesState(teamId, claimed, 'delivered')
        } else {
          await this.markDeliveriesState(
            teamId,
            claimed,
            'pending',
            `Rolled back to queue after run ${outcome.status}`,
          )
        }
      }

      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `run-end:${runId}`,
          opType: 'run/ended',
          payload: {
            runId,
            memberId,
            status: outcome.status,
            finalOutput: outcome.finalOutput,
            usage: outcome.usage,
            error: outcome.error,
            runtimeRef: active.adapter.snapshot(active.session).binding,
            maxConsecutiveFailures: settings.maxConsecutiveFailures,
          },
        })
      })
      this.emitChange(teamId, ['runs', 'members'])

      // Arm idle recycling timer for external runtimes (Codex / Antigravity).
      if (member.runtime !== 'dsh' && settings.idleDisposeMs > 0) {
        active.idleTimer = setTimeout(() => {
          void this.disposeMemberSession(memberId)
        }, settings.idleDisposeMs)
      }
    } catch (error) {
      if (this.disposed) return
      await this.markDeliveriesState(teamId, batch, 'failed', error instanceof Error ? error.message : String(error))
      const claimed = this.activeRunClaimedDeliveries.get(memberId) ?? []
      if (claimed.length > 0) {
        await this.markDeliveriesState(
          teamId,
          claimed,
          'pending',
          `Rolled back to queue after execution error: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      const existingRun = this.store.getRun(runId)
      if (existingRun && existingRun.status === 'running') {
        await this.enqueueWrite(() => {
          this.store.commitOp({
            teamId,
            actor: 'system',
            idempotencyKey: `run-end:${runId}`,
            opType: 'run/ended',
            payload: {
              runId,
              memberId,
              status: 'failed',
              error: {
                category: 'transport',
                code: 'run/execution-failed',
                message: error instanceof Error ? error.message : String(error),
                retryable: true,
              },
              maxConsecutiveFailures: settings.maxConsecutiveFailures,
            },
          })
        })
      }
      await this.disposeMemberSession(memberId)
      this.emitChange(teamId, ['runs', 'members'])
    } finally {
      this.fileLeases.releaseAllForMember(memberId, runId)
      if (trackSharedConflict) {
        try {
          const conflicts = await this.conflictTracker.endRun({
            dirKey: sharedDirKey,
            dirPath: sharedDirPath,
            memberId,
            handle: member.handle,
            runId,
          })
          if (conflicts.length > 0 && !this.disposed) {
            const mainThreadId = this.store.getMainThread(teamId)?.id
            if (mainThreadId) {
              const lines = conflicts.map(c =>
                c.backupRelPath
                  ? `- \`${c.relPath}\`: concurrently edited by @${c.previousMemberHandle} and @${c.currentMemberHandle} (previous version preserved at \`${c.backupRelPath}\`)`
                  : `- \`${c.relPath}\`: concurrently edited by @${c.previousMemberHandle} and @${c.currentMemberHandle}`,
              )
              await this.enqueueWrite(() => {
                this.store.commitOp({
                  teamId,
                  actor: 'system',
                  idempotencyKey: `shared-conflict:${runId}`,
                  opType: 'message/posted',
                  payload: {
                    messageId: `msg-${randomUUID()}`,
                    threadId: mainThreadId,
                    author: 'system',
                    body: `Shared-directory concurrent write conflict detected:\n${lines.join('\n')}\nTip: Use \`tb_file_lock\` before editing shared master files so teammates do not overwrite each other.`,
                    mentions: [],
                  },
                })
              })
              this.emitChange(teamId, ['messages', 'threads'])
            }
          }
        } catch {
          // non-fatal conflict tracking
        }
      }
      this.activeRunClaimedDeliveries.delete(memberId)
      const released = this.releaseDeferredDeliveries({ teamId, senderRunId: runId })
      if (released > 0 && !this.disposed) {
        void this.schedulePendingDeliveries(teamId)
      }
    }
  }

  private holdDeferredDelivery(teamId: string, deliveryId: string, recipientId: string, senderRunId: string): void {
    const existing = this.deferredDeliveries.get(deliveryId)
    if (existing) clearTimeout(existing.timer)
    const timer = setTimeout(() => {
      this.deferredDeliveries.delete(deliveryId)
      if (!this.disposed) {
        void this.schedulePendingDeliveries(teamId)
      }
    }, this.agentMessageDeferMs)
    this.deferredDeliveries.set(deliveryId, {
      deliveryId,
      teamId,
      recipientId,
      senderRunId,
      timer,
    })
  }

  private releaseDeferredDeliveries(filter: {
    readonly teamId: string
    readonly recipientId?: string
    readonly senderRunId?: string
  }): number {
    let released = 0
    for (const [deliveryId, hold] of [...this.deferredDeliveries.entries()]) {
      if (hold.teamId !== filter.teamId) continue
      if (filter.recipientId && hold.recipientId !== filter.recipientId) continue
      if (filter.senderRunId && hold.senderRunId !== filter.senderRunId) continue
      clearTimeout(hold.timer)
      this.deferredDeliveries.delete(deliveryId)
      released++
    }
    return released
  }

  private async ensureActiveSession(
    team: Team,
    member: Member,
    role: LoadedRolePack,
    adapter: RuntimeAdapter,
  ): Promise<ActiveSessionState> {
    let activeMember = member
    let worktreeExists = false
    if (activeMember.worktree?.path) {
      try {
        worktreeExists = (await stat(activeMember.worktree.path)).isDirectory()
      } catch {
        worktreeExists = false
      }
    }

    const existing = this.activeSessions.get(member.id)
    if (existing && activeMember.worktree && worktreeExists) return existing
    if (existing) {
      await this.disposeMemberSession(member.id)
    }

    const memberRootDir = await this.ensureMemberPrivateSpace(team.id, member.id)
    if (!activeMember.worktree || !worktreeExists) {
      const settings = this.store.getSettings(team.id)
      const ensuredWt = await this.worktrees.ensureWorktree({
        teamId: team.id,
        memberId: activeMember.id,
        workspacePath: team.workspacePath,
        mode: role.config.workspace.mode,
        branchPrefix: role.config.workspace.branchPrefix,
        customWorktreeRoot: settings.worktreeRoot || undefined,
      })
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `worktree-recovered:${activeMember.id}:${ensuredWt.branch}:${Date.now()}`,
          opType: 'member/worktree-bound',
          payload: { memberId: activeMember.id, worktree: ensuredWt },
        })
      })
      activeMember = this.store.getMember(activeMember.id) ?? { ...activeMember, worktree: ensuredWt }
      this.emitChange(team.id, ['members'])
    }

    const worktreePath = activeMember.worktree?.path ?? team.workspacePath
    const isIsolatedWorktree = this.isMemberInIsolatedWorktree(team, activeMember)
    const allowedTbTools = isIsolatedWorktree ? [...TB_TOOL_NAMES] : [...TB_ALL_TOOL_NAMES]
    const stableInstructions = buildStableInstructions(role, activeMember, team)
    const resolvedMcp = resolveMcpSecrets(role.mcp, this.resolveSecret)
    const roleWithSecrets: LoadedRolePack = { ...role, mcp: resolvedMcp }

    // Issue a Session-scoped Bearer token ONLY for external runtimes (Codex / Antigravity).
    let bridge: BridgeConnectionSpec | undefined
    let issuedToken: string | undefined
    const runtimeSessionId = `rs-${randomUUID()}`

    if (activeMember.runtime !== 'dsh') {
      const endpoint = this.bridgeServer.endpoint ?? (await this.bridgeServer.start())
      issuedToken = this.bridgeServer.issueSessionToken({
        teamId: team.id,
        memberId: activeMember.id,
        runtimeSessionId,
        allowedTools: allowedTbTools,
      })
      bridge = {
        endpoint,
        token: issuedToken,
        memberId: activeMember.id,
        bridgeScriptPath: this.bridgeScriptPath,
        allowedTools: allowedTbTools,
      }
    }

    const materialized = await adapter.materialize({
      team,
      member: activeMember,
      role: roleWithSecrets,
      worktreePath,
      memberRootDir,
      runtimeDir: this.memberRuntimeDir(team.id, activeMember.id),
      stableInstructions,
      allowedTbTools,
      ...(bridge ? { bridge } : {}),
      resolveSecret: this.resolveSecret,
    })

    // Sync anti-pollution git info/exclude whenever an adapter wrote or cleared managed files in worktree.
    if (
      activeMember.worktree &&
      (materialized.managedWorktreePaths.length > 0 || activeMember.worktree.managedExcludeEntries.length > 0)
    ) {
      await this.worktrees.syncManagedExclude(
        activeMember.worktree.path,
        memberDirName(activeMember.id),
        materialized.managedWorktreePaths,
      )
      const updatedWt = { ...activeMember.worktree, managedExcludeEntries: materialized.managedWorktreePaths }
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `wt-exclude:${activeMember.id}:${materialized.packHash}:${Date.now()}`,
          opType: 'member/worktree-bound',
          payload: { memberId: activeMember.id, worktree: updatedWt },
        })
      })
    }

    const validResumeBinding =
      activeMember.binding && activeMember.binding.runtime === activeMember.runtime
        ? activeMember.binding
        : undefined
    const session = await adapter.start({
      team,
      member: activeMember,
      role: roleWithSecrets,
      materialized,
      ...(validResumeBinding ? { resumeBinding: validResumeBinding } : {}),
      ...(bridge ? { bridge } : {}),
    })

    if (session.binding) {
      if (session.binding.runtime === 'dsh' && session.binding.sessionId) {
        this.registerDshSessionBinding(member.id, session.binding.sessionId)
      }
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `bind:${member.id}:${JSON.stringify(session.binding)}`,
          opType: 'member/bound',
          payload: { memberId: member.id, binding: session.binding },
        })
      })
    }

    const origin = session.sessionOrigin ?? (validResumeBinding ? 'resumed' : 'fresh')
    const active: ActiveSessionState = {
      adapter,
      session,
      ...(issuedToken ? { token: issuedToken } : {}),
      needsHandover: origin !== 'resumed',
    }
    this.activeSessions.set(member.id, active)
    return active
  }

  private async awaitRunCompletion(
    teamId: string,
    memberId: string,
    runId: string,
    active: ActiveSessionState,
    settings: TeamSettings,
  ): Promise<{
    status: 'completed' | 'failed' | 'cancelled'
    finalOutput: string
    usage: { inputTokens: number; outputTokens: number }
    error?: RuntimeEvent & { type: 'error' } extends { error: infer E } ? E : never
  }> {
    let finalOutput = ''
    let inputTokens = 0
    let outputTokens = 0

    for await (const ev of active.adapter.events(active.session)) {
      if (ev.type === 'binding') {
        await this.enqueueWrite(() => {
          this.store.commitOp({
            teamId,
            actor: 'system',
            idempotencyKey: `bind:${memberId}:${JSON.stringify(ev.runtimeRef)}`,
            opType: 'member/bound',
            payload: { memberId, binding: ev.runtimeRef },
          })
        })
      } else if (ev.type === 'usage') {
        inputTokens += ev.inputTokens ?? 0
        outputTokens += ev.outputTokens ?? 0
      } else if (ev.type === 'tool.call') {
        this.conflictTracker.recordToolCall(runId, {
          callId: ev.id,
          name: ev.name,
          inputDigest: ev.inputDigest,
          summary: ev.summary,
        })
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'tool.call',
          payload: { id: ev.id, name: ev.name, inputDigest: ev.inputDigest, summary: ev.summary },
        })
      } else if (ev.type === 'tool.result') {
        this.conflictTracker.recordToolResult(runId, {
          callId: ev.id,
          ok: ev.ok,
          summary: ev.summary,
        })
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'tool.result',
          payload: { id: ev.id, ok: ev.ok, summary: ev.summary },
        })
      } else if (ev.type === 'permission.request') {
        const expiresAt = new Date(Date.now() + settings.approvalTimeoutMs).toISOString()
        await this.enqueueWrite(() => {
          this.store.commitOp({
            teamId,
            actor: 'system',
            idempotencyKey: `approval-req:${ev.request.id}`,
            opType: 'approval/requested',
            payload: {
              approvalId: ev.request.id,
              runId,
              memberId,
              kind: ev.request.kind,
              action: ev.request.action,
              summary: ev.request.summary,
              detail: ev.request.detail,
              expiresAt,
            },
          })
        })
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'permission',
          payload: { approvalId: ev.request.id, action: ev.request.action, summary: ev.request.summary },
        })
        this.emitChange(teamId, ['approvals', 'members'])
      } else if (ev.type === 'permission.resolved') {
        const current = this.store.listApprovals(teamId).find(a => a.id === ev.approvalId)
        if (current && current.state === 'pending') {
          await this.enqueueWrite(() => {
            this.store.commitOp({
              teamId,
              actor: 'system',
              idempotencyKey: `approval-resolved:${ev.approvalId}:${ev.state}`,
              opType: 'approval/decided',
              payload: {
                approvalId: ev.approvalId,
                state: ev.state,
                decidedBy: 'system',
              },
            })
          })
          this.store.appendRunEvent({
            runId,
            teamId,
            memberId,
            kind: 'permission',
            payload: { approvalId: ev.approvalId, state: ev.state, ...(ev.reason ? { reason: ev.reason } : {}) },
          })
          this.emitChange(teamId, ['approvals', 'members'])
        }
      } else if (ev.type === 'message.final') {
        finalOutput = ev.text
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'message.final',
          payload: { length: ev.text.length },
        })
        return { status: 'completed', finalOutput, usage: { inputTokens, outputTokens } }
      } else if (ev.type === 'error') {
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'error',
          payload: { code: ev.error.code, category: ev.error.category, message: ev.error.message },
        })
        return {
          status: ev.error.category === 'cancelled' ? 'cancelled' : 'failed',
          finalOutput,
          usage: { inputTokens, outputTokens },
          error: ev.error,
        }
      }
    }

    return { status: 'completed', finalOutput, usage: { inputTokens, outputTokens } }
  }

  async disposeMemberSession(memberId: string): Promise<void> {
    const active = this.activeSessions.get(memberId)
    if (!active) return
    this.activeSessions.delete(memberId)
    this.clearIdleTimer(active)
    if (active.token) {
      this.bridgeServer.revokeSessionToken(active.token)
    }
    try {
      await active.adapter.dispose(active.session)
    } catch {
      // ignore teardown errors
    }
  }

  private clearIdleTimer(active: ActiveSessionState): void {
    if (active.idleTimer) {
      clearTimeout(active.idleTimer)
      active.idleTimer = undefined
    }
  }

  private async buildTeammateRoster(
    team: Team,
    options: { excludeMemberId?: string } = {},
  ): Promise<TeammateRosterEntry[]> {
    const members = this.store.listMembers(team.id).filter(m => m.state !== 'archived')
    const byScopeAndId = new Map<string, LoadedRolePack>()
    const byId = new Map<string, LoadedRolePack>()
    try {
      const roles = await this.rolePacks.listAllScopedRoles(team.workspacePath, team.id)
      for (const r of roles) {
        byScopeAndId.set(`${r.scope}:${r.id}`, r)
        if (!byId.has(r.id) || r.scope === 'project') {
          byId.set(r.id, r)
        }
      }
    } catch {
      // Fall back to member metadata if role directory cannot be enumerated
    }

    const humanEntry: TeammateRosterEntry = {
      id: HUMAN_ACTOR_ID,
      handle: HUMAN_ACTOR_ID,
      aliases: ['user', '用户'],
      displayName: 'Human User',
      roleId: 'human',
      roleName: 'Human Collaborator',
      roleDescription: 'Project owner for final decisions, confirmations, and review approvals.',
      runtime: 'human',
      state: 'idle',
      wakeable: true,
      skills: [],
    }

    const roster: TeammateRosterEntry[] = [humanEntry]
    for (const m of members) {
      if (options.excludeMemberId && m.id === options.excludeMemberId) continue
      const role = byScopeAndId.get(`${m.roleScope}:${m.roleId}`) ?? byId.get(m.roleId)
      const externalMcps = role
        ? role.config.capabilities.mcp.filter(name => name !== RESERVED_MCP_TEAM_NAME)
        : []
      const roleSkillNames = role
        ? [...new Set(role.skills.filter(s => s.source !== 'workspace').map(s => s.name))]
        : []
      const wakeable = m.state !== 'paused' && m.state !== 'error' && m.state !== 'archived'
      const stateNote =
        m.state === 'paused'
          ? 'paused - cannot be woken'
          : m.state === 'error'
            ? 'error - cannot be woken'
            : undefined

      roster.push({
        id: m.id,
        handle: m.handle,
        ...(m.displayName ? { displayName: m.displayName } : {}),
        roleId: m.roleId,
        roleName: role?.config.name ?? m.roleId,
        roleDescription: summarizeConciseText(role?.config.description, 160),
        roleScope: m.roleScope,
        runtime: m.runtime,
        memberScope: m.memberScope,
        state: m.state,
        wakeable,
        ...(stateNote ? { stateNote } : {}),
        ...(role
          ? {
              capabilities: {
                fs: role.config.capabilities.fs,
                shell: role.config.capabilities.shell,
                network: role.config.capabilities.network,
                mcp: externalMcps,
                workspaceMode: role.config.workspace.mode,
              },
            }
          : {}),
        skills: roleSkillNames,
      })
    }

    return roster
  }

  private resolveMemberMemoryTarget(
    teamId: string,
    memberId: string,
    noteRaw?: string,
  ): {
    readonly isIndex: boolean
    readonly noteSlug?: string
    readonly filePath: string
    readonly relPath: string
    readonly maxBytes: number
  } {
    const dir = this.memberPrivateDir(teamId, memberId)
    if (!noteRaw) {
      return {
        isIndex: true,
        filePath: join(dir, 'memory.md'),
        relPath: 'memory.md',
        maxBytes: MEMBER_MEMORY_INDEX_MAX_BYTES,
      }
    }
    const stripped = noteRaw.replace(/\.md$/i, '').trim()
    const slug = sanitizePathSegment(stripped)
    return {
      isIndex: false,
      noteSlug: slug,
      filePath: join(dir, 'notes', `${slug}.md`),
      relPath: `notes/${slug}.md`,
      maxBytes: MEMBER_MEMORY_NOTE_MAX_BYTES,
    }
  }

  private async listMemberNoteSlugs(teamId: string, memberId: string): Promise<string[]> {
    const notesDir = join(this.memberPrivateDir(teamId, memberId), 'notes')
    try {
      const entries = await readdir(notesDir, { withFileTypes: true })
      return entries
        .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.md'))
        .map(e => e.name.slice(0, -3))
        .sort()
    } catch {
      return []
    }
  }

  private async buildMemberHandoverSection(
    team: Team,
    member: Member,
    batch: readonly Delivery[],
  ): Promise<string | undefined> {
    const sections: string[] = []
    const dir = this.memberPrivateDir(team.id, member.id)

    // 1. Member's own private memory index (`memory.md`) + available note slugs.
    try {
      const rawMemory = await readFile(join(dir, 'memory.md'), 'utf8')
      const trimmed = rawMemory.trim()
      if (trimmed && trimmed !== DEFAULT_MEMBER_MEMORY_TEMPLATE.trim()) {
        const buf = Buffer.from(trimmed, 'utf8')
        const bounded =
          buf.byteLength <= MEMBER_MEMORY_INDEX_MAX_BYTES
            ? trimmed
            : `${buf.subarray(0, MEMBER_MEMORY_INDEX_MAX_BYTES).toString('utf8').trimEnd()}\n...(truncated at 8 KiB)`
        sections.push(`Personal Memory (memory.md):\n${bounded}`)
      }
    } catch {
      // ignore missing memory.md
    }

    const noteSlugs = await this.listMemberNoteSlugs(team.id, member.id)
    if (noteSlugs.length > 0) {
      sections.push(`Personal Notes (read via tb_memory_read): ${noteSlugs.slice(0, 20).join(', ')}`)
    }

    // 2. Member's own tasks (in-progress/review/blocked/open first + up to 5 recent done tasks).
    const allTasks = this.store.listTasks(team.id)
    const ownTasks = allTasks.filter(t => t.ownerMemberId === member.id || t.reviewerMemberId === member.id)
    const ownActive = ownTasks.filter(t => t.status !== 'done').slice(0, 8)
    const ownDone = ownTasks
      .filter(t => t.status === 'done')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5)
    const handoverTasks = [...ownActive, ...ownDone]
    if (handoverTasks.length > 0) {
      const taskLines = handoverTasks.map(t => {
        const roleTag = t.ownerMemberId === member.id ? 'owner' : 'reviewer'
        const stageTag = t.stage ? ` stage:${t.stage}` : ''
        const gitRef = t.sourceCommitSha ?? t.commitSha
        const gitTag = t.sourceBranch || t.branch ? ` git:${t.sourceBranch ?? t.branch}${gitRef ? `@${gitRef.slice(0, 8)}` : ''}` : ''
        const noteTag = t.reviewNote ? ` reviewNote:${summarizeConciseText(t.reviewNote, 120)}` : ''
        return `- [${t.id}] (${roleTag}, ${t.status}${stageTag}) ${t.title}${gitTag}${noteTag}`
      })
      sections.push(`Your Own Tasks:\n${taskLines.join('\n')}`)
    }

    // 3. Recent direct exchanges involving THIS member only (excluding messages already in current batch).
    const currentBatchIds = new Set(batch.flatMap(b => b.messageIds))
    const handleLower = member.handle.toLowerCase()
    const authorNames = new Map<string, string>([['human', 'human']])
    for (const m of this.store.listMembers(team.id)) {
      authorNames.set(m.id, m.handle)
    }
    const allMessages = this.store.listMessages(team.id, undefined, 200)
    const directMessages = allMessages
      .filter(
        m =>
          !currentBatchIds.has(m.id) &&
          (m.author === member.id ||
            m.mentions.some(mention => mention.toLowerCase() === handleLower) ||
            (member.dmThreadId !== undefined && m.threadId === member.dmThreadId)),
      )
      .slice(-8)
    if (directMessages.length > 0) {
      const msgLines = directMessages.map(m => {
        const author = authorNames.get(m.author) ?? m.author
        return `- [${m.threadId}] @${author}: ${summarizeConciseText(m.body, 220)}`
      })
      sections.push(`Your Recent Direct Exchanges:\n${msgLines.join('\n')}`)
    }

    if (sections.length === 0) return undefined
    return sections.join('\n\n')
  }

  private pullBlackboardUpdatesForMember(
    teamId: string,
    memberId: string,
  ): { readonly prevCursor: number; readonly maxSeq: number; readonly section?: string } {
    const prevCursor = this.store.getMemberBlackboardCursor(memberId)
    const updates = this.store.listTeamSummariesAfterSeq(teamId, prevCursor, memberId, ACTIVE_BLACKBOARD_KINDS, 8)
    if (updates.length === 0) {
      return { prevCursor, maxSeq: prevCursor }
    }
    const maxSeq = updates.reduce((acc, item) => Math.max(acc, item.seq ?? 0), prevCursor)
    const lines = updates.map(u => {
      const breakingTag = u.breaking ? ' [BREAKING]' : ''
      const stageTag = u.stage ? ` stage:${u.stage}` : ''
      const taskTag = u.taskId ? ` task:${u.taskId}` : ''
      const artTag = u.artifacts && u.artifacts.length > 0 ? ` (${u.artifacts.slice(0, 3).join(', ')})` : ''
      return `- [#${u.seq ?? 0} | ${u.kind}${breakingTag} | @${u.actorHandle}${stageTag}${taskTag}] ${u.title}: ${summarizeConciseText(u.summary, 240)}${artTag}`
    })
    return {
      prevCursor,
      maxSeq,
      section: lines.join('\n'),
    }
  }

  private async steerActiveBlackboardAlert(
    team: Team,
    sender: Member,
    topic: string,
    summary: string,
    seq: number,
  ): Promise<string[]> {
    const steered: string[] = []
    const members = this.store.listMembers(team.id)
    const alertPrompt = [
      '<team-buddy-blackboard-alert>',
      `[BREAKING Shared Blackboard Update #${seq}] from @${sender.handle}`,
      `Topic: ${topic}`,
      `Summary: ${summarizeConciseText(summary, 400)}`,
      'Take this update into account immediately if it affects your in-progress work.',
      '</team-buddy-blackboard-alert>',
    ].join('\n')

    for (const other of members) {
      if (other.id === sender.id) continue
      if (other.state === 'archived' || other.state === 'paused' || other.state === 'error') continue
      if (!this.memberRunLocks.has(other.id) || !other.activeRunId) continue
      const active = this.activeSessions.get(other.id)
      if (!active) continue
      try {
        const receipt = await active.adapter.deliver(
          active.session,
          {
            deliveryId: `bb-alert-${seq}-${other.id}`,
            runId: other.activeRunId,
            prompt: alertPrompt,
            messageIds: [],
            threadIds: [],
          },
          'steer',
        )
        if (receipt.accepted) {
          steered.push(other.handle)
          if (seq > 0) {
            this.store.setMemberBlackboardCursor(team.id, other.id, seq)
          }
        }
      } catch {
        // Best-effort steer; un-steered members receive the update via cursor on next turn.
      }
    }
    return steered
  }

  private async recordTeamSummary(
    team: Team,
    input: {
      readonly kind: TeamSummaryKind
      readonly actor: string
      readonly actorHandle: string
      readonly stage?: string
      readonly taskId?: string
      readonly title: string
      readonly summary: string
      readonly artifacts?: readonly string[]
      readonly branch?: string
      readonly commitSha?: string
      readonly breaking?: boolean
    },
  ): Promise<number> {
    if (this.disposed) return 0
    const entry: TeamSummaryEntry = {
      id: `sum-${randomUUID()}`,
      teamId: team.id,
      kind: input.kind,
      actor: input.actor,
      actorHandle: input.actorHandle,
      ...(input.stage ? { stage: input.stage } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      title: input.title,
      summary: summarizeConciseText(input.summary, 400),
      ...(input.artifacts && input.artifacts.length > 0 ? { artifacts: [...input.artifacts] } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.commitSha ? { commitSha: input.commitSha } : {}),
      ...(input.breaking ? { breaking: true } : {}),
      createdAt: new Date().toISOString(),
    }
    let seq = 0
    try {
      seq = this.store.appendTeamSummary(entry)
    } catch {
      return 0
    }
    await this.syncTeamSummaryMarkdown(team)
    return seq
  }

  private async syncTeamSummaryMarkdown(team: Team): Promise<void> {
    try {
      const wsStat = await stat(team.workspacePath)
      if (!wsStat.isDirectory()) return
      const entries = this.store.listTeamSummaries(team.id, { limit: 50 })
      const lines = [
        `# Team Rolling Summary: ${team.name}`,
        '',
        '> Auto-generated from team milestone events (task submissions, reviews, merges, handoffs, completions, approvals). Query via `tb_team_summary`.',
        '',
        ...entries.map(e => {
          const meta: string[] = [e.createdAt.slice(0, 19).replace('T', ' '), e.kind, `@${e.actorHandle}`]
          if (e.stage) meta.push(`stage:${e.stage}`)
          if (e.taskId) meta.push(`task:${e.taskId}`)
          if (e.branch || e.commitSha) {
            meta.push(`git:${e.branch ?? 'HEAD'}${e.commitSha ? `@${e.commitSha.slice(0, 10)}` : ''}`)
          }
          const artPart = e.artifacts && e.artifacts.length > 0 ? ` | artifacts: ${e.artifacts.join(', ')}` : ''
          return `- **[${meta.join(' | ')}]** ${e.summary}${artPart}`
        }),
        '',
      ]
      const targetDir = join(team.workspacePath, '.team-buddy')
      await mkdir(targetDir, { recursive: true })
      await writeFile(join(targetDir, 'SUMMARY.md'), lines.join('\n'), 'utf8')
    } catch {
      // best-effort disk mirror; SQLite remains authoritative
    }
  }

  private buildAuthorNameMap(teamId: string): Map<string, string> {
    const authorNames = new Map<string, string>([['human', 'human'], ['system', 'system']])
    for (const m of this.store.listMembers(teamId)) {
      authorNames.set(m.id, m.handle)
    }
    return authorNames
  }

  private planPendingBucketsForMember(
    teamId: string,
    memberId: string,
    pendingOverride?: readonly Delivery[],
  ): MemberQueuePlan {
    const memberPending =
      pendingOverride ??
      this.store
        .listPendingDeliveries(teamId)
        .filter(d => d.memberId === memberId && !this.deferredDeliveries.has(d.id))
    if (memberPending.length === 0) {
      return { queuedBuckets: [], allBuckets: [] }
    }
    const messagesById = new Map(this.store.listMessages(teamId, undefined, 500).map(m => [m.id, m]))
    const threadsById = new Map(this.store.listThreads(teamId).map(t => [t.id, t]))
    const tasksById = new Map(this.store.listTasks(teamId).map(t => [t.id, t]))
    const authorNames = this.buildAuthorNameMap(teamId)
    const mainThreadId = this.store.getMainThread(teamId)?.id
    return planMemberDeliveryBuckets({
      pendingDeliveries: memberPending,
      messagesById,
      threadsById,
      tasksById,
      authorNames,
      ...(mainThreadId ? { mainThreadId } : {}),
    })
  }

  private async buildPromptForBatch(
    team: Team,
    member: Member,
    role: LoadedRolePack,
    batch: readonly Delivery[],
    handoverSection?: string,
    queuedNextSection?: string,
    blackboardSection?: string,
  ): Promise<string> {
    const wantedIds = new Set(batch.flatMap(b => b.messageIds))
    const allMsgs = this.store.listMessages(team.id, undefined, 500)
    const unreadMessages = allMsgs.filter(m => wantedIds.has(m.id))
    const activeTasks = this.store.listTasks(team.id).filter(t => t.status !== 'done')
    const settings = this.store.getSettings(team.id)
    const projectSpecContent = await readProjectSpecContent(team.workspacePath)
    const projectSpecSection = formatProjectSpecPromptSection(projectSpecContent)
    const workflowContent = await readTeamWorkflowContent(team.workspacePath, settings, this.workflowTemplatesDir)
    const workflowSection = formatWorkflowPromptSection(settings, workflowContent)
    const teammates = await this.buildTeammateRoster(team, { excludeMemberId: member.id })
    const authorNames = this.buildAuthorNameMap(team.id)
    let sharedFileLockHint: string | undefined
    if (!this.isMemberInIsolatedWorktree(team, member) && (settings.sharedDirLockMode ?? 'parallel') === 'parallel') {
      const activeLeases = this.fileLeases.listActiveLeases(member.worktree?.path ?? team.workspacePath)
      const leaseLines = activeLeases.map(
        l => `- \`${l.relPath}\` held by @${l.handle}${l.reason ? ` (${l.reason})` : ''} until ${l.expiresAt}`,
      )
      sharedFileLockHint = [
        'You share this physical directory with teammates running in parallel. Write member-specific review/research notes to distinct files freely; before modifying any shared master file (e.g. a shared Excel workbook or master spec), acquire a short lease via `tb_file_lock({ path, waitMs })` and release it via `tb_file_unlock({ path })` when done (also auto-released when your run ends).',
        ...(leaseLines.length > 0 ? ['Currently locked files:', ...leaseLines] : []),
      ].join('\n')
    }
    return buildDynamicDeliveryPrompt({
      team,
      member,
      role,
      privateSpacePath: this.memberPrivateDir(team.id, member.id),
      ...(projectSpecSection ? { projectSpecSection } : {}),
      workflowSection,
      ...(handoverSection ? { handoverSection } : {}),
      ...(blackboardSection ? { blackboardSection } : {}),
      ...(queuedNextSection ? { queuedNextSection } : {}),
      ...(sharedFileLockHint ? { sharedFileLockHint } : {}),
      teammates,
      unreadMessages,
      activeTasks,
      authorNames,
    })
  }

  private async markDeliveriesState(
    teamId: string,
    batch: readonly Delivery[],
    state: 'pending' | 'delivering' | 'delivered' | 'failed',
    lastError?: string,
  ): Promise<void> {
    await this.enqueueWrite(() => {
      for (const del of batch) {
        const nextAttempts = state === 'delivering' ? del.attempts + 1 : del.attempts
        const key =
          state === 'pending'
            ? `del-state:${del.id}:rollback-pending:${nextAttempts}:${randomUUID().slice(0, 8)}`
            : `del-state:${del.id}:${state}:${nextAttempts}`
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: key,
          opType: 'delivery/updated',
          payload: {
            deliveryId: del.id,
            state,
            attempts: nextAttempts,
            ...(lastError ? { lastError } : {}),
          },
        })
      }
    })
  }

  private async resolveRoleForMember(team: Team, member: Member): Promise<LoadedRolePack> {
    try {
      return await this.rolePacks.loadRolePack(member.roleId, member.roleScope, team.workspacePath, team.id)
    } catch {
      const effective = await this.rolePacks.listEffectiveRoles(team.workspacePath, team.id)
      const fallback = effective.find(r => r.id === member.roleId)
      if (!fallback) throw new TeamBuddyError('role/not-found', `RolePack "${member.roleId}" not found`)
      return fallback
    }
  }

  private requireTeam(teamId: string): Team {
    const team = this.store.getTeam(teamId)
    if (!team) throw new TeamBuddyError('team/not-found', `Team "${teamId}" not found`)
    return team
  }

  private requireMember(memberId: string): Member {
    const member = this.store.getMember(memberId)
    if (!member) throw new TeamBuddyError('member/not-found', `Member "${memberId}" not found`)
    return member
  }

  listRunEvents(runId: string, afterSeq = 0): RunEvent[] {
    return this.store.listRunEvents(runId, afterSeq)
  }

  static get defaultSettings(): TeamSettings {
    return { ...DEFAULT_TEAM_SETTINGS }
  }

  static get compatRange(): string {
    return DSH_COMPAT_RANGE
  }
}
