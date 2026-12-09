/** Decoupled client API contract consumed by Team Buddy React views. */

import type {
  Approval,
  HealthSnapshot,
  LoadedRolePack,
  MaterializationPreview,
  Member,
  MemberScope,
  Message,
  PermissionDecision,
  RoleScope,
  RunEvent,
  RuntimeKind,
  Task,
  TaskStatus,
  Team,
  TeamSettings,
  TeamSnapshot,
  Thread,
  ThreadKind,
  WorkspaceMode,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export const CLIENT_HUMAN_ACTOR_ID = 'human' as const

export type TeamBuddyTab =
  | 'stream'
  | 'members'
  | 'tasks'
  | 'roles'
  | 'runs'
  | 'approvals'
  | 'settings'

export type TeamBuddyPage = 'conversation' | 'management' | 'runs' | 'tasks' | 'approvals' | 'settings'
export type TeamManagementSubTab = 'roles' | 'members'

export interface DshWorkspaceChoice {
  readonly id: string
  readonly name: string
  readonly path: string
}

export interface TeamBuddyClientApi {
  listTeams(): Promise<Team[]>
  initTeam(req: { workspaceId: string; name: string; workspacePath: string }): Promise<Team>
  snapshot(teamId: string): Promise<TeamSnapshot>
  addMember(req: {
    teamId: string
    memberScope?: MemberScope
    roleId: string
    roleScope?: RoleScope
    runtime?: RuntimeKind
    handle: string
    displayName?: string
    modelOverride?: string
  }): Promise<Member>
  setMemberState(req: { teamId: string; memberId: string; state: 'idle' | 'paused' | 'archived' }): Promise<Member>
  renameMember(req: { teamId: string; memberId: string; displayName: string }): Promise<Member>
  deleteMember(req: { teamId: string; memberId: string }): Promise<void>
  rebuildMemberSession(teamId: string, memberId: string): Promise<Member>
  createThread(req: { teamId: string; title: string; kind?: ThreadKind }): Promise<Thread>
  deleteThread(req: { teamId: string; threadId: string }): Promise<void>
  postMessage(req: { teamId: string; threadId?: string; body: string; replyTo?: string; steer?: boolean }): Promise<Message>
  createTask(req: {
    teamId: string
    title: string
    description: string
    acceptance: string
    ownerMemberId?: string
    reviewerMemberId?: string
    workspaceMode?: WorkspaceMode
  }): Promise<Task>
  updateTask(req: {
    teamId: string
    taskId: string
    status?: TaskStatus
    ownerMemberId?: string
    reviewerMemberId?: string
  }): Promise<Task>
  reviewTask(req: { teamId: string; taskId: string; approved: boolean; note?: string }): Promise<Task>
  saveRolePack(req: {
    teamId: string
    roleId: string
    scope: RoleScope
    roleYamlText: string
    charterText: string
    mcpJsonText: string
    skills?: readonly { readonly name: string; readonly content: string }[]
    replaceSkills?: boolean
    mode?: 'create' | 'edit'
  }): Promise<LoadedRolePack>
  setRoleArchived(req: { teamId: string; roleId: string; scope: RoleScope; archived: boolean }): Promise<LoadedRolePack>
  deleteRolePack(req: { teamId: string; roleId: string; scope: RoleScope }): Promise<void>
  previewRolePack(teamId: string, roleId: string, scope: RoleScope): Promise<MaterializationPreview>
  listRunEvents(runId: string, afterSeq?: number): Promise<RunEvent[]>
  cancelRun(teamId: string, runId: string): Promise<void>
  decideApproval(req: { teamId: string; approvalId: string; decision: PermissionDecision }): Promise<Approval>
  emergencyStop(teamId: string): Promise<void>
  resumeScheduling(teamId: string): Promise<void>
  updateSettings(teamId: string, settings: Partial<TeamSettings>): Promise<TeamSettings>
  probeHealth(): Promise<HealthSnapshot>
  /** Ensure a lightweight DSH Session anchored at the project's working directory (for native Right Sidebar). */
  ensureProjectSession?(teamId: string): Promise<{ sessionId: string | null }>
  /** Open a DSH native member's Session directly inside the Harness conversation view. */
  openNativeSession?(sessionId: string): void
}
