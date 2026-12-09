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

import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  DEFAULT_TEAM_SETTINGS,
  DSH_COMPAT_RANGE,
  errResult,
  HUMAN_ACTOR_ID,
  HUMAN_MENTION_ALIASES,
  memberDirName,
  okResult,
  TB_TOOL_NAMES,
  TeamBuddyError,
  teamDirName,
  type Approval,
  type ChangeNotification,
  type ChangeScope,
  type HealthSnapshot,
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
  type RuntimeProbeResult,
  type Task,
  type TaskStatus,
  type Team,
  type TeamSettings,
  type TeamSnapshot,
  type Thread,
  type ThreadKind,
  type ToolResult,
  type WorkspaceMode,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import type {
  BridgeConnectionSpec,
  RuntimeAdapter,
  RuntimeSession,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'
import { TeamBridgeServer } from './bridge-server.js'
import { buildDynamicDeliveryPrompt, buildStableInstructions } from './prompt-assembler.js'
import { resolveMcpSecrets, RolePackStore, type RolePackSaveInput } from './rolepack-store.js'
import { TeamBuddyStore } from './storage.js'
import { WorktreeManager } from './worktree-manager.js'

export interface TeamBuddyEngineOptions {
  readonly dataDir: string
  readonly bundledRolesDir?: string
  readonly bridgeScriptPath: string
  readonly dshVersion?: string
  readonly adapters: Readonly<Partial<Record<RuntimeKind, RuntimeAdapter>>>
  readonly resolveSecret?: (key: string) => string | undefined
  readonly autoStartBridge?: boolean
}

interface ActiveSessionState {
  readonly adapter: RuntimeAdapter
  readonly session: RuntimeSession
  readonly token?: string
  idleTimer?: ReturnType<typeof setTimeout>
}

const MENTION_REGEX = /(?:^|[\s(（【\[])@([\p{L}\p{N}._-]{1,48})/gu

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
  readonly store: TeamBuddyStore
  readonly rolePacks: RolePackStore
  readonly worktrees: WorktreeManager
  readonly bridgeServer: TeamBridgeServer

  private readonly dataDir: string
  private readonly bridgeScriptPath: string
  private readonly dshVersion: string
  private readonly adapters: Map<RuntimeKind, RuntimeAdapter>
  private readonly resolveSecret: (key: string) => string | undefined
  private readonly activeSessions = new Map<string, ActiveSessionState>()
  private readonly dshSessionToMember = new Map<string, string>()
  private readonly changeListeners = new Set<(event: ChangeNotification) => void>()
  private readonly memberRunLocks = new Set<string>()
  private readonly healthCache = new Map<RuntimeKind, RuntimeProbeResult>()
  private writeQueueTail: Promise<unknown> = Promise.resolve()
  private disposed = false

  constructor(options: TeamBuddyEngineOptions) {
    this.dataDir = resolve(options.dataDir)
    this.bridgeScriptPath = resolve(options.bridgeScriptPath)
    this.dshVersion = options.dshVersion ?? '0.2.2-rc.5'
    this.resolveSecret = options.resolveSecret ?? (key => process.env[key.toUpperCase().replaceAll('.', '_')])
    this.adapters = new Map(
      Object.entries(options.adapters).filter(([, v]) => v !== undefined) as Array<[RuntimeKind, RuntimeAdapter]>,
    )

    this.store = new TeamBuddyStore(join(this.dataDir, 'team-buddy.sqlite'))
    this.rolePacks = new RolePackStore(join(this.dataDir, 'roles'), options.bundledRolesDir)
    this.worktrees = new WorktreeManager(join(this.dataDir, 'worktrees'))
    this.bridgeServer = new TeamBridgeServer({
      dispatch: async ({ memberId, toolName, args }) => this.executeToolCall(memberId, toolName, args),
      canMemberExecute: (memberId, toolName) => this.checkMemberBridgeAccess(memberId, toolName),
    })
  }

  async start(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true })
    await this.rolePacks.ensureSeeded()
    this.store.recoverInterruptedRuns()
    for (const team of this.store.listTeams()) {
      await this.ensureMemberDmThreads(team.id)
    }
    await this.bridgeServer.start()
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
            th.participants.includes(m.id) ||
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
    for (const [memberId] of [...this.activeSessions.entries()]) {
      await this.disposeMemberSession(memberId)
    }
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
    return join(this.dataDir, 'teams', teamDirName(teamId), 'members', memberDirName(memberId))
  }

  private async ensureMemberPrivateSpace(teamId: string, memberId: string): Promise<string> {
    const dir = this.memberPrivateDir(teamId, memberId)
    await mkdir(join(dir, 'notes'), { recursive: true })
    await mkdir(join(dir, '.agents', 'skills'), { recursive: true })
    await mkdir(join(dir, 'runtime'), { recursive: true })
    try {
      await writeFile(
        join(dir, 'memory.md'),
        '# Member Memory\n\nKeep this index concise (<= 8 KiB). Put detailed notes in `notes/`.\n',
        { flag: 'wx' },
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    return dir
  }

  // ---- Team & Role APIs ----

  async initTeam(params: {
    workspaceId: string
    name: string
    workspacePath: string
    requestId?: string
  }): Promise<Team> {
    const initResult = await this.enqueueWrite(async () => {
      const existing = this.store.getTeamByWorkspaceId(params.workspaceId)
      if (existing) return { team: existing, created: false }
      const teamId = `team-${randomUUID()}`
      const mainThreadId = `thread-main-${teamId}`
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: params.requestId ?? `init-team:${params.workspaceId}`,
        opType: 'team/initialized',
        payload: {
          workspaceId: params.workspaceId,
          name: params.name,
          workspacePath: resolve(params.workspacePath),
          mainThreadId,
        },
      })
      const team = this.store.getTeam(teamId)!
      const roles = await this.rolePacks.listEffectiveRoles(team.workspacePath, team.id)
      for (const role of roles) {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `seed-role:${teamId}:${role.scope}:${role.id}:${role.packHash}`,
          opType: 'role/registered',
          payload: { roleId: role.id, scope: role.scope, packPath: role.packPath, packHash: role.packHash },
        })
      }
      this.emitChange(teamId, ['teams', 'roles', 'threads', 'settings'])
      return { team, created: true }
    })
    if (initResult.created) {
      await this.seedGlobalMembersIntoTeam(initResult.team.id)
    }
    return initResult.team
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
    return this.store.getMember(member.id)!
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
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `unbind-on-rebuild:${memberId}:${stamp}`,
        opType: 'member/bound',
        payload: { memberId, binding: null },
      })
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
    requestId?: string
  }): Promise<Task> {
    this.requireTeam(params.teamId)
    const existing = this.store.getTask(params.taskId)
    if (!existing) throw new TeamBuddyError('task/not-found', `Task "${params.taskId}" not found`)
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: HUMAN_ACTOR_ID,
        idempotencyKey: params.requestId ?? `task-update:${params.taskId}:${Date.now()}:${randomUUID().slice(0, 6)}`,
        opType: 'task/updated',
        payload: {
          taskId: params.taskId,
          ...(params.status !== undefined ? { status: params.status } : {}),
          ...(params.ownerMemberId !== undefined ? { ownerMemberId: params.ownerMemberId } : {}),
          ...(params.reviewerMemberId !== undefined ? { reviewerMemberId: params.reviewerMemberId } : {}),
        },
      })
    })
    this.emitChange(params.teamId, ['tasks'])
    return this.store.getTask(params.taskId)!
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
    ownerMemberId?: string
    reviewerMemberId?: string
    workspaceMode?: WorkspaceMode
    requestId?: string
  }): Promise<Task> {
    const team = this.requireTeam(params.teamId)
    const taskId = `task-${randomUUID()}`
    const threadId = `thread-${taskId}`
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
    requestId?: string
  }): Promise<Task> {
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId: params.teamId,
        actor: params.reviewerActor,
        idempotencyKey: params.requestId ?? `task-review:${params.taskId}:${Date.now()}`,
        opType: 'task/reviewed',
        payload: {
          taskId: params.taskId,
          approved: params.approved,
          reviewerMemberId: params.reviewerActor,
          note: params.note,
        },
      })
    })
    this.emitChange(params.teamId, ['tasks'])
    return this.store.getTask(params.taskId)!
  }

  async decideApproval(params: {
    teamId: string
    approvalId: string
    decision: PermissionDecision
    decidedBy?: string
    requestId?: string
  }): Promise<Approval> {
    const approvals = this.store.listApprovals(params.teamId)
    const target = approvals.find(a => a.id === params.approvalId)
    if (!target) throw new TeamBuddyError('approval/not-found', `Approval "${params.approvalId}" not found`)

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
    await this.updateSettings(teamId, { emergencyStopped: false })
    void this.schedulePendingDeliveries(teamId)
  }

  async updateSettings(teamId: string, patch: Partial<TeamSettings>): Promise<TeamSettings> {
    await this.enqueueWrite(() => {
      this.store.commitOp({
        teamId,
        actor: 'human',
        idempotencyKey: `settings:${teamId}:${Date.now()}:${randomUUID().slice(0, 8)}`,
        opType: 'settings/updated',
        payload: { settings: patch },
      })
    })
    this.emitChange(teamId, ['settings'])
    return this.store.getSettings(teamId)
  }

  async probeHealth(): Promise<HealthSnapshot> {
    const runtimes: Record<RuntimeKind, RuntimeProbeResult> = {
      dsh: await this.probeSingleRuntime('dsh'),
      codex: await this.probeSingleRuntime('codex'),
      antigravity: await this.probeSingleRuntime('antigravity'),
    }
    for (const [k, v] of Object.entries(runtimes) as Array<[RuntimeKind, RuntimeProbeResult]>) {
      this.healthCache.set(k, v)
    }
    return {
      dshVersion: this.dshVersion,
      dshCompatible: this.dshVersion.startsWith('0.2.2'),
      ...(this.bridgeServer.endpoint ? { bridgeEndpoint: this.bridgeServer.endpoint } : {}),
      sqlitePath: this.store.dbPath,
      sqliteOk: this.store.checkIntegrity(),
      runtimes,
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

  async getSnapshot(teamId: string): Promise<TeamSnapshot> {
    const team = this.requireTeam(teamId)
    await this.ensureMemberDmThreads(teamId)
    const archivedKeys = this.store.getArchivedRoleKeys(teamId)
    const roles = (await this.rolePacks.listAllScopedRoles(team.workspacePath, team.id)).map(r => ({
      ...r,
      archived: archivedKeys.has(`${r.scope}:${r.id}`),
    }))
    const health = this.healthCache.size === 3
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
          },
        }
      : await this.probeHealth()

    return {
      version: this.store.getChangeVersion(),
      team,
      teams: this.store.listTeams(),
      members: this.store.listMembers(teamId),
      threads: this.store.listThreads(teamId),
      messages: this.store.listMessages(teamId),
      tasks: this.store.listTasks(teamId),
      roles,
      runs: this.store.listRuns(teamId),
      approvals: this.store.listApprovals(teamId),
      settings: this.store.getSettings(teamId),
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
    const isWrite = ['tb_post', 'tb_reply', 'tb_dm', 'tb_task_claim', 'tb_task_update', 'tb_handoff'].includes(toolName)
    if (isWrite && !member.activeRunId) {
      return { allowed: false, reason: 'Mutating tb_* tool calls require an active run' }
    }
    return { allowed: true }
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
          return okResult({
            team,
            self: { id: member.id, handle: member.handle, roleId: member.roleId, runtime: member.runtime, worktree: member.worktree },
            teammates: [
              { id: HUMAN_ACTOR_ID, handle: 'user', roleId: 'human', runtime: 'human', state: 'idle' },
              ...this.store.listMembers(team.id).map(m => ({ id: m.id, handle: m.handle, roleId: m.roleId, runtime: m.runtime, state: m.state })),
            ],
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
            if (r.committed) {
              for (const targetId of recipients) {
                this.store.commitOp({
                  teamId: team.id,
                  actor: 'system',
                  idempotencyKey: `del-create:${messageId}:${targetId}`,
                  opType: 'delivery/created',
                  payload: {
                    deliveryId: `del-${randomUUID()}`,
                    memberId: targetId,
                    messageIds: [messageId],
                    threadIds: [threadId],
                  },
                })
              }
            }
            return r
          })

          this.emitChange(team.id, ['messages', 'threads', 'runs'])
          if (receipt.committed && recipients.length > 0) {
            void this.schedulePendingDeliveries(team.id)
          }
          return okResult({ messageId, threadId, mentions, committed: receipt.committed, seq: receipt.seq })
        }
        case 'tb_dm': {
          const requestId = String(args.requestId ?? '').trim()
          const recipientRaw = String(args.recipient ?? '').trim().replace(/^@/, '')
          const body = String(args.body ?? '').trim()
          if (!requestId || !recipientRaw || !body) {
            return errResult('tool/invalid-args', 'requestId, recipient, and body are required')
          }
          const isHuman = recipientRaw.toLowerCase() === 'human'
          const targetMember = isHuman
            ? undefined
            : this.store.getMember(recipientRaw) ?? this.store.getMemberByHandle(team.id, recipientRaw)
          if (!isHuman && !targetMember) {
            return errResult('member/not-found', `DM recipient "${recipientRaw}" not found`)
          }
          const targetId = isHuman ? 'human' : targetMember!.id
          const pair = [member.id, targetId].sort()
          const threadId = `thread-dm-${pair[0]}-${pair[1]}`
          const messageId = `msg-${randomUUID()}`

          const receipt = await this.enqueueWrite(() => {
            if (!this.store.getThread(threadId)) {
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `dm-thread:${threadId}`,
                opType: 'thread/started',
                payload: {
                  threadId,
                  kind: 'dm',
                  title: `DM: @${member.handle} <-> ${isHuman ? '@human' : `@${targetMember!.handle}`}`,
                  participants: pair,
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
                body,
                mentions: isHuman ? ['human'] : [targetMember!.handle],
                ...(member.activeRunId ? { runId: member.activeRunId } : {}),
              },
            })
            if (r.committed && !isHuman) {
              this.store.commitOp({
                teamId: team.id,
                actor: 'system',
                idempotencyKey: `del-create:${messageId}:${targetId}`,
                opType: 'delivery/created',
                payload: {
                  deliveryId: `del-${randomUUID()}`,
                  memberId: targetId,
                  messageIds: [messageId],
                  threadIds: [threadId],
                },
              })
            }
            return r
          })

          this.emitChange(team.id, ['messages', 'threads', 'runs'])
          if (receipt.committed && !isHuman) {
            void this.schedulePendingDeliveries(team.id)
          }
          return okResult({ messageId, threadId, recipient: targetId, committed: receipt.committed })
        }
        case 'tb_task_list': {
          const statusFilter = args.status ? String(args.status) : undefined
          const tasks = this.store.listTasks(team.id).filter(t => !statusFilter || t.status === statusFilter)
          return okResult({ tasks })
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

          if (action === 'submit') {
            if (member.worktree && member.worktree.managedExcludeEntries.length > 0) {
              await this.worktrees.assertNoManagedPollutionInGit(member.worktree.path, member.worktree.managedExcludeEntries)
            }
            const beforeTask = this.store.getTask(taskId)
            const receipt = await this.enqueueWrite(() => {
              const r = this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}`,
                opType: 'task/submitted',
                payload: {
                  taskId,
                  branch: args.branch ? String(args.branch) : member.worktree?.branch,
                  commitSha: args.commitSha ? String(args.commitSha) : undefined,
                },
              })
              if (r.committed && beforeTask && (!beforeTask.reviewerMemberId || beforeTask.reviewerMemberId === HUMAN_ACTOR_ID)) {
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
                      body: `@${HUMAN_ACTOR_ID} Task "${beforeTask.title}" (\`${beforeTask.id}\`) has been submitted for your confirmation.${args.note ? `\n\n${String(args.note)}` : ''}`,
                      mentions: [HUMAN_ACTOR_ID],
                      ...(member.activeRunId ? { runId: member.activeRunId } : {}),
                    },
                  })
                }
              }
              return r
            })
            this.emitChange(team.id, ['tasks', 'messages', 'threads'])
            return okResult({ task: this.store.getTask(taskId), committed: receipt.committed })
          }

          if (action === 'approve' || action === 'request_changes') {
            const receipt = await this.enqueueWrite(() =>
              this.store.commitOp({
                teamId: team.id,
                actor: member.id,
                idempotencyKey: `tool:${member.id}:${requestId}`,
                opType: 'task/reviewed',
                payload: {
                  taskId,
                  approved: action === 'approve',
                  reviewerMemberId: member.id,
                  note: args.note ? String(args.note) : undefined,
                },
              }),
            )
            this.emitChange(team.id, ['tasks'])
            return okResult({ task: this.store.getTask(taskId), committed: receipt.committed })
          }

          const receipt = await this.enqueueWrite(() =>
            this.store.commitOp({
              teamId: team.id,
              actor: member.id,
              idempotencyKey: `tool:${member.id}:${requestId}`,
              opType: 'task/updated',
              payload: {
                taskId,
                ...(args.status ? { status: String(args.status) } : {}),
              },
            }),
          )
          this.emitChange(team.id, ['tasks'])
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
          if (member.worktree && member.worktree.managedExcludeEntries.length > 0) {
            await this.worktrees.assertNoManagedPollutionInGit(member.worktree.path, member.worktree.managedExcludeEntries)
          }

          let task = args.taskId ? this.store.getTask(String(args.taskId)) : undefined
          const threadId = task?.threadId ?? (args.threadId ? String(args.threadId) : this.store.getMainThread(team.id)?.id)
          if (!threadId) return errResult('thread/not-found', 'No target thread for handoff')

          const branch = args.branch ? String(args.branch) : member.worktree?.branch
          const commitSha = args.commitSha ? String(args.commitSha) : undefined
          const targetLabel = toHuman ? HUMAN_ACTOR_ID : target!.handle
          const messageId = `msg-${randomUUID()}`

          const receipt = await this.enqueueWrite(() => {
            let createdTaskId: string | undefined
            if (toHuman) {
              if (task) {
                if (task.reviewerMemberId !== HUMAN_ACTOR_ID) {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:set-human-reviewer`,
                    opType: 'task/updated',
                    payload: { taskId: task.id, reviewerMemberId: HUMAN_ACTOR_ID },
                  })
                }
                if (task.status !== 'review' && task.status !== 'done') {
                  this.store.commitOp({
                    teamId: team.id,
                    actor: member.id,
                    idempotencyKey: `tool:${member.id}:${requestId}:submit-for-human`,
                    opType: 'task/submitted',
                    payload: { taskId: task.id, branch, commitSha },
                  })
                }
              } else {
                createdTaskId = `task-${randomUUID()}`
                const titleLine = summary.split(/\r?\n/)[0]?.trim().slice(0, 80) || 'Confirmation requested'
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:create-human-task`,
                  opType: 'task/created',
                  payload: {
                    taskId: createdTaskId,
                    threadId,
                    title: titleLine,
                    description: summary,
                    acceptance: 'Human confirmation required',
                    ownerMemberId: member.id,
                    reviewerMemberId: HUMAN_ACTOR_ID,
                    workspaceMode: 'worktree',
                  },
                })
                this.store.commitOp({
                  teamId: team.id,
                  actor: member.id,
                  idempotencyKey: `tool:${member.id}:${requestId}:submit-human-task`,
                  opType: 'task/submitted',
                  payload: { taskId: createdTaskId, branch, commitSha },
                })
              }
            }

            const effectiveTaskId = task?.id ?? createdTaskId
            const body = `Handoff to @${targetLabel}${effectiveTaskId ? ` on task \`${effectiveTaskId}\`` : ''}${branch ? ` (branch \`${branch}\`${commitSha ? ` @ \`${commitSha}\`` : ''})` : ''}:\n\n${summary}`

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
                ...(member.activeRunId ? { runId: member.activeRunId } : {}),
              },
            })
            if (r.committed && target) {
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
                },
              })
            }
            return r
          })

          if (args.taskId) task = this.store.getTask(String(args.taskId))
          this.emitChange(team.id, ['messages', 'threads', 'tasks'])
          if (receipt.committed && target) void this.schedulePendingDeliveries(team.id)
          return okResult({
            messageId,
            threadId,
            handedOffTo: toHuman ? HUMAN_ACTOR_ID : target!.id,
            committed: receipt.committed,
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
            maxTokensPerDay: role.config.budget.maxTokensPerDay,
            maxTurnsPerRun: role.config.budget.maxTurnsPerRun,
          })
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

  async schedulePendingDeliveries(
    teamId: string,
    opts: { steer?: boolean; triggerByHuman?: boolean } = {},
  ): Promise<void> {
    if (this.disposed) return
    const settings = this.store.getSettings(teamId)
    if (settings.emergencyStopped) return

    const pending = this.store.listPendingDeliveries(teamId)
    if (pending.length === 0) return

    // Group pending deliveries by member (coalescing multiple unread messages into 1 turn).
    const byMember = new Map<string, typeof pending>()
    for (const del of pending) {
      const list = byMember.get(del.memberId) ?? []
      list.push(del)
      byMember.set(del.memberId, list)
    }

    const activeCount = this.store.listMembers(teamId).filter(m => m.state === 'running' || m.state === 'waiting_approval').length
    let availableSlots = Math.max(0, settings.maxConcurrentRuns - activeCount)

    for (const [memberId, batch] of byMember.entries()) {
      const member = this.store.getMember(memberId)
      if (!member || member.state === 'archived' || member.state === 'paused' || member.state === 'error') continue

      if (this.memberRunLocks.has(memberId)) {
        if (opts.steer) {
          void this.steerActiveMember(teamId, member, batch)
        }
        continue
      }

      if (availableSlots <= 0) break
      availableSlots--
      this.memberRunLocks.add(memberId)
      void this.executeMemberBatch(teamId, memberId, batch, opts.triggerByHuman === true).finally(() => {
        this.memberRunLocks.delete(memberId)
        if (!this.disposed && this.store.listPendingDeliveries(teamId).some(d => d.memberId === memberId)) {
          void this.schedulePendingDeliveries(teamId)
        }
      })
    }
  }

  private async steerActiveMember(teamId: string, member: Member, batch: readonly ReturnType<TeamBuddyStore['listPendingDeliveries']>[number][]): Promise<void> {
    const active = this.activeSessions.get(member.id)
    if (!active || !member.activeRunId) return
    const team = this.requireTeam(teamId)
    const role = await this.resolveRoleForMember(team, member)
    const prompt = this.buildPromptForBatch(team, member, role, batch)
    await active.adapter.deliver(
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
    await this.markDeliveriesState(teamId, batch, 'delivered')
  }

  private async executeMemberBatch(
    teamId: string,
    memberId: string,
    batch: readonly ReturnType<TeamBuddyStore['listPendingDeliveries']>[number][],
    triggerByHuman: boolean,
  ): Promise<void> {
    const team = this.requireTeam(teamId)
    const member = this.requireMember(memberId)
    const role = await this.resolveRoleForMember(team, member)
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
    const runId = `run-${randomUUID()}`
    const threadIds = [...new Set(batch.flatMap(b => b.threadIds))]
    const messageIds = [...new Set(batch.flatMap(b => b.messageIds))]

    try {
      const active = await this.ensureActiveSession(team, member, role, adapter)
      this.clearIdleTimer(active)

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

      const prompt = this.buildPromptForBatch(team, member, role, batch)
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

      await this.markDeliveriesState(teamId, batch, 'delivered')
      const outcome = await outcomePromise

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
      await this.markDeliveriesState(teamId, batch, 'failed', error instanceof Error ? error.message : String(error))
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
    }
  }

  private async ensureActiveSession(
    team: Team,
    member: Member,
    role: LoadedRolePack,
    adapter: RuntimeAdapter,
  ): Promise<ActiveSessionState> {
    const existing = this.activeSessions.get(member.id)
    if (existing) return existing

    const memberRootDir = await this.ensureMemberPrivateSpace(team.id, member.id)
    const worktreePath = member.worktree?.path ?? team.workspacePath
    const stableInstructions = buildStableInstructions(role, member, team)
    const resolvedMcp = resolveMcpSecrets(role.mcp, this.resolveSecret)
    const roleWithSecrets: LoadedRolePack = { ...role, mcp: resolvedMcp }

    // Issue a Session-scoped Bearer token ONLY for external runtimes (Codex / Antigravity).
    let bridge: BridgeConnectionSpec | undefined
    let issuedToken: string | undefined
    const runtimeSessionId = `rs-${randomUUID()}`

    if (member.runtime !== 'dsh') {
      const endpoint = this.bridgeServer.endpoint ?? (await this.bridgeServer.start())
      issuedToken = this.bridgeServer.issueSessionToken({
        teamId: team.id,
        memberId: member.id,
        runtimeSessionId,
        allowedTools: [...TB_TOOL_NAMES],
      })
      bridge = {
        endpoint,
        token: issuedToken,
        memberId: member.id,
        bridgeScriptPath: this.bridgeScriptPath,
        allowedTools: [...TB_TOOL_NAMES],
      }
    }

    const materialized = await adapter.materialize({
      team,
      member,
      role: roleWithSecrets,
      worktreePath,
      memberRootDir,
      runtimeDir: join(memberRootDir, 'runtime'),
      stableInstructions,
      ...(bridge ? { bridge } : {}),
      resolveSecret: this.resolveSecret,
    })

    // Sync anti-pollution git info/exclude whenever an adapter wrote managed files into worktree.
    if (member.worktree && materialized.managedWorktreePaths.length > 0) {
      await this.worktrees.syncManagedExclude(
        member.worktree.path,
        memberDirName(member.id),
        materialized.managedWorktreePaths,
      )
      const updatedWt = { ...member.worktree, managedExcludeEntries: materialized.managedWorktreePaths }
      await this.enqueueWrite(() => {
        this.store.commitOp({
          teamId: team.id,
          actor: 'system',
          idempotencyKey: `wt-exclude:${member.id}:${materialized.packHash}:${Date.now()}`,
          opType: 'member/worktree-bound',
          payload: { memberId: member.id, worktree: updatedWt },
        })
      })
    }

    const session = await adapter.start({
      team,
      member,
      role: roleWithSecrets,
      materialized,
      ...(member.binding ? { resumeBinding: member.binding } : {}),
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

    const active: ActiveSessionState = {
      adapter,
      session,
      ...(issuedToken ? { token: issuedToken } : {}),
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
        this.store.appendRunEvent({
          runId,
          teamId,
          memberId,
          kind: 'tool.call',
          payload: { id: ev.id, name: ev.name, inputDigest: ev.inputDigest, summary: ev.summary },
        })
      } else if (ev.type === 'tool.result') {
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

  private buildPromptForBatch(
    team: Team,
    member: Member,
    role: LoadedRolePack,
    batch: readonly ReturnType<TeamBuddyStore['listPendingDeliveries']>[number][],
  ): string {
    const wantedIds = new Set(batch.flatMap(b => b.messageIds))
    const allMsgs = this.store.listMessages(team.id, undefined, 500)
    const unreadMessages = allMsgs.filter(m => wantedIds.has(m.id))
    const activeTasks = this.store.listTasks(team.id).filter(t => t.status !== 'done')
    const authorNames = new Map<string, string>([['human', 'human']])
    for (const m of this.store.listMembers(team.id)) {
      authorNames.set(m.id, m.handle)
    }
    return buildDynamicDeliveryPrompt({
      team,
      member,
      role,
      privateSpacePath: this.memberPrivateDir(team.id, member.id),
      unreadMessages,
      activeTasks,
      authorNames,
    })
  }

  private async markDeliveriesState(
    teamId: string,
    batch: readonly ReturnType<TeamBuddyStore['listPendingDeliveries']>[number][],
    state: 'delivering' | 'delivered' | 'failed',
    lastError?: string,
  ): Promise<void> {
    await this.enqueueWrite(() => {
      for (const del of batch) {
        this.store.commitOp({
          teamId,
          actor: 'system',
          idempotencyKey: `del-state:${del.id}:${state}:${del.attempts + (state === 'delivering' ? 1 : 0)}`,
          opType: 'delivery/updated',
          payload: {
            deliveryId: del.id,
            state,
            attempts: state === 'delivering' ? del.attempts + 1 : del.attempts,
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
