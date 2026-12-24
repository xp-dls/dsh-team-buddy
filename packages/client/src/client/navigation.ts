import type { Team, TeamSnapshot, WorkflowTemplateRecord } from '@magic-agents/dsh-team-craft/shared'
import type { ProjectSpecSubTab, TeamCraftClientApi, TeamCraftPage, TeamManagementSubTab } from './types.js'

export interface TeamCraftNavState {
  readonly mode: 'normal' | 'team-craft'
  readonly page: TeamCraftPage
  readonly managementTab: TeamManagementSubTab
  readonly specTab: ProjectSpecSubTab
  readonly activeTeamId: string
  readonly activeThreadId: string
  readonly viewingMemberSessionId?: string
  readonly returnToSessionId?: string
  readonly showNewProjectModal: boolean
  readonly nativeHostActive: boolean
}

export class TeamCraftNavigation {
  private state: TeamCraftNavState
  private readonly listeners = new Set<() => void>()

  constructor(initial?: Partial<TeamCraftNavState>) {
    this.state = {
      mode: initial?.mode ?? 'normal',
      page: initial?.page ?? 'conversation',
      managementTab: initial?.managementTab ?? 'roles',
      specTab: initial?.specTab ?? 'project',
      activeTeamId: initial?.activeTeamId ?? '',
      activeThreadId: initial?.activeThreadId ?? '',
      ...(initial?.viewingMemberSessionId ? { viewingMemberSessionId: initial.viewingMemberSessionId } : {}),
      ...(initial?.returnToSessionId ? { returnToSessionId: initial.returnToSessionId } : {}),
      showNewProjectModal: initial?.showNewProjectModal ?? false,
      nativeHostActive: initial?.nativeHostActive ?? false,
    }
  }

  getSnapshot = (): TeamCraftNavState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<TeamCraftNavState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  enterTeamCraft(returnToSessionId?: string): void {
    this.update({
      mode: 'team-craft',
      viewingMemberSessionId: undefined,
      ...(returnToSessionId && !this.state.returnToSessionId ? { returnToSessionId } : {}),
    })
  }

  leaveTeamCraft(): void {
    this.update({
      mode: 'normal',
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
      nativeHostActive: false,
    })
  }

  selectConversation(teamId: string, threadId?: string): void {
    this.update({
      mode: 'team-craft',
      page: 'conversation',
      activeTeamId: teamId,
      activeThreadId: threadId ?? '',
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
    })
  }

  selectPage(page: TeamCraftPage, teamId?: string): void {
    this.update({
      mode: 'team-craft',
      page,
      ...(page === 'management' ? { managementTab: 'roles' as const } : {}),
      ...(page === 'workflow' ? { specTab: 'project' as const } : {}),
      ...(teamId !== undefined ? { activeTeamId: teamId } : {}),
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
      ...(page !== 'conversation' ? { nativeHostActive: false } : {}),
    })
  }

  selectSpecTab(specTab: ProjectSpecSubTab, teamId?: string): void {
    this.update({
      mode: 'team-craft',
      page: 'workflow',
      specTab,
      ...(teamId !== undefined ? { activeTeamId: teamId } : {}),
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
      nativeHostActive: false,
    })
  }

  selectManagementTab(managementTab: TeamManagementSubTab, teamId?: string): void {
    this.update({
      mode: 'team-craft',
      page: 'management',
      managementTab,
      ...(teamId !== undefined ? { activeTeamId: teamId } : {}),
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
      nativeHostActive: false,
    })
  }

  selectProject(teamId: string): void {
    this.update({
      activeTeamId: teamId,
      activeThreadId: '',
    })
  }

  setNativeHostActive(active: boolean): void {
    if (this.state.nativeHostActive === active) return
    this.update({ nativeHostActive: active })
  }

  openMemberSession(sessionId: string): void {
    this.update({
      viewingMemberSessionId: sessionId,
      nativeHostActive: false,
    })
  }

  exitMemberSession(): void {
    if (!this.state.viewingMemberSessionId) return
    this.update({ viewingMemberSessionId: undefined })
  }

  setShowNewProjectModal(open: boolean): void {
    this.update({ showNewProjectModal: open })
  }
}

export interface TeamCraftDataState {
  readonly loading: boolean
  readonly error: string | null
  readonly teams: readonly Team[]
  readonly snapshots: Readonly<Record<string, TeamSnapshot>>
  readonly workflowTemplates: readonly WorkflowTemplateRecord[]
  readonly revision: number
}

export class TeamCraftDataStore {
  private state: TeamCraftDataState = {
    loading: true,
    error: null,
    teams: [],
    snapshots: {},
    workflowTemplates: [],
    revision: 0,
  }
  private readonly listeners = new Set<() => void>()
  private inflight: Promise<void> | null = null

  constructor(private readonly api: TeamCraftClientApi) {}

  getSnapshot = (): TeamCraftDataState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(patch: Partial<TeamCraftDataState>): void {
    this.state = {
      ...this.state,
      ...patch,
      revision: this.state.revision + 1,
    }
    for (const fn of this.listeners) fn()
  }

  async refreshAll(): Promise<void> {
    if (this.inflight) return this.inflight
    const run = (async () => {
      try {
        const [teams, fetchedTemplates] = await Promise.all([
          this.api.listTeams(),
          typeof this.api.listWorkflowTemplates === 'function'
            ? this.api.listWorkflowTemplates().catch(() => null)
            : Promise.resolve(null),
        ])
        const entries = await Promise.all(
          teams.map(async t => {
            try {
              const snap = await this.api.snapshot(t.id)
              return [t.id, snap] as const
            } catch {
              return null
            }
          }),
        )
        const snapshots: Record<string, TeamSnapshot> = {}
        let snapshotTemplates: readonly WorkflowTemplateRecord[] | undefined
        for (const entry of entries) {
          if (entry) {
            snapshots[entry[0]] = entry[1]
            if (!snapshotTemplates && entry[1].workflowTemplates) {
              snapshotTemplates = entry[1].workflowTemplates
            }
          }
        }
        const nextWorkflowTemplates = fetchedTemplates ?? snapshotTemplates ?? this.state.workflowTemplates
        if (
          !this.state.loading &&
          this.state.error === null &&
          JSON.stringify(teams) === JSON.stringify(this.state.teams) &&
          JSON.stringify(snapshots) === JSON.stringify(this.state.snapshots) &&
          JSON.stringify(nextWorkflowTemplates) === JSON.stringify(this.state.workflowTemplates)
        ) {
          return
        }
        this.emit({
          loading: false,
          error: null,
          teams,
          snapshots,
          workflowTemplates: nextWorkflowTemplates,
        })
      } catch (err) {
        this.emit({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        })
      } finally {
        this.inflight = null
      }
    })()
    this.inflight = run
    return run
  }

  async refreshTeam(teamId: string): Promise<void> {
    try {
      const [teams, snap] = await Promise.all([this.api.listTeams(), this.api.snapshot(teamId)])
      this.emit({
        loading: false,
        error: null,
        teams,
        snapshots: {
          ...this.state.snapshots,
          [teamId]: snap,
        },
        ...(snap.workflowTemplates ? { workflowTemplates: snap.workflowTemplates } : {}),
      })
    } catch (err) {
      this.emit({
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}
