import type { Team, TeamSnapshot, WorkflowTemplateRecord } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { ProjectSpecSubTab, TeamBuddyClientApi, TeamBuddyPage, TeamManagementSubTab } from './types.js'

export interface TeamBuddyNavState {
  readonly mode: 'normal' | 'team-buddy'
  readonly page: TeamBuddyPage
  readonly managementTab: TeamManagementSubTab
  readonly specTab: ProjectSpecSubTab
  readonly activeTeamId: string
  readonly activeThreadId: string
  readonly viewingMemberSessionId?: string
  readonly returnToSessionId?: string
  readonly showNewProjectModal: boolean
  readonly nativeHostActive: boolean
}

export class TeamBuddyNavigation {
  private state: TeamBuddyNavState
  private readonly listeners = new Set<() => void>()

  constructor(initial?: Partial<TeamBuddyNavState>) {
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

  getSnapshot = (): TeamBuddyNavState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<TeamBuddyNavState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  enterTeamBuddy(returnToSessionId?: string): void {
    this.update({
      mode: 'team-buddy',
      viewingMemberSessionId: undefined,
      ...(returnToSessionId && !this.state.returnToSessionId ? { returnToSessionId } : {}),
    })
  }

  leaveTeamBuddy(): void {
    this.update({
      mode: 'normal',
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
      nativeHostActive: false,
    })
  }

  selectConversation(teamId: string, threadId?: string): void {
    this.update({
      mode: 'team-buddy',
      page: 'conversation',
      activeTeamId: teamId,
      activeThreadId: threadId ?? '',
      viewingMemberSessionId: undefined,
      showNewProjectModal: false,
    })
  }

  selectPage(page: TeamBuddyPage, teamId?: string): void {
    this.update({
      mode: 'team-buddy',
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
      mode: 'team-buddy',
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
      mode: 'team-buddy',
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

export interface TeamBuddyDataState {
  readonly loading: boolean
  readonly error: string | null
  readonly teams: readonly Team[]
  readonly snapshots: Readonly<Record<string, TeamSnapshot>>
  readonly workflowTemplates: readonly WorkflowTemplateRecord[]
  readonly revision: number
}

export class TeamBuddyDataStore {
  private state: TeamBuddyDataState = {
    loading: true,
    error: null,
    teams: [],
    snapshots: {},
    workflowTemplates: [],
    revision: 0,
  }
  private readonly listeners = new Set<() => void>()
  private inflight: Promise<void> | null = null

  constructor(private readonly api: TeamBuddyClientApi) {}

  getSnapshot = (): TeamBuddyDataState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(patch: Partial<TeamBuddyDataState>): void {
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
