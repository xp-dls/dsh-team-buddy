import React, { createContext, useContext } from 'react'
import type {
  ApprovalState,
  MemberState,
  RoleScope,
  RunStatus,
  RuntimeKind,
  ThreadKind,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export type UiLanguage = 'zh' | 'en'

/**
 * Matches DSH's active locale:
 * - Chinese locales (`zh`, `zh-CN`, `zh-TW`, `zh-Hans`, etc.) -> `'zh'`
 * - English and all other locales -> `'en'`
 */
export function resolveUiLanguage(localeId?: string | null): UiLanguage {
  if (typeof localeId === 'string' && localeId.trim().toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

export const en = {
  // Sidebar & global
  sidebarLabel: 'Team Buddy',
  loading: 'Loading Team Buddy...',
  retry: 'Retry',
  refresh: 'Refresh',
  cancel: 'Cancel',
  none: '(none)',
  empty: '(empty)',
  na: 'n/a',
  system: 'system',

  // Onboarding
  initTitle: 'Initialize Workspace Team',
  initDescription:
    'Each DSH Workspace maps to one isolated Team Buddy team with its own members, RolePacks, and git worktrees.',
  teamNameLabel: 'Team Name',
  defaultTeamName: 'My Workspace Team',
  workspacePathLabel: 'Workspace Path',
  workspacePathPlaceholder: 'e.g. F:\\my-repo',
  workspacePathPickBtn: 'Click to choose a working directory folder...',
  workspacePathPickingBtn: 'Opening system folder picker...',
  workspacePathPickerUnsupported: 'System folder picker is unavailable in this environment.',
  initSubmit: 'Initialize Team',

  // Header & Nav
  dshIncompatibleBanner: 'DSH version {version} is outside supported range (>=0.2.2-rc.5 <0.2.3).',
  teamLabel: 'Team:',
  badgeMembers: 'Members: {count}',
  badgeRunning: 'Running: {running}/{max}',
  badgeTodayTokens: 'Today Tokens: {tokens}',
  badgeTotalTokens: 'Total Tokens: {tokens}',
  resumeScheduling: 'Resume Scheduling',
  stopAll: 'Stop All',
  navAriaLabel: 'Team Buddy navigation',
  tabStream: 'Stream',
  tabManagement: 'Roles & Members',
  tabWorkflow: 'Project Specs',
  tabMembers: 'Members',
  tabTasks: 'Tasks',
  tabRoles: 'Roles',
  tabRuns: 'Runs',
  tabApprovals: 'Approvals',
  tabSettings: 'Settings & Health',

  // Sidebar & Multi-project navigation
  sidebarBackToDsh: 'Back',
  sidebarProjectsHeading: 'Projects',
  sidebarToggleProjects: 'Toggle Projects section',
  sidebarToggleProjectCard: 'Toggle conversations for {name}',
  sidebarNewProject: 'New Project',
  sidebarNewMember: 'New Member',
  sidebarNewChat: '+ New Chat',
  sidebarMainChat: 'Main Team Chat',
  deleteThreadBtn: 'Delete Conversation',
  deleteThreadAria: 'Delete conversation {title}',
  deleteThreadModalTitle: 'Delete Conversation',
  deleteThreadModalWarning:
    'Delete "{title}"? All messages in this conversation will be permanently deleted and cannot be recovered.',
  deleteThreadConfirmBtn: 'Delete Permanently',
  memberThreadMenuAria: 'Member conversation actions for {handle}',
  sidebarMemberRunningAria: '{handle} is executing a task',
  sidebarMemberWaitingApprovalAria: '{handle} is waiting for approval',
  sidebarPendingQueueTitle: '{count} queued delivery bucket(s)',
  projectMenuAria: 'Project actions for {name}',
  archiveMemberModalTitle: 'Archive Member',
  archiveMemberModalWarning:
    'Archive member "@{handle}"? Its conversation will be hidden from the sidebar and it will stop waking. You can restore it later via "Rebuild Session" in Roles & Members.',
  archiveMemberConfirmBtn: 'Archive Member',
  removeProjectBtn: 'Remove Project',
  removeProjectModalTitle: 'Remove Project',
  removeProjectModalNotice:
    'Remove project "{name}"? This only unlinks the working directory from Team Buddy metadata. Workspace files, members, roles, tasks, and history are preserved and will return if you add the same directory again.',
  removeProjectConfirmBtn: 'Remove Project',
  toggleRightSidebarBtn: 'Toggle Right Sidebar',
  streamSteerCompact: 'Steer',
  composerEnterCompact: 'Enter send · Shift+Enter newline',
  sidebarNoProjects: 'No projects yet. Create a project from any working directory.',
  sidebarCreateChatPlaceholder: 'Conversation title...',
  sidebarCreateChatSubmit: 'Create',
  newProjectModalTitle: 'New Project (Working Directory)',
  newProjectPickWorkspace: 'Pick DSH Workspace',
  newProjectCustomOption: 'Add Working Directory Path',
  newProjectWorkflowLabel: 'Collaboration Spec (editable later in Project Specs)',
  specSubTabProject: 'Project Spec',
  specSubTabCollaboration: 'Collaboration Spec',
  projectSpecHeading: 'Project Specification (.team-buddy/PROJECT.md)',
  projectSpecHint:
    'Project-wide rules and conventions shared by all members (such as directory layout, document placement, coding/style standards, language & terminology, security redlines, verification commands, or any other project-level constraints). Automatically injected into every team member.',
  projectSpecScanBtn: 'Rescan Workspace & Regenerate',
  projectSpecScanningBtn: 'Scanning workspace...',
  projectSpecScannedMsg: 'Regenerated draft from workspace ({dirs} dirs, {files} files). Review and click Save Project Spec to apply.',
  projectSpecSaveBtn: 'Save Project Spec',
  projectSpecSavedMsg: 'Project specification (.team-buddy/PROJECT.md) saved.',
  projectSpecPlaceholder:
    'Define project-wide rules for all members (e.g. directory layout, docs/code standards, language, domain terms, security redlines, verification commands, or other constraints)...',
  workflowPageSaveProjectBtn: 'Save Collaboration Spec',
  workflowPageSavedMsg: 'Collaboration specification saved.',
  workflowEditBtn: 'Edit',
  workflowGlobalTemplatesHeading: 'Global Workflow Templates',
  workflowGlobalTemplatesHint: 'Custom templates are saved globally and available to every project.',
  workflowBuiltinBadge: 'Built-in',
  workflowCustomGlobalBadge: 'Global Custom',
  workflowSaveTemplateHeading: 'Save Current as Global Template',
  workflowTemplateNameLabel: 'Template Name',
  workflowTemplateNamePlaceholder: 'e.g. Mobile App Delivery Flow',
  workflowTemplateDescLabel: 'Template Description (optional)',
  workflowTemplateDescPlaceholder: 'Short summary shown when selecting this template in any project',
  workflowSaveTemplateBtn: 'Save as Global Template',
  workflowTemplateSavedMsg: 'Saved global workflow template "{name}". It is now available to all projects.',
  workflowTemplateDeletedMsg: 'Deleted global workflow template "{name}".',
  workflowApplyToProjectBtn: 'Use in Project',
  workflowDeleteTemplateBtn: 'Delete',
  workflowConfirmDeleteTemplateBtn: 'Confirm Delete',
  workflowNoProjects: 'Initialize a project first to configure its collaboration workflow.',
  createMemberModalTitle: 'Add Team Member',
  memberScopeLabel: 'Member Scope',
  memberScopeProject: 'Project Member',
  memberScopeGlobal: 'Global Member (All Projects)',
  memberProjectLabel: 'Project',
  memberHandleLabel: 'Member Handle (unique)',
  memberRoleLabel: 'RolePack',
  memberHarnessLabel: 'Harness / Runtime',
  memberDisplayNameLabel: 'Display Name (optional)',
  memberDisplayNamePlaceholder: 'Defaults to member handle',
  memberModelOverrideLabel: 'Model Override (optional)',
  memberModelOverridePlaceholder: 'Inherit RolePack / Harness default',
  memberModelOverrideRoleDefault: 'Inherit RolePack default ({model})',
  memberModelSearchPlaceholder: 'Search models or enter custom model ID...',
  memberModelRefreshBtn: 'Refresh',
  memberModelRefreshingBtn: 'Refreshing...',
  memberModelLoading: 'Fetching available models for {runtime}...',
  memberModelEmpty: 'No models returned for {runtime}. Type a custom model ID above or leave as default.',
  memberModelFetchError: 'Failed to load models for {runtime}: {error} (you can still type a custom model ID above).',
  memberModelUseCustom: 'Use custom model: "{model}"',
  memberModelDefaultBadge: 'default',
  memberDuplicateHandleError: 'Member handle "@{handle}" already exists and cannot be duplicated.',
  memberReservedHandleError: 'Handle "@{handle}" is reserved for the human user.',
  memberCreateAndChatBtn: 'Create Member',
  memberGlobalBadge: 'global',
  memberProjectBadge: 'project',
  allProjectsOption: 'All Projects',
  projectFilterLabel: 'Project:',
  projectCountSummary: '{projects} project(s)',
  openRightSidebarHint: 'Use the top-right DSH sidebar button to open Files / Git / Terminal for this project',
  nativeRightSidebarActive: 'DSH Right Sidebar linked to project directory',

  // Human member & @user mentions
  humanMemberLabel: 'User (You)',
  humanMentionBadge: 'Needs Your Confirmation',
  mentionPopupHeading: 'Mention a teammate or @user',
  composerEnterHint: 'Enter to send · Shift+Enter for new line · @ to mention',
  convertToConfirmTask: 'Create Confirmation Task',
  taskStartWork: 'Start Work',
  taskSubmitReview: 'Submit for Review',
  taskMarkDone: 'Mark Done',
  taskNeedsHumanConfirm: 'Needs User Confirmation',

  // Runtime / Enum display names
  runtimeDsh: 'DSH Native',
  runtimeCodex: 'Codex CLI',
  runtimeAntigravity: 'Antigravity ACP',
  scopeProject: 'project',
  scopeGlobal: 'global',
  threadKindMain: 'main',
  threadKindDiscussion: 'discussion',
  threadKindDm: 'dm',
  threadKindTask: 'task',
  memberStateProvisioning: 'provisioning',
  memberStateIdle: 'idle',
  memberStateRunning: 'running',
  memberStateWaitingApproval: 'waiting_approval',
  memberStatePaused: 'paused',
  memberStateError: 'error',
  memberStateArchived: 'archived',
  runStatusQueued: 'queued',
  runStatusStarting: 'starting',
  runStatusRunning: 'running',
  runStatusSettling: 'settling',
  runStatusCompleted: 'completed',
  runStatusFailed: 'failed',
  runStatusCancelled: 'cancelled',
  approvalStatePending: 'pending',
  approvalStateApprovedOnce: 'approved_once',
  approvalStateApprovedAlways: 'approved_always',
  approvalStateDenied: 'denied',
  approvalStateTimedOut: 'timed_out',

  // StreamPage
  streamThreadLabel: 'Thread:',
  streamEmptyMessages: 'No messages in this thread yet. Mention a teammate with @handle to wake them.',
  streamEmptyDmMessages: 'No messages with {target} yet. Send a message directly to start the conversation.',
  streamHumanAuthor: 'Human',
  streamComposerAria: 'Message composer',
  streamComposerPlaceholder: 'Write a message... use @handle to wake a specific teammate',
  streamDmComposerPlaceholder: 'Message {target} directly...',
  streamSteerLabel: 'Steer immediately if running',
  streamSending: 'Sending...',
  streamSend: 'Send',
  streamMembersHeading: 'Members ({count})',
  streamNoMembers: 'No members yet. Add one in the Members tab.',
  streamPendingApprovalsHeading: 'Pending Approvals ({count})',
  streamNoPendingApprovals: 'None pending.',

  // MembersPage
  membersListHeading: 'Team Members',
  membersAddHeading: 'Add Team Member',
  membersHandleAria: 'Member handle',
  membersHandlePlaceholder: 'handle (e.g. coder-1)',
  membersDisplayNameAria: 'Display Name',
  membersModelOverrideAria: 'Model Override',
  membersRolePackAria: 'RolePack',
  membersNoAvailableRoles: 'No active RolePacks available',
  rolesSearchPlaceholder: 'Search role name or ID...',
  rolesNoMatches: 'No matching roles',
  membersRuntimeAria: 'Runtime',
  membersCreating: 'Creating...',
  membersAddBtn: 'Add Member',
  membersEmpty: 'No members created yet.',
  membersConfigStale: 'config-stale',
  membersWaitingDirLock: 'Queued (dir lock: {holders})',
  membersPendingQueue: 'Queued: {count}',
  membersTodayTokens: 'Today: {tokens} tokens',
  membersTotalTokens: 'Total: {tokens} tokens',
  membersOpenNativeSession: 'Open Native Session',
  membersPause: 'Pause',
  membersResume: 'Resume',
  membersRebuildSession: 'Rebuild Session',
  membersRenameBtn: 'Rename',
  membersDeleteBtn: 'Delete',
  membersRenameModalTitle: 'Rename Member',
  membersRenameSaveBtn: 'Save',
  membersDeleteModalTitle: 'Delete Member',
  membersDeleteModalWarning:
    'Delete member "@{handle}"? The member and all messages in its conversation will be permanently deleted and cannot be recovered.',
  membersDeleteConfirmBtn: 'Delete Permanently',
  membersArchive: 'Archive',
  membersDetailHeading: '@{handle} Detail',
  membersDetailDisplayName: 'Display Name: {name}',
  membersDetailModel: 'Model Override: {model}',
  membersDetailRuntime: 'Runtime: {runtime}',
  membersDetailRole: 'Role: {roleId} [{scope}]',
  membersDetailWorktree: 'Worktree: {path}',
  membersDetailBranch: 'Branch: {branch}',
  membersDetailTodayTokens: 'Today Tokens: {tokens}',
  membersDetailTotalTokens: 'Total Tokens: {tokens}',
  membersDetailError: 'Error: {message}',
  membersRecentRunsHeading: 'Recent Runs ({count})',
  membersSelectHint: 'Select a member to inspect details.',

  // TasksPage
  tasksCreateHeading: 'Create Task',
  tasksProjectLabel: 'Project',
  tasksTitleAria: 'Task title',
  tasksTitlePlaceholder: 'Enter a concise task title',
  tasksOwnerAria: 'Task owner',
  tasksOwnerOptional: 'Owner (optional)',
  tasksReviewerAria: 'Task reviewer',
  tasksReviewerOptional: 'Reviewer (optional)',
  tasksDescAria: 'Task description',
  tasksDescPlaceholder: 'Describe background, requirements, scope, and implementation notes (Markdown supported)...',
  tasksAcceptanceAria: 'Acceptance criteria',
  tasksAcceptancePlaceholder: 'List measurable acceptance criteria, verification steps, or expected deliverables...',
  tasksCreateBtn: 'Create Task',
  tasksCreatingBtn: 'Creating...',
  tasksSameOwnerReviewerError: 'Reviewer must be different from Owner (agents cannot review their own tasks).',
  tasksColOpen: 'Open',
  tasksColInProgress: 'In Progress',
  tasksColReview: 'Review',
  tasksColDone: 'Done',
  tasksBlockedBadge: 'blocked',
  tasksReviewMergeBadge: 'Review & Merge',
  tasksStageBadge: 'stage: {stage}',
  tasksDepsLine: 'Depends on: {deps}',
  tasksArtifactsLine: 'Artifacts: {artifacts}',
  tasksRejectionsBadge: 'rejections: {count}',
  tasksOwnerLine: 'Owner: {owner}',
  tasksReviewerLine: 'Reviewer: {reviewer}',
  tasksUnassigned: 'unassigned',
  tasksBranchLine: 'Branch: {branch}',
  tasksMergedBadge: 'Merged to Main',
  tasksMergeCommitLine: 'Main merge: {sha}',
  tasksApprove: 'Approve',
  tasksApproveAndMerge: 'Approve & Merge to Main',
  tasksMergeToMain: 'Merge to Main',
  tasksMerging: 'Merging...',
  tasksRequestChanges: 'Request Changes',
  tasksApprovedNote: 'Approved by Human',
  tasksChangesRequestedNote: 'Changes requested by Human',
  tasksInspectEvidenceBtn: 'Inspect Evidence / Diff',
  tasksEvidenceModalTitle: 'Verification Evidence & Diff Review',
  tasksEvidenceSummaryHeading: 'Auditor Final Summary',
  tasksEvidenceRisksHeading: 'Residual Risks & Caveats',
  tasksEvidenceChecklistHeading: 'Acceptance Criteria Checklist ({passed}/{total})',
  tasksEvidenceCommandsHeading: 'Host Objective Verification ({passed}/{total})',
  tasksEvidenceValidatorTests: 'Independent Validator Tests: {files}',
  tasksEvidenceDiffHeading: 'Git Diff ({files} files, +{ins} / -{del})',
  tasksEvidenceDiffGenericHeading: 'Git Diff',
  tasksEvidenceDiffLoading: 'Loading diff...',
  tasksEvidenceDiffEmpty: 'No Git diff available for this task.',
  tasksEvidenceDiffLargeWarn: 'Large diff ({lines} lines changed) — inspect carefully',
  tasksEvidenceBadgePass: 'Verify PASS ({passed}/{total})',
  tasksEvidenceBadgeFail: 'Verify FAIL ({passed}/{total})',
  tasksEvidenceBadgeDiff: '{files} files +{ins}/-{del}',
  tasksEvidenceBadgeChecklist: 'Checklist {passed}/{total}',
  tasksEvidenceBadgeTests: '{count} validator test(s)',
  tasksEvidenceNoEvidence: 'No Host verification evidence recorded for this task yet.',
  tasksCloseBtn: 'Close',

  // RolesPage
  rolesAvailableHeading: 'Available RolePacks (Project & Global)',
  rolesDefaultRuntime: 'default: {runtime}',
  rolesMetaSummary: 'skills: {skills} · mcp: {mcp}',
  rolesArchivedBadge: 'archived',
  rolesAssociatedMembers: 'members: {count}',
  rolesEditBtn: 'Edit',
  rolesArchiveBtn: 'Archive',
  rolesRestoreBtn: 'Restore',
  rolesDeleteBtn: 'Delete',
  rolesConfirmDeleteBtn: 'Confirm Delete',
  rolesInUseHint: 'Detach or archive associated members before archiving/deleting this role.',
  rolesPreviewBtn: 'Preview Materialization',
  rolesCreateHeading: 'Create RolePack',
  rolesEditHeading: 'Edit RolePack: {id}',
  rolesNewRoleBtn: 'New Role',
  rolesIdLabel: 'Role ID (lowercase letters, digits, - or _)',
  rolesIdAria: 'Role ID',
  rolesIdPlaceholder: 'e.g. test-member',
  rolesIdLockedHint: 'Role ID cannot be changed while editing an existing role.',
  rolesIdInvalidError: 'Role ID must use lowercase letters, digits, "-" or "_" (e.g. test-member). Put Chinese display names in role.yaml "name".',
  rolesIdMismatchError: 'role.yaml "id" must stay "{id}" (Role ID cannot be changed).',
  rolesScopeAria: 'Role scope',
  rolesScopeProjectOption: 'Current Project (.team-buddy/roles)',
  rolesScopeGlobalOption: 'Global ($DSH_HOME/team-buddy/roles)',
  rolesSaveBtn: 'Save RolePack',
  rolesCreateBtn: 'Create RolePack',
  rolesUpdateBtn: 'Save Changes',
  rolesCharterLabel: 'AGENTS.md (Charter)',
  rolesMcpLabel: 'mcp.json (Sole external MCP source; never define "team")',
  rolesSkillsSectionLabel: 'Role Skills (skills/<name>/SKILL.md)',
  rolesAddSkillBtn: '+ Add Skill',
  rolesRemoveSkillBtn: 'Remove',
  rolesSkillNamePlaceholder: 'skill name (e.g. project-guide)',
  rolesSkillLabel: 'skills/<name>/SKILL.md',
  rolesSavedMsg:
    'Saved RolePack "{id}" ({scope}, hash {hash}). Existing members using this role will show config-stale.',
  rolesArchivedMsg: 'Archived RolePack "{id}". It can no longer be selected when adding members.',
  rolesRestoredMsg: 'Restored RolePack "{id}".',
  rolesDeletedMsg: 'Deleted RolePack "{id}".',
  rolesPreviewHeading: 'Runtime Materialization Preview',
  rolesPreviewEmpty:
    'Select any RolePack on the left to inspect its generated runtime configuration (DSH Preset YAML, Codex config, Antigravity agent.md, and managed git exclude entries).',
  rolesPreviewDshPreset: 'DSH Preset YAML',
  rolesPreviewCodexConfig: 'Codex Config',
  rolesPreviewAgyAgent: 'Antigravity agent.md',
  rolesPreviewExclude: 'Managed .git/info/exclude',

  // RunsPage
  runsHeading: 'Runs ({count})',
  runsEmpty: 'No runs recorded yet.',
  runsTokens: 'tokens: {tokens}',
  runsNoPostBadge: 'no tb_post',
  runsStartedAt: '{id} · started {time}',
  runsDetailHeading: 'Run Detail',
  runsTrigger: 'Trigger: {trigger}',
  runsPostedMessages: 'Posted messages: {count}',
  runsFinalOutputHeading: 'Final Output (Private Run Transcript)',
  runsEventsHeading: 'Run Events ({count})',
  runsSelectHint: 'Select a run to inspect events and output.',

  // ApprovalsPage
  approvalsPendingHeading: 'Pending Approvals ({count})',
  approvalsDescription:
    'Unified approval queue (primarily serves Antigravity ACP permission requests in MVP; expires after 5 minutes with fail-closed deny).',
  approvalsEmpty: 'No pending approvals.',
  approvalsExpiresAt: 'expires {time}',
  approvalsAllowOnce: 'Allow Once',
  approvalsAllowAlways: 'Allow Always (Role)',
  approvalsDeny: 'Deny',
  approvalsHistoryHeading: 'Recent Decisions ({count})',

  // SettingsPage
  settingsHeading: 'Team Settings',
  settingsMaxConcurrent: 'Max Concurrent Runs',
  settingsDefaultRuntime: 'Default Runtime',
  settingsIdleRecycle: 'External Runtime Idle Recycle (minutes)',
  settingsWorktreeRoot: 'Custom Worktree Root (optional)',
  settingsWorktreeRootPlaceholder: 'Default: <project>/.team-buddy/worktrees',
  settingsWorkflowHeading: 'Team Collaboration Workflow',
  settingsHumanGateBoxHeading: 'Human Confirmation Gate',
  settingsWorkflowTemplateLabel: 'Workflow Playbook Template',
  settingsWorkflowTemplateFreeform: 'Freeform Collaboration (Default)',
  settingsWorkflowTemplateSoftware: 'Software Delivery (PRD → Arch → Dev → QA → Acceptance)',
  settingsWorkflowTemplateResearch: 'Parallel Research & Synthesis',
  settingsWorkflowTemplateTriad: 'Triad Contract (Auditor → Builder → Validator → Final Audit)',
  settingsWorkflowTemplateCustom: 'Custom',
  triadConfigBoxHeading: 'Triad Verification & Adversarial Debate Settings',
  triadVerifyCmdsLabel: 'Objective Verification Commands (one command per line; leave empty for non-code projects)',
  triadVerifyCmdsPlaceholder: 'e.g.\nnpm run build\nnpm test',
  triadDetectCmdsBtn: 'Auto-Detect Commands',
  triadRequireValidatorTestsLabel: 'Require independent Validator test files before release',
  triadMaxDebateRoundsLabel: 'Max Intra-Role Debate Rounds (Auditor & Validator tracks only; Builders disabled)',
  settingsWorkflowApplyTemplateBtn: 'Load Template',
  settingsHumanGateModeLabel: 'Human Confirmation Gate',
  settingsHumanGateMilestones: 'Key Milestones (Pause for @human at PRD / Architecture / Final Acceptance)',
  settingsHumanGateExceptions: 'End-to-End Automatic (Escalate to @human only on blockers / limit hits)',
  settingsHumanGateCustom: 'Natural-Language Rules Only (Members decide by description below)',
  settingsHumanGateDescLabel: 'Natural-Language Human Confirmation Rules (optional in any mode)',
  settingsHumanGateDescPlaceholder:
    'e.g. Always request @human confirmation before DB schema changes, external API breaking changes, or final release merge.',
  settingsMaxAutoHandoffHops: 'Max Consecutive Auto-Handoff Hops (loop guardrail)',
  settingsMaxTaskRejections: 'Max Rejections per Task Before Auto-Escalate to @human',
  settingsWorkflowContentLabel: 'Project Playbook (.team-buddy/WORKFLOW.md)',
  settingsSaveBtn: 'Save Settings',
  settingsSavedMsg: 'Settings saved.',
  settingsHealthHeading: 'Runtime Health',
  settingsProbing: 'Probing...',
  settingsReprobe: 'Re-probe',
  settingsDshHost: 'DSH Host:',
  settingsCompatible: 'compatible',
  settingsIncompatible: 'incompatible',
  settingsSqliteWal: 'SQLite WAL: {status} ({path})',
  settingsSqliteOk: 'OK',
  settingsSqliteError: 'ERROR',
  settingsMcpBridge: 'MCP Bridge: {endpoint}',
  settingsNotListening: 'not listening',
  settingsAvailable: 'available',
  settingsUnavailable: 'unavailable',
  settingsMode: 'Mode: {mode}',
} as const

export type I18nKey = keyof typeof en

export const zh: Record<I18nKey, string> = {
  // Sidebar & global
  sidebarLabel: '团队协作',
  loading: '正在加载 Team Buddy…',
  retry: '重试',
  refresh: '刷新',
  cancel: '取消',
  none: '（无）',
  empty: '（空）',
  na: '无',
  system: '系统',

  // Onboarding
  initTitle: '初始化工作区团队',
  initDescription:
    '每个 DSH 工作区对应一个独立的 Team Buddy 团队，拥有独立的成员、角色包（RolePack）和 Git Worktree。',
  teamNameLabel: '团队名称',
  defaultTeamName: '我的工作区团队',
  workspacePathLabel: '工作区路径',
  workspacePathPlaceholder: '例如：F:\\my-repo',
  workspacePathPickBtn: '点击选择工作目录文件夹…',
  workspacePathPickingBtn: '正在打开系统文件夹选择框…',
  workspacePathPickerUnsupported: '当前环境暂不支持系统文件夹选择框。',
  initSubmit: '初始化团队',

  // Header & Nav
  dshIncompatibleBanner: '当前 DSH 版本 {version} 不在支持范围内（>=0.2.2-rc.5 <0.2.3）。',
  teamLabel: '团队：',
  badgeMembers: '成员：{count}',
  badgeRunning: '运行中：{running}/{max}',
  badgeTodayTokens: '今日 Token：{tokens}',
  badgeTotalTokens: '总 Token：{tokens}',
  resumeScheduling: '恢复调度',
  stopAll: '全部停止',
  navAriaLabel: 'Team Buddy 导航',
  tabStream: '协作流',
  tabManagement: '角色与成员',
  tabWorkflow: '项目规范',
  tabMembers: '成员',
  tabTasks: '任务看板',
  tabRoles: '角色',
  tabRuns: '运行日志',
  tabApprovals: '审批队列',
  tabSettings: '设置与健康',

  // Sidebar & Multi-project navigation
  sidebarBackToDsh: '返回',
  sidebarProjectsHeading: '项目',
  sidebarToggleProjects: '展开或收起项目列表',
  sidebarToggleProjectCard: '展开或收起「{name}」的对话列表',
  sidebarNewProject: '新建项目',
  sidebarNewMember: '新建成员',
  sidebarNewChat: '+ 新建对话',
  sidebarMainChat: '项目主对话',
  deleteThreadBtn: '删除对话',
  deleteThreadAria: '删除对话 {title}',
  deleteThreadModalTitle: '删除对话',
  deleteThreadModalWarning:
    '确定要删除对话「{title}」吗？该对话中的消息将被永久删除，无法恢复。',
  deleteThreadConfirmBtn: '确认永久删除',
  memberThreadMenuAria: '成员对话操作 {handle}',
  sidebarMemberRunningAria: '{handle} 正在执行任务',
  sidebarMemberWaitingApprovalAria: '{handle} 正在等待审批',
  sidebarPendingQueueTitle: '排队中：{count} 个待执行任务桶',
  projectMenuAria: '项目操作 {name}',
  archiveMemberModalTitle: '归档成员',
  archiveMemberModalWarning:
    '确定要归档成员「@{handle}」吗？归档后该成员子对话将从左侧边栏移除展示且不再被唤醒；后续可在「角色与成员」页面中通过「重建会话」恢复该成员及其对话。',
  archiveMemberConfirmBtn: '确认归档',
  removeProjectBtn: '移除项目',
  removeProjectModalTitle: '移除项目',
  removeProjectModalNotice:
    '确定要移除项目「{name}」吗？此操作仅在插件元数据中取消对该项目工作目录的关联，不会删除工作目录中的任何文件，也不会删除该项目的成员、角色、任务与历史对话数据（后续重新添加同一工作目录即可恢复）。',
  removeProjectConfirmBtn: '确认移除',
  toggleRightSidebarBtn: '显示 / 隐藏右侧边栏',
  streamSteerCompact: '立即转向',
  composerEnterCompact: 'Enter 发送 · Shift+Enter 换行',
  sidebarNoProjects: '暂无项目，点击上方 + 新建项目并绑定工作目录。',
  sidebarCreateChatPlaceholder: '输入新对话标题…',
  sidebarCreateChatSubmit: '创建',
  newProjectModalTitle: '新建项目（绑定工作目录）',
  newProjectPickWorkspace: '快速选择 DSH 工作区',
  newProjectCustomOption: '添加工作目录路径',
  newProjectWorkflowLabel: '协作规范（初始化后可随时在「项目规范 → 协作规范」页修改）',
  specSubTabProject: '项目规范',
  specSubTabCollaboration: '协作规范',
  projectSpecHeading: '项目规范（.team-buddy/PROJECT.md）',
  projectSpecHint:
    '面向当前项目全体成员生效的通用规范与约束（例如目录结构、文档归档、代码与风格要求、语言与业务术语口径、安全与依赖红线、构建验证命令以及其他任何项目级约束），会自动同步注入给该项目的所有成员。',
  projectSpecScanBtn: '扫描当前目录重新生成',
  projectSpecScanningBtn: '正在扫描项目目录…',
  projectSpecScannedMsg: '已根据当前工作目录重新生成规范草案（扫描到 {dirs} 个目录、{files} 个文件），确认后请点击「保存项目规范」生效。',
  projectSpecSaveBtn: '保存项目规范',
  projectSpecSavedMsg: '项目规范（.team-buddy/PROJECT.md）已保存。',
  projectSpecPlaceholder:
    '编写适用于当前项目全体成员的通用规范与约束（例如目录与文档归档、代码与风格要求、默认语言、业务口径、安全红线、验证命令等，不限于上述类别）…',
  workflowPageSaveProjectBtn: '保存协作规范',
  workflowPageSavedMsg: '协作规范已保存。',
  workflowEditBtn: '编辑',
  workflowGlobalTemplatesHeading: '全局协作规范模板库',
  workflowGlobalTemplatesHint: '自定义保存的规范模板全局可见，所有项目均可直接选用。',
  workflowBuiltinBadge: '内置',
  workflowCustomGlobalBadge: '全局自定义',
  workflowSaveTemplateHeading: '将当前规范另存为全局模板',
  workflowTemplateNameLabel: '模板名称',
  workflowTemplateNamePlaceholder: '例如：移动端敏捷研发协作流',
  workflowTemplateDescLabel: '模板说明（可选）',
  workflowTemplateDescPlaceholder: '简述适用场景与阶段流转，方便其他项目选用',
  workflowSaveTemplateBtn: '保存为全局模板',
  workflowTemplateSavedMsg: '已保存全局协作模板「{name}」，其他项目现已可见并可直接选用。',
  workflowTemplateDeletedMsg: '已删除全局协作模板「{name}」。',
  workflowApplyToProjectBtn: '应用到当前项目',
  workflowDeleteTemplateBtn: '删除',
  workflowConfirmDeleteTemplateBtn: '确认删除',
  workflowNoProjects: '请先新建并初始化项目，再配置其团队协作规范。',
  createMemberModalTitle: '添加团队成员',
  memberScopeLabel: '成员归属',
  memberScopeProject: '项目成员',
  memberScopeGlobal: '全局成员（所有项目通用）',
  memberProjectLabel: '所属项目',
  memberHandleLabel: '成员代号（不可重复，同时作为对话名称）',
  memberRoleLabel: '角色',
  memberHarnessLabel: 'Harness / 运行时',
  memberDisplayNameLabel: '显示名称（可选）',
  memberDisplayNamePlaceholder: '留空则默认使用成员代号',
  memberModelOverrideLabel: '模型覆盖（可选）',
  memberModelOverridePlaceholder: '留空则跟随角色包 / Harness 默认模型',
  memberModelOverrideRoleDefault: '跟随角色包默认模型（{model}）',
  memberModelSearchPlaceholder: '搜索模型，或输入自定义模型 ID…',
  memberModelRefreshBtn: '刷新',
  memberModelRefreshingBtn: '刷新中…',
  memberModelLoading: '正在获取 {runtime} 可用模型列表…',
  memberModelEmpty: '未获取到 {runtime} 的模型列表，可在上方输入自定义模型 ID 或保持默认。',
  memberModelFetchError: '获取 {runtime} 模型列表失败：{error}（仍可在上方输入自定义模型 ID）。',
  memberModelUseCustom: '使用自定义模型：「{model}」',
  memberModelDefaultBadge: '默认',
  memberDuplicateHandleError: '成员代号「@{handle}」已存在，不能重复。',
  memberReservedHandleError: '代号「@{handle}」为人类用户保留名称，请更换。',
  memberCreateAndChatBtn: '创建成员',
  memberGlobalBadge: '全局',
  memberProjectBadge: '项目',
  allProjectsOption: '全部项目',
  projectFilterLabel: '项目：',
  projectCountSummary: '共 {projects} 个项目',
  openRightSidebarHint: '可直接使用右上角 DSH 按钮打开该项目的右侧边栏（文件树 / Git / 终端）',
  nativeRightSidebarActive: '已关联 DSH 右侧边栏到当前项目目录',

  // Human member & @user mentions
  humanMemberLabel: '用户（我）',
  humanMentionBadge: '@用户 · 待确认',
  mentionPopupHeading: '提及团队成员或 @用户',
  composerEnterHint: 'Enter 发送 · Shift+Enter 换行 · 输入 @ 唤醒成员',
  convertToConfirmTask: '转为待确认任务',
  taskStartWork: '开始处理',
  taskSubmitReview: '提交确认',
  taskMarkDone: '标记完成',
  taskNeedsHumanConfirm: '待用户确认',

  // Runtime / Enum display names
  runtimeDsh: 'DSH 原生',
  runtimeCodex: 'Codex CLI',
  runtimeAntigravity: 'Antigravity ACP',
  scopeProject: '项目级',
  scopeGlobal: '全局',
  threadKindMain: '主对话',
  threadKindDiscussion: '讨论',
  threadKindDm: '私聊',
  threadKindTask: '任务',
  memberStateProvisioning: '初始化中',
  memberStateIdle: '空闲',
  memberStateRunning: '运行中',
  memberStateWaitingApproval: '等待审批',
  memberStatePaused: '已暂停',
  memberStateError: '异常',
  memberStateArchived: '已归档',
  runStatusQueued: '排队中',
  runStatusStarting: '启动中',
  runStatusRunning: '运行中',
  runStatusSettling: '收尾中',
  runStatusCompleted: '已完成',
  runStatusFailed: '失败',
  runStatusCancelled: '已取消',
  approvalStatePending: '待审批',
  approvalStateApprovedOnce: '单次允许',
  approvalStateApprovedAlways: '角色永久允许',
  approvalStateDenied: '已拒绝',
  approvalStateTimedOut: '已超时',

  // StreamPage
  streamThreadLabel: '话题：',
  streamEmptyMessages: '当前话题还没有消息。可使用 @成员名 提及并唤醒对应队友。',
  streamEmptyDmMessages: '与 {target} 的独立对话还没有消息，直接发送即可开始对话。',
  streamHumanAuthor: '人类',
  streamComposerAria: '消息输入框',
  streamComposerPlaceholder: '输入消息……使用 @成员名 可精准唤醒对应队友',
  streamDmComposerPlaceholder: '直接向 {target} 发送消息……',
  streamSteerLabel: '成员运行中时立即转向（Steer）',
  streamSending: '发送中…',
  streamSend: '发送',
  streamMembersHeading: '团队成员（{count}）',
  streamNoMembers: '还没有成员，请先在「成员」页添加。',
  streamPendingApprovalsHeading: '待审批（{count}）',
  streamNoPendingApprovals: '暂无待审批项。',

  // MembersPage
  membersListHeading: '团队成员',
  membersAddHeading: '添加团队成员',
  membersHandleAria: '成员代号',
  membersHandlePlaceholder: '成员代号（如 coder-1）',
  membersDisplayNameAria: '显示名称',
  membersModelOverrideAria: '模型覆盖',
  membersRolePackAria: '角色包',
  membersNoAvailableRoles: '暂无可选的未归档角色包',
  rolesSearchPlaceholder: '搜索角色名称或 ID...',
  rolesNoMatches: '未找到匹配角色',
  membersRuntimeAria: '运行时',
  membersCreating: '创建中…',
  membersAddBtn: '添加成员',
  membersEmpty: '暂未创建任何成员。',
  membersConfigStale: '配置待刷新',
  membersWaitingDirLock: '排队等待目录锁（{holders}）',
  membersPendingQueue: '排队中: {count}',
  membersTodayTokens: '今日：{tokens} tokens',
  membersTotalTokens: '总计：{tokens} tokens',
  membersOpenNativeSession: '打开原生会话',
  membersPause: '暂停',
  membersResume: '恢复',
  membersRebuildSession: '重建会话',
  membersRenameBtn: '重命名',
  membersDeleteBtn: '删除',
  membersRenameModalTitle: '重命名成员',
  membersRenameSaveBtn: '保存',
  membersDeleteModalTitle: '删除成员',
  membersDeleteModalWarning:
    '确定要删除成员「@{handle}」吗？该成员及其专属对话中的所有消息将被永久删除，无法恢复。',
  membersDeleteConfirmBtn: '确认永久删除',
  membersArchive: '归档',
  membersDetailHeading: '@{handle} 详情',
  membersDetailDisplayName: '显示名称：{name}',
  membersDetailModel: '模型覆盖：{model}',
  membersDetailRuntime: '运行时：{runtime}',
  membersDetailRole: '角色：{roleId} [{scope}]',
  membersDetailWorktree: 'Worktree 路径：{path}',
  membersDetailBranch: '分支：{branch}',
  membersDetailTodayTokens: '今日 Token：{tokens}',
  membersDetailTotalTokens: '总 Token：{tokens}',
  membersDetailError: '错误：{message}',
  membersRecentRunsHeading: '最近运行（{count}）',
  membersSelectHint: '选择一名成员以查看详情。',

  // TasksPage
  tasksCreateHeading: '创建任务',
  tasksProjectLabel: '所属项目',
  tasksTitleAria: '任务标题',
  tasksTitlePlaceholder: '请输入简明清晰的任务标题',
  tasksOwnerAria: '任务负责人',
  tasksOwnerOptional: '负责人（可选）',
  tasksReviewerAria: '任务评审人',
  tasksReviewerOptional: '评审人（可选）',
  tasksDescAria: '任务说明',
  tasksDescPlaceholder: '请输入任务背景、需求细节与实现说明（支持多行与 Markdown）...',
  tasksAcceptanceAria: '验收标准',
  tasksAcceptancePlaceholder: '请输入可验证的验收标准、测试要点或交付物要求...',
  tasksCreateBtn: '创建任务',
  tasksCreatingBtn: '创建中...',
  tasksSameOwnerReviewerError: '评审人不能与负责人相同（Agent 不能验收自己的任务）。',
  tasksColOpen: '待处理',
  tasksColInProgress: '进行中',
  tasksColReview: '待验收',
  tasksColDone: '已完成',
  tasksBlockedBadge: '阻塞',
  tasksReviewMergeBadge: '产物审核与合并',
  tasksStageBadge: '阶段：{stage}',
  tasksDepsLine: '前置依赖：{deps}',
  tasksArtifactsLine: '交付产物：{artifacts}',
  tasksRejectionsBadge: '打回 {count} 次',
  tasksOwnerLine: '负责人：{owner}',
  tasksReviewerLine: '评审人：{reviewer}',
  tasksUnassigned: '未指派',
  tasksBranchLine: '分支：{branch}',
  tasksMergedBadge: '已合入主分支',
  tasksMergeCommitLine: '主分支合并提交：{sha}',
  tasksApprove: '验收通过',
  tasksApproveAndMerge: '通过并合并到主分支',
  tasksMergeToMain: '合并到主分支',
  tasksMerging: '合并中…',
  tasksRequestChanges: '打回修改',
  tasksApprovedNote: '已由人类验收通过',
  tasksChangesRequestedNote: '人类要求修改',
  tasksInspectEvidenceBtn: '查看审核证据 / Diff',
  tasksEvidenceModalTitle: '审核证据与代码差异',
  tasksEvidenceSummaryHeading: '审核者终审摘要',
  tasksEvidenceRisksHeading: '遗留风险与注意事项',
  tasksEvidenceChecklistHeading: '验收标准清单（{passed}/{total}）',
  tasksEvidenceCommandsHeading: '宿主客观验证记录（{passed}/{total}）',
  tasksEvidenceValidatorTests: '验证者独立测试文件：{files}',
  tasksEvidenceDiffHeading: 'Git 变更差异（{files} 个文件，+{ins} / -{del}）',
  tasksEvidenceDiffGenericHeading: 'Git 变更差异',
  tasksEvidenceDiffLoading: '正在加载代码差异…',
  tasksEvidenceDiffEmpty: '当前任务没有可展示的 Git 差异。',
  tasksEvidenceDiffLargeWarn: '变更较大（共改动 {lines} 行），请重点审视',
  tasksEvidenceBadgePass: '校验通过 ({passed}/{total})',
  tasksEvidenceBadgeFail: '校验失败 ({passed}/{total})',
  tasksEvidenceBadgeDiff: '{files} 文件 +{ins}/-{del}',
  tasksEvidenceBadgeChecklist: '清单 {passed}/{total}',
  tasksEvidenceBadgeTests: '{count} 个独立测试',
  tasksEvidenceNoEvidence: '该任务尚未记录宿主验证证据。',
  tasksCloseBtn: '关闭',

  // RolesPage
  rolesAvailableHeading: '可用角色包（项目级与全局）',
  rolesDefaultRuntime: '默认：{runtime}',
  rolesMetaSummary: 'Skills：{skills} · MCP：{mcp}',
  rolesArchivedBadge: '已归档',
  rolesAssociatedMembers: '关联成员：{count}',
  rolesEditBtn: '编辑',
  rolesArchiveBtn: '归档',
  rolesRestoreBtn: '恢复',
  rolesDeleteBtn: '删除',
  rolesConfirmDeleteBtn: '确认删除',
  rolesInUseHint: '当前有未归档成员关联该角色，暂不允许归档或删除。',
  rolesPreviewBtn: '预览三端映射',
  rolesCreateHeading: '新建角色包',
  rolesEditHeading: '编辑角色包：{id}',
  rolesNewRoleBtn: '新建角色',
  rolesIdLabel: '角色 ID（仅小写英文、数字、- 或 _）',
  rolesIdAria: '角色 ID',
  rolesIdPlaceholder: '例如：test-member',
  rolesIdLockedHint: '编辑已有角色时不可更改角色 ID（中文名称请写在 role.yaml 的 name 字段）。',
  rolesIdInvalidError: '角色 ID 仅支持小写英文、数字、- 或 _（如 test-member）；中文显示名请填写在 role.yaml 的 name 字段中。',
  rolesIdMismatchError: '编辑模式下 role.yaml 中的 id 必须保持为「{id}」，不允许修改角色 ID。',
  rolesScopeAria: '角色作用域',
  rolesScopeProjectOption: '当前项目（.team-buddy/roles）',
  rolesScopeGlobalOption: '全局（$DSH_HOME/team-buddy/roles）',
  rolesSaveBtn: '保存角色包',
  rolesCreateBtn: '创建角色包',
  rolesUpdateBtn: '保存修改',
  rolesCharterLabel: 'AGENTS.md（角色宪章）',
  rolesMcpLabel: 'mcp.json（唯一外部 MCP 定义，禁止声明 "team"）',
  rolesSkillsSectionLabel: '角色专属 Skills（skills/<name>/SKILL.md）',
  rolesAddSkillBtn: '+ 添加 Skill',
  rolesRemoveSkillBtn: '移除',
  rolesSkillNamePlaceholder: 'Skill 名称（如 project-guide）',
  rolesSkillLabel: 'skills/<name>/SKILL.md',
  rolesSavedMsg: '已保存角色包「{id}」（{scope}，哈希 {hash}）。使用该角色的现有成员将标记为配置待刷新。',
  rolesArchivedMsg: '已归档角色包「{id}」，成员创建列表中将不再显示该角色。',
  rolesRestoredMsg: '已恢复角色包「{id}」。',
  rolesDeletedMsg: '已删除角色包「{id}」。',
  rolesPreviewHeading: '运行时映射预览',
  rolesPreviewEmpty:
    '点击左侧任意角色包，查看生成的各运行时映射配置（DSH Preset YAML、Codex 配置、Antigravity agent.md 以及受管 .git/info/exclude 规则）。',
  rolesPreviewDshPreset: 'DSH Preset YAML',
  rolesPreviewCodexConfig: 'Codex 配置',
  rolesPreviewAgyAgent: 'Antigravity agent.md',
  rolesPreviewExclude: '受管 .git/info/exclude',

  // RunsPage
  runsHeading: '运行记录（{count}）',
  runsEmpty: '暂无运行记录。',
  runsTokens: 'tokens：{tokens}',
  runsNoPostBadge: '未发 tb_post',
  runsStartedAt: '{id} · 开始于 {time}',
  runsDetailHeading: '运行详情',
  runsTrigger: '触发源：{trigger}',
  runsPostedMessages: '已发布消息数：{count}',
  runsFinalOutputHeading: '最终输出（私有运行记录）',
  runsEventsHeading: '运行事件（{count}）',
  runsSelectHint: '选择一条运行记录以查看事件和输出。',

  // ApprovalsPage
  approvalsPendingHeading: '待审批（{count}）',
  approvalsDescription: '统一权限审批队列（MVP 阶段主要承接 Antigravity ACP 权限请求；超时 5 分钟自动 fail-closed 拒绝）。',
  approvalsEmpty: '暂无待审批请求。',
  approvalsExpiresAt: '过期时间 {time}',
  approvalsAllowOnce: '本次允许',
  approvalsAllowAlways: '总是允许（该角色）',
  approvalsDeny: '拒绝',
  approvalsHistoryHeading: '最近审批记录（{count}）',

  // SettingsPage
  settingsHeading: '团队设置',
  settingsMaxConcurrent: '最大并发运行数',
  settingsDefaultRuntime: '默认运行时',
  settingsIdleRecycle: '外部运行时空闲回收时间（分钟）',
  settingsWorktreeRoot: '自定义 Worktree 根目录（可选）',
  settingsWorktreeRootPlaceholder: '默认：<项目目录>/.team-buddy/worktrees',
  settingsWorkflowHeading: '团队协作规范',
  settingsHumanGateBoxHeading: '人工确认闸门',
  settingsWorkflowTemplateLabel: '协作规范模板',
  settingsWorkflowTemplateFreeform: '自由协作（默认）',
  settingsWorkflowTemplateSoftware: '软件研发标准流（需求 → 架构 → 开发 → 测试 → 验收）',
  settingsWorkflowTemplateResearch: '并行研究与汇总流',
  settingsWorkflowTemplateTriad: '三元契约协作（审核者 → 构建者 → 验证者 → 终审）',
  settingsWorkflowTemplateCustom: '自定义',
  triadConfigBoxHeading: '三元验证与同角色对抗配置',
  triadVerifyCmdsLabel: '客观验证命令（每行一条；非代码项目可留空）',
  triadVerifyCmdsPlaceholder: '例如：\nnpm run build\nnpm test',
  triadDetectCmdsBtn: '自动检测命令',
  triadRequireValidatorTestsLabel: '放行前必须由验证者编写独立测试文件',
  triadMaxDebateRoundsLabel: '最大同角色对抗轮次（仅审核者与验证者启用，构建者禁用）',
  settingsWorkflowApplyTemplateBtn: '载入模板',
  settingsHumanGateModeLabel: '人工确认节点策略（Human Gate）',
  settingsHumanGateMilestones: '关键里程碑人工确认（PRD / 架构设计 / 最终验收前停下等 @用户 确认）',
  settingsHumanGateExceptions: '端到端自动推进（仅阻塞、歧义或超限时找 @用户）',
  settingsHumanGateCustom: '完全按下方自然语言规则由成员自主判断',
  settingsHumanGateDescLabel: '自然语言人工确认规则（任意模式下均可补充说明，由各成员自行判断是否发起确认任务）',
  settingsHumanGateDescPlaceholder:
    '例如：涉及数据库表结构变更、对外 API 协议改动、第三方付费调用以及最终合并发布前，必须先发起人工确认任务；其余实现细节由团队自行决策。',
  settingsMaxAutoHandoffHops: '最大连续自动交接跳数（防死循环护栏）',
  settingsMaxTaskRejections: '单任务最大打回次数（超限自动阻塞并升级 @用户 裁决）',
  settingsWorkflowContentLabel: '项目协作手册（.team-buddy/WORKFLOW.md）',
  settingsSaveBtn: '保存设置',
  settingsSavedMsg: '设置已保存。',
  settingsHealthHeading: '运行时健康状态',
  settingsProbing: '检测中…',
  settingsReprobe: '重新检测',
  settingsDshHost: 'DSH 宿主：',
  settingsCompatible: '兼容',
  settingsIncompatible: '不兼容',
  settingsSqliteWal: 'SQLite WAL：{status}（{path}）',
  settingsSqliteOk: '正常',
  settingsSqliteError: '异常',
  settingsMcpBridge: 'MCP Bridge：{endpoint}',
  settingsNotListening: '未监听',
  settingsAvailable: '可用',
  settingsUnavailable: '不可用',
  settingsMode: '模式：{mode}',
}

export const DICTIONARIES: Record<UiLanguage, Record<I18nKey, string>> = { zh, en }

export type TranslateFn = (key: I18nKey, params?: Record<string, string | number>) => string

export function createTranslator(lang: UiLanguage): TranslateFn {
  const dict = DICTIONARIES[lang] ?? en
  return (key, params) => {
    const template = dict[key] ?? en[key] ?? key
    if (!params) return template
    return template.replace(/\{(\w+)\}/g, (_match, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`,
    )
  }
}

export interface I18nContextValue {
  readonly lang: UiLanguage
  readonly t: TranslateFn
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  t: createTranslator('en'),
})

export function I18nProvider({
  lang,
  children,
}: {
  readonly lang: UiLanguage
  readonly children?: React.ReactNode
}): React.ReactElement {
  const value = React.useMemo<I18nContextValue>(() => ({ lang, t: createTranslator(lang) }), [lang])
  return React.createElement(I18nContext.Provider, { value }, children)
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}

export function formatRuntime(t: TranslateFn, runtime: RuntimeKind): string {
  if (runtime === 'dsh') return t('runtimeDsh')
  if (runtime === 'codex') return t('runtimeCodex')
  return t('runtimeAntigravity')
}

export function formatScope(t: TranslateFn, scope: RoleScope): string {
  return scope === 'project' ? t('scopeProject') : t('scopeGlobal')
}

export function formatThreadKind(t: TranslateFn, kind: ThreadKind): string {
  if (kind === 'main') return t('threadKindMain')
  if (kind === 'discussion') return t('threadKindDiscussion')
  if (kind === 'dm') return t('threadKindDm')
  return t('threadKindTask')
}

export function formatMemberState(t: TranslateFn, state: MemberState): string {
  switch (state) {
    case 'provisioning':
      return t('memberStateProvisioning')
    case 'idle':
      return t('memberStateIdle')
    case 'running':
      return t('memberStateRunning')
    case 'waiting_approval':
      return t('memberStateWaitingApproval')
    case 'paused':
      return t('memberStatePaused')
    case 'error':
      return t('memberStateError')
    case 'archived':
      return t('memberStateArchived')
  }
}

export function formatRunStatus(t: TranslateFn, status: RunStatus): string {
  switch (status) {
    case 'queued':
      return t('runStatusQueued')
    case 'starting':
      return t('runStatusStarting')
    case 'running':
      return t('runStatusRunning')
    case 'settling':
      return t('runStatusSettling')
    case 'completed':
      return t('runStatusCompleted')
    case 'failed':
      return t('runStatusFailed')
    case 'cancelled':
      return t('runStatusCancelled')
  }
}

export function formatApprovalState(t: TranslateFn, state: ApprovalState): string {
  switch (state) {
    case 'pending':
      return t('approvalStatePending')
    case 'approved_once':
      return t('approvalStateApprovedOnce')
    case 'approved_always':
      return t('approvalStateApprovedAlways')
    case 'denied':
      return t('approvalStateDenied')
    case 'timed_out':
      return t('approvalStateTimedOut')
  }
}
