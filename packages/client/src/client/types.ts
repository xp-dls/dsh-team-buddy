/** Decoupled client API contract consumed by Team Buddy React views. */

import type {
  Approval,
  HealthSnapshot,
  HumanGateMode,
  LoadedRolePack,
  MaterializationPreview,
  Member,
  MemberScope,
  Message,
  PermissionDecision,
  RoleScope,
  RunEvent,
  RuntimeKind,
  RuntimeModelsSnapshot,
  Task,
  TaskDiffResult,
  TaskStatus,
  Team,
  TeamSettings,
  TeamSnapshot,
  Thread,
  ThreadKind,
  WorkMode,
  WorkflowTemplateRecord,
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

export type TeamBuddyPage = 'conversation' | 'management' | 'workflow' | 'runs' | 'tasks' | 'approvals' | 'settings'
export type TeamManagementSubTab = 'roles' | 'members'
export type ProjectSpecSubTab = 'project' | 'collaboration'

export interface DshWorkspaceChoice {
  readonly id: string
  readonly name: string
  readonly path: string
}

export interface TeamBuddyClientApi {
  listTeams(): Promise<Team[]>
  initTeam(req: {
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
  }): Promise<Team>
  removeTeam(req: { teamId: string }): Promise<void>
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
    reasoningEffort?: string
    avatar?: string
  }): Promise<Member>
  setMemberState(req: { teamId: string; memberId: string; state: 'idle' | 'paused' | 'archived' }): Promise<Member>
  clearMemberQueue?(req: { teamId: string; memberId: string }): Promise<{ readonly cleared: number }>
  renameMember(req: { teamId: string; memberId: string; displayName: string }): Promise<Member>
  updateMember?(req: {
    teamId: string
    memberId: string
    runtime?: RuntimeKind
    displayName?: string
    modelOverride?: string
    reasoningEffort?: string
    avatar?: string
  }): Promise<Member>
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
    wakeOwner?: boolean
  }): Promise<Task>
  deleteTask?(req: { teamId: string; taskId: string }): Promise<void>
  reviewTask(req: {
    teamId: string
    taskId: string
    approved: boolean
    note?: string
    mergeToMain?: boolean
    wakeOwner?: boolean
  }): Promise<Task>
  mergeTaskToMain?(req: { teamId: string; taskId: string }): Promise<Task>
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
  listWorkflowTemplates?(): Promise<WorkflowTemplateRecord[]>
  saveWorkflowTemplate?(req: {
    id?: string
    name: string
    description?: string
    content: string
    defaultHumanGateMode?: HumanGateMode
    defaultHumanGateDescription?: string
  }): Promise<WorkflowTemplateRecord>
  deleteWorkflowTemplate?(req: { templateId: string }): Promise<void>
  saveProjectSpec?(req: { teamId: string; content: string }): Promise<{ readonly content: string }>
  scanProjectSpec?(req: { teamId: string; persist?: boolean }): Promise<{
    readonly content: string
    readonly summary: {
      readonly dirCount: number
      readonly fileCount: number
      readonly isGitRepo: boolean
      readonly detectedStack: readonly string[]
      readonly detectedCommands: readonly string[]
    }
  }>
  getTaskDiff?(req: { teamId: string; taskId: string }): Promise<TaskDiffResult>
  detectProjectVerificationCommands?(req: { workspacePath: string }): Promise<{ readonly commands: readonly string[] }>
  probeHealth(): Promise<HealthSnapshot>
  listRuntimeModels?(req?: { runtime?: RuntimeKind; refresh?: boolean }): Promise<RuntimeModelsSnapshot>
  /** Open the OS native directory picker (via DSH Desktop / Host directoryPicker) and return the chosen path, or null on cancel. */
  pickDirectory?(): Promise<string | null>
  /** Ensure a lightweight DSH Session anchored at the project's working directory (for native Right Sidebar). */
  ensureProjectSession?(teamId: string): Promise<{ sessionId: string | null }>
  /** Open a DSH native member's Session directly inside the Harness conversation view. */
  openNativeSession?(sessionId: string): void
}
