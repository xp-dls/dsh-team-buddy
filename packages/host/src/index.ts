/**
 * DSH 0.2.2-rc.5 Host Plugin Entry (`@dsh-team-buddy/dsh-team-buddy/host`).
 *
 * Mounts inside the isolated `team-buddy-scope` Cordis group (`isolate: { agentPresets: true }`),
 * exposes the `teamBuddy` TypertRemoteService for the Web UI, wires the native `tb_*` tool
 * dispatcher, and strictly defers preset registration until after Loader settle to prevent
 * `AgentPresetRegistry` `loader.await()` deadlocks.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  TeamBuddyError,
  teamDirName,
  type Approval,
  type ChangeNotification,
  type HealthSnapshot,
  type HumanGateMode,
  type LoadedRolePack,
  type MaterializationPreview,
  type Member,
  type MemberScope,
  type Message,
  type PermissionDecision,
  type RoleScope,
  type RunEvent,
  type RuntimeKind,
  type RuntimeModelsSnapshot,
  type Task,
  type TaskDiffResult,
  type TaskStatus,
  type Team,
  type TeamSettings,
  type TeamSnapshot,
  type Thread,
  type ThreadKind,
  type WorkflowTemplateRecord,
  type WorkMode,
  type WorkspaceMode,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { DshRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/dsh'
import { CodexRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/codex'
import { AntigravityRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/antigravity'
import { ClaudeRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/claude'
import { QoderRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/qoder'
import { registerNativeToolDispatcher } from '@dsh-team-buddy/dsh-team-buddy/tools'
import { TeamBuddyEngine } from './service.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    teamBuddy: TeamBuddyHostService
  }
}

export * from './storage.js'
export * from './store-router.js'
export * from './file-lease.js'
export * from './rolepack-store.js'
export * from './worktree-manager.js'
export * from './prompt-assembler.js'
export * from './queue-planner.js'
export * from './project-spec.js'
export * from './workflow-templates.js'
export * from './bridge-server.js'
export * from './service.js'

export class TeamBuddyHostService extends TypertRemoteService {
  static inject = ['agents', 'agentPresets', 'tools', 'llm', 'agentDefaultModel']

  private engine!: TeamBuddyEngine
  private dshAdapter!: DshRuntimeAdapter
  private unregisterNativeDispatcher?: () => void
  private readonly changeWaiters = new Set<(notice: ChangeNotification) => void>()
  private readonly projectAnchorSessions = new Map<string, string>()

  constructor(ctx: Context) {
    super(ctx, 'teamBuddy')
  }

  protected async [Service.init](): Promise<void> {
    const moduleDir = dirname(fileURLToPath(import.meta.url))
    const repoRoot = resolve(moduleDir, '../../..')
    const bundledRolesDir = resolve(repoRoot, 'roles')
    const bridgeScriptPath = resolve(repoRoot, 'packages/bridge/lib/cli.js')
    const dataDir = dshHomePath('team-buddy')

    this.dshAdapter = new DshRuntimeAdapter({
      ctx: this.ctx,
      dshVersion: '0.2.2-rc.5',
      onSessionBound: (memberId, sessionId) => this.engine.registerDshSessionBinding(memberId, sessionId),
    })

    this.engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir,
      bridgeScriptPath,
      dshVersion: '0.2.2-rc.5',
      adapters: {
        dsh: this.dshAdapter,
        codex: new CodexRuntimeAdapter(),
        antigravity: new AntigravityRuntimeAdapter(),
        claude: new ClaudeRuntimeAdapter(),
        qoder: new QoderRuntimeAdapter(),
      },
    })

    await this.engine.start()

    this.unregisterNativeDispatcher = registerNativeToolDispatcher(this.ctx, async ({ agentSessionId, toolName, args }) => {
      const memberId = this.engine.resolveMemberByDshSession(agentSessionId)
      if (!memberId) {
        return {
          ok: false,
          error: {
            code: 'tool/unrecognized-caller',
            message: 'Caller session is not a registered Team Buddy DSH member.',
          },
        }
      }
      return this.engine.executeToolCall(memberId, toolName, args)
    })

    this.engine.onChange(notice => {
      for (const resolveWaiter of [...this.changeWaiters]) {
        this.changeWaiters.delete(resolveWaiter)
        resolveWaiter(notice)
      }
    })

    // Defer runtime probing and any preset interaction until after Cordis Loader settles
    // to prevent `AgentPresetRegistry` `loader.await()` activation deadlock.
    queueMicrotask(() => {
      void this.engine.probeHealth().catch(() => undefined)
    })

    this.ctx.effect(() => async () => {
      this.unregisterNativeDispatcher?.()
      await this.dshAdapter.disposeAllPresets()
      await this.engine.stop()
    })
  }

  @Remote('listTeams')
  async listTeams(): Promise<Team[]> {
    return this.engine.store.listTeams()
  }

  @Remote('initTeam')
  async initTeam(req: {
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
    return this.engine.initTeam(req)
  }

  @Remote('removeTeam')
  async removeTeam(req: { teamId: string; requestId?: string }): Promise<{ ok: true }> {
    await this.engine.removeTeam(req)
    return { ok: true }
  }

  @Remote('snapshot')
  async snapshot(req: { teamId: string }): Promise<TeamSnapshot> {
    return this.engine.getSnapshot(req.teamId)
  }

  @Remote('changes')
  async changes(req: { teamId: string; afterVersion: number; timeoutMs?: number }): Promise<ChangeNotification | null> {
    if (this.engine.store.getChangeVersion() > req.afterVersion) {
      return {
        version: this.engine.store.getChangeVersion(),
        teamId: req.teamId,
        scopes: ['members', 'messages', 'tasks', 'runs', 'approvals', 'roles', 'settings'],
        at: new Date().toISOString(),
      }
    }
    const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 25_000, 500), 60_000)
    return new Promise<ChangeNotification | null>(resolveWait => {
      const onNotice = (notice: ChangeNotification) => {
        if (notice.teamId !== req.teamId && !notice.scopes.includes('teams')) return
        clearTimeout(timer)
        this.changeWaiters.delete(onNotice)
        resolveWait(notice)
      }
      const timer = setTimeout(() => {
        this.changeWaiters.delete(onNotice)
        resolveWait(null)
      }, timeoutMs)
      this.changeWaiters.add(onNotice)
    })
  }

  @Remote('addMember')
  async addMember(req: {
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
    return this.engine.addMember(req)
  }

  @Remote('setMemberState')
  async setMemberState(req: {
    teamId: string
    memberId: string
    state: 'idle' | 'paused' | 'archived'
    requestId?: string
  }): Promise<Member> {
    return this.engine.setMemberState(req)
  }

  @Remote('clearMemberQueue')
  async clearMemberQueue(req: {
    teamId: string
    memberId: string
    requestId?: string
  }): Promise<{ readonly cleared: number }> {
    return this.engine.clearMemberQueue(req)
  }

  @Remote('renameMember')
  async renameMember(req: {
    teamId: string
    memberId: string
    displayName: string
    requestId?: string
  }): Promise<Member> {
    return this.engine.renameMember(req)
  }

  @Remote('updateMember')
  async updateMember(req: {
    teamId: string
    memberId: string
    runtime?: RuntimeKind
    displayName?: string
    modelOverride?: string
    reasoningEffort?: string
    avatar?: string
    requestId?: string
  }): Promise<Member> {
    return this.engine.updateMember(req)
  }

  @Remote('deleteMember')
  async deleteMember(req: {
    teamId: string
    memberId: string
    requestId?: string
  }): Promise<{ ok: true }> {
    await this.engine.deleteMember(req)
    return { ok: true }
  }

  @Remote('rebuildMemberSession')
  async rebuildMemberSession(req: { teamId: string; memberId: string }): Promise<Member> {
    return this.engine.rebuildMemberSession(req.teamId, req.memberId)
  }

  @Remote('createThread')
  async createThread(req: { teamId: string; title: string; kind?: ThreadKind; requestId?: string }): Promise<Thread> {
    return this.engine.createThread(req)
  }

  @Remote('deleteThread')
  async deleteThread(req: { teamId: string; threadId: string; requestId?: string }): Promise<{ ok: true }> {
    await this.engine.deleteThread(req)
    return { ok: true }
  }

  @Remote('postMessage')
  async postMessage(req: {
    teamId: string
    threadId?: string
    body: string
    replyTo?: string
    steer?: boolean
    requestId?: string
  }): Promise<Message> {
    return this.engine.postHumanMessage(req)
  }

  @Remote('createTask')
  async createTask(req: {
    teamId: string
    title: string
    description: string
    acceptance: string
    ownerMemberId?: string
    reviewerMemberId?: string
    workspaceMode?: WorkspaceMode
    requestId?: string
  }): Promise<Task> {
    return this.engine.createTask(req)
  }

  @Remote('updateTask')
  async updateTask(req: {
    teamId: string
    taskId: string
    status?: TaskStatus
    ownerMemberId?: string
    reviewerMemberId?: string
    wakeOwner?: boolean
    requestId?: string
  }): Promise<Task> {
    return this.engine.updateTask(req)
  }

  @Remote('deleteTask')
  async deleteTask(req: { teamId: string; taskId: string; requestId?: string }): Promise<{ ok: true }> {
    await this.engine.deleteTask(req)
    return { ok: true }
  }

  @Remote('ensureProjectSession')
  async ensureProjectSession(req: { teamId: string }): Promise<{ sessionId: string | null }> {
    const team = this.engine.store.getTeam(req.teamId)
    if (!team) throw new TeamBuddyError('team/not-found', `Team "${req.teamId}" not found`)
    const agents = (
      this.ctx as unknown as {
        agents?: {
          get?: (id: string) => unknown
          create?: (opts: { sessionId: string; meta?: { cwd?: string } }) => Promise<{ agent: { id: string } }>
          resume?: (opts: { resumeSessionId: string }) => Promise<{ agent: { id: string } }>
        }
      }
    ).agents
    if (!agents) return { sessionId: null }

    const cached = this.projectAnchorSessions.get(team.id)
    if (cached && agents.get?.(cached)) {
      return { sessionId: cached }
    }

    const sessionId = `tb-project-${teamDirName(team.id)}`
    if (agents.get?.(sessionId)) {
      this.projectAnchorSessions.set(team.id, sessionId)
      return { sessionId }
    }

    const defaultModelSvc = (
      this.ctx as unknown as {
        agentDefaultModel?: { currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string } }
      }
    ).agentDefaultModel
    const anchorAgentOptions =
      typeof defaultModelSvc?.currentSelection === 'function'
        ? {
            get provider() {
              return defaultModelSvc.currentSelection?.()?.provider
            },
            get model() {
              return defaultModelSvc.currentSelection?.()?.model
            },
            get reasoningEffort() {
              return defaultModelSvc.currentSelection?.()?.reasoningEffort
            },
          }
        : undefined

    try {
      const resumed = await agents.resume?.({
        resumeSessionId: sessionId,
        ...(anchorAgentOptions ? { agentOptions: anchorAgentOptions } : {}),
      } as Parameters<NonNullable<typeof agents.resume>>[0])
      if (resumed?.agent?.id) {
        this.projectAnchorSessions.set(team.id, resumed.agent.id)
        return { sessionId: resumed.agent.id }
      }
    } catch {
      // Anchor session not persisted yet; create fresh below.
    }

    try {
      const created = await agents.create?.({
        sessionId,
        ...(anchorAgentOptions ? { agentOptions: anchorAgentOptions } : {}),
        meta: { cwd: team.workspacePath },
      } as Parameters<NonNullable<typeof agents.create>>[0])
      const id = created?.agent?.id ?? sessionId
      this.projectAnchorSessions.set(team.id, id)
      return { sessionId: id }
    } catch {
      return { sessionId: null }
    }
  }

  @Remote('reviewTask')
  async reviewTask(req: {
    teamId: string
    taskId: string
    approved: boolean
    note?: string
    mergeToMain?: boolean
    wakeOwner?: boolean
    requestId?: string
  }): Promise<Task> {
    return this.engine.reviewTask({ ...req, reviewerActor: 'human' })
  }

  @Remote('mergeTaskToMain')
  async mergeTaskToMain(req: { teamId: string; taskId: string; requestId?: string }): Promise<Task> {
    return this.engine.mergeTaskToMain(req)
  }

  @Remote('saveRolePack')
  async saveRolePack(req: {
    teamId: string
    roleId: string
    scope: RoleScope
    roleYamlText: string
    charterText: string
    mcpJsonText: string
    skills?: readonly { readonly name: string; readonly content: string }[]
    replaceSkills?: boolean
    mode?: 'create' | 'edit'
  }): Promise<LoadedRolePack> {
    const { teamId, ...rest } = req
    return this.engine.saveRolePack(teamId, rest)
  }

  @Remote('setRoleArchived')
  async setRoleArchived(req: {
    teamId: string
    roleId: string
    scope: RoleScope
    archived: boolean
  }): Promise<LoadedRolePack> {
    return this.engine.setRoleArchived(req.teamId, req.roleId, req.scope, req.archived)
  }

  @Remote('deleteRolePack')
  async deleteRolePack(req: { teamId: string; roleId: string; scope: RoleScope }): Promise<{ ok: true }> {
    await this.engine.deleteRolePack(req.teamId, req.roleId, req.scope)
    return { ok: true }
  }

  @Remote('previewRolePack')
  async previewRolePack(req: { teamId: string; roleId: string; scope: RoleScope }): Promise<MaterializationPreview> {
    return this.engine.previewRolePack(req.teamId, req.roleId, req.scope)
  }

  @Remote('listRunEvents')
  async listRunEvents(req: { runId: string; afterSeq?: number }): Promise<RunEvent[]> {
    return this.engine.listRunEvents(req.runId, req.afterSeq ?? 0)
  }

  @Remote('cancelRun')
  async cancelRun(req: { teamId: string; runId: string }): Promise<{ ok: true }> {
    await this.engine.cancelRun(req.teamId, req.runId)
    return { ok: true }
  }

  @Remote('decideApproval')
  async decideApproval(req: {
    teamId: string
    approvalId: string
    decision: PermissionDecision
    requestId?: string
  }): Promise<Approval> {
    return this.engine.decideApproval(req)
  }

  @Remote('emergencyStop')
  async emergencyStop(req: { teamId: string }): Promise<{ ok: true }> {
    await this.engine.emergencyStop(req.teamId)
    return { ok: true }
  }

  @Remote('resumeScheduling')
  async resumeScheduling(req: { teamId: string }): Promise<{ ok: true }> {
    await this.engine.resumeScheduling(req.teamId)
    return { ok: true }
  }

  @Remote('updateSettings')
  async updateSettings(req: { teamId: string; settings: Partial<TeamSettings> }): Promise<TeamSettings> {
    return this.engine.updateSettings(req.teamId, req.settings)
  }

  @Remote('listWorkflowTemplates')
  async listWorkflowTemplates(): Promise<WorkflowTemplateRecord[]> {
    return this.engine.listWorkflowTemplates()
  }

  @Remote('saveWorkflowTemplate')
  async saveWorkflowTemplate(req: {
    id?: string
    name: string
    description?: string
    content: string
    defaultHumanGateMode?: HumanGateMode
    defaultHumanGateDescription?: string
  }): Promise<WorkflowTemplateRecord> {
    return this.engine.saveWorkflowTemplate(req)
  }

  @Remote('deleteWorkflowTemplate')
  async deleteWorkflowTemplate(req: { templateId: string }): Promise<{ ok: true }> {
    await this.engine.deleteWorkflowTemplate(req.templateId)
    return { ok: true }
  }

  @Remote('saveProjectSpec')
  async saveProjectSpec(req: { teamId: string; content: string }): Promise<{ readonly content: string }> {
    return this.engine.saveProjectSpec(req.teamId, req.content)
  }

  @Remote('scanProjectSpec')
  async scanProjectSpec(req: { teamId: string; persist?: boolean }) {
    return this.engine.scanProjectSpec(req.teamId, req.persist === true)
  }

  @Remote('getTaskDiff')
  async getTaskDiff(req: { teamId: string; taskId: string }): Promise<TaskDiffResult> {
    return this.engine.getTaskDiff(req.teamId, req.taskId)
  }

  @Remote('detectProjectVerificationCommands')
  async detectProjectVerificationCommands(req: { workspacePath: string }): Promise<{ readonly commands: readonly string[] }> {
    const commands = await this.engine.detectProjectVerificationCommands(req.workspacePath)
    return { commands }
  }

  @Remote('probeHealth')
  async probeHealth(): Promise<HealthSnapshot> {
    return this.engine.probeHealth()
  }

  @Remote('listRuntimeModels')
  async listRuntimeModels(req?: { runtime?: RuntimeKind; refresh?: boolean }): Promise<RuntimeModelsSnapshot> {
    return this.engine.listRuntimeModels(req ?? {})
  }
}

export default TeamBuddyHostService
