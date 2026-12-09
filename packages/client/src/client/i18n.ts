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
  initSubmit: 'Initialize Team',

  // Header & Nav
  dshIncompatibleBanner: 'DSH version {version} is outside supported range (>=0.2.2-rc.5 <0.2.3).',
  teamLabel: 'Team:',
  badgeMembers: 'Members: {count}',
  badgeRunning: 'Running: {running}/{max}',
  badgeTodayTokens: 'Today Tokens: {tokens}',
  resumeScheduling: 'Resume Scheduling',
  stopAll: 'Stop All',
  navAriaLabel: 'Team Buddy navigation',
  tabStream: 'Stream',
  tabManagement: 'Roles & Members',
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
  toggleRightSidebarBtn: 'Toggle Right Sidebar',
  streamSteerCompact: 'Steer',
  composerEnterCompact: 'Enter send · Shift+Enter newline',
  sidebarNoProjects: 'No projects yet. Create a project from any working directory.',
  sidebarCreateChatPlaceholder: 'Conversation title...',
  sidebarCreateChatSubmit: 'Create',
  newProjectModalTitle: 'New Project (Working Directory)',
  newProjectPickWorkspace: 'Pick DSH Workspace (optional)',
  newProjectCustomOption: 'Custom directory path...',
  createMemberModalTitle: 'New Team Member',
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
  streamHumanAuthor: 'Human',
  streamComposerAria: 'Message composer',
  streamComposerPlaceholder: 'Write a message... use @handle to wake a specific teammate',
  streamSteerLabel: 'Steer immediately if running',
  streamSending: 'Sending...',
  streamSend: 'Send',
  streamMembersHeading: 'Members ({count})',
  streamNoMembers: 'No members yet. Add one in the Members tab.',
  streamPendingApprovalsHeading: 'Pending Approvals ({count})',
  streamNoPendingApprovals: 'None pending.',

  // MembersPage
  membersAddHeading: 'Add Team Member',
  membersHandleAria: 'Member handle',
  membersHandlePlaceholder: 'handle (e.g. coder-1)',
  membersDisplayNameAria: 'Display Name',
  membersModelOverrideAria: 'Model Override',
  membersRolePackAria: 'RolePack',
  membersNoAvailableRoles: 'No active RolePacks available',
  membersRuntimeAria: 'Runtime',
  membersCreating: 'Creating...',
  membersAddBtn: 'Add Member',
  membersEmpty: 'No members created yet.',
  membersConfigStale: 'config-stale',
  membersTodayTokens: 'Today: {tokens} tokens',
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
  membersDetailError: 'Error: {message}',
  membersRecentRunsHeading: 'Recent Runs ({count})',
  membersSelectHint: 'Select a member to inspect details.',

  // TasksPage
  tasksCreateHeading: 'Create Task',
  tasksTitleAria: 'Task title',
  tasksTitlePlaceholder: 'Task title',
  tasksOwnerAria: 'Task owner',
  tasksOwnerOptional: 'Owner (optional)',
  tasksReviewerAria: 'Task reviewer',
  tasksReviewerOptional: 'Reviewer (optional)',
  tasksDescAria: 'Task description',
  tasksDescPlaceholder: 'Description',
  tasksAcceptanceAria: 'Acceptance criteria',
  tasksAcceptancePlaceholder: 'Acceptance criteria',
  tasksCreateBtn: 'Create Task',
  tasksSameOwnerReviewerError: 'Reviewer must be different from Owner (agents cannot review their own tasks).',
  tasksColOpen: 'Open',
  tasksColInProgress: 'In Progress',
  tasksColReview: 'Review',
  tasksColDone: 'Done',
  tasksBlockedBadge: 'blocked',
  tasksOwnerLine: 'Owner: {owner}',
  tasksReviewerLine: 'Reviewer: {reviewer}',
  tasksUnassigned: 'unassigned',
  tasksBranchLine: 'Branch: {branch}',
  tasksApprove: 'Approve',
  tasksRequestChanges: 'Request Changes',
  tasksApprovedNote: 'Approved by Human',
  tasksChangesRequestedNote: 'Changes requested by Human',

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
  rolesSkillsSectionLabel: 'Role Skills (.agents/skills/<name>/SKILL.md)',
  rolesAddSkillBtn: '+ Add Skill',
  rolesRemoveSkillBtn: 'Remove',
  rolesSkillNamePlaceholder: 'skill name (e.g. project-guide)',
  rolesSkillLabel: '.agents/skills/<name>/SKILL.md',
  rolesSavedMsg:
    'Saved RolePack "{id}" ({scope}, hash {hash}). Existing members using this role will show config-stale.',
  rolesArchivedMsg: 'Archived RolePack "{id}". It can no longer be selected when adding members.',
  rolesRestoredMsg: 'Restored RolePack "{id}".',
  rolesDeletedMsg: 'Deleted RolePack "{id}".',
  rolesPreviewHeading: '3-Runtime Materialization Preview',
  rolesPreviewEmpty:
    'Click "Preview Materialization" on any RolePack to inspect DSH Preset YAML, Codex config, Antigravity agent.md, and managed git exclude entries.',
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
  settingsWorktreeRootPlaceholder: 'Default: $DSH_HOME/team-buddy/worktrees',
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
  initSubmit: '初始化团队',

  // Header & Nav
  dshIncompatibleBanner: '当前 DSH 版本 {version} 不在支持范围内（>=0.2.2-rc.5 <0.2.3）。',
  teamLabel: '团队：',
  badgeMembers: '成员：{count}',
  badgeRunning: '运行中：{running}/{max}',
  badgeTodayTokens: '今日 Token：{tokens}',
  resumeScheduling: '恢复调度',
  stopAll: '全部停止',
  navAriaLabel: 'Team Buddy 导航',
  tabStream: '协作流',
  tabManagement: '角色与成员',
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
  toggleRightSidebarBtn: '显示 / 隐藏右侧边栏',
  streamSteerCompact: '立即转向',
  composerEnterCompact: 'Enter 发送 · Shift+Enter 换行',
  sidebarNoProjects: '暂无项目，点击上方 + 新建项目并绑定工作目录。',
  sidebarCreateChatPlaceholder: '输入新对话标题…',
  sidebarCreateChatSubmit: '创建',
  newProjectModalTitle: '新建项目（绑定工作目录）',
  newProjectPickWorkspace: '快速选择 DSH 工作区（可选）',
  newProjectCustomOption: '手动输入工作目录路径…',
  createMemberModalTitle: '新建成员',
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
  streamHumanAuthor: '人类',
  streamComposerAria: '消息输入框',
  streamComposerPlaceholder: '输入消息……使用 @成员名 可精准唤醒对应队友',
  streamSteerLabel: '成员运行中时立即转向（Steer）',
  streamSending: '发送中…',
  streamSend: '发送',
  streamMembersHeading: '团队成员（{count}）',
  streamNoMembers: '还没有成员，请先在「成员」页添加。',
  streamPendingApprovalsHeading: '待审批（{count}）',
  streamNoPendingApprovals: '暂无待审批项。',

  // MembersPage
  membersAddHeading: '添加团队成员',
  membersHandleAria: '成员代号',
  membersHandlePlaceholder: '成员代号（如 coder-1）',
  membersDisplayNameAria: '显示名称',
  membersModelOverrideAria: '模型覆盖',
  membersRolePackAria: '角色包',
  membersNoAvailableRoles: '暂无可选的未归档角色包',
  membersRuntimeAria: '运行时',
  membersCreating: '创建中…',
  membersAddBtn: '添加成员',
  membersEmpty: '暂未创建任何成员。',
  membersConfigStale: '配置待刷新',
  membersTodayTokens: '今日：{tokens} tokens',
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
  membersDetailError: '错误：{message}',
  membersRecentRunsHeading: '最近运行（{count}）',
  membersSelectHint: '选择一名成员以查看详情。',

  // TasksPage
  tasksCreateHeading: '创建任务',
  tasksTitleAria: '任务标题',
  tasksTitlePlaceholder: '任务标题',
  tasksOwnerAria: '任务负责人',
  tasksOwnerOptional: '负责人（可选）',
  tasksReviewerAria: '任务评审人',
  tasksReviewerOptional: '评审人（可选）',
  tasksDescAria: '任务说明',
  tasksDescPlaceholder: '任务说明',
  tasksAcceptanceAria: '验收标准',
  tasksAcceptancePlaceholder: '验收标准',
  tasksCreateBtn: '创建任务',
  tasksSameOwnerReviewerError: '评审人不能与负责人相同（Agent 不能验收自己的任务）。',
  tasksColOpen: '待处理',
  tasksColInProgress: '进行中',
  tasksColReview: '待验收',
  tasksColDone: '已完成',
  tasksBlockedBadge: '阻塞',
  tasksOwnerLine: '负责人：{owner}',
  tasksReviewerLine: '评审人：{reviewer}',
  tasksUnassigned: '未指派',
  tasksBranchLine: '分支：{branch}',
  tasksApprove: '验收通过',
  tasksRequestChanges: '打回修改',
  tasksApprovedNote: '已由人类验收通过',
  tasksChangesRequestedNote: '人类要求修改',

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
  rolesSkillsSectionLabel: '角色专属 Skills（.agents/skills/<name>/SKILL.md）',
  rolesAddSkillBtn: '+ 添加 Skill',
  rolesRemoveSkillBtn: '移除',
  rolesSkillNamePlaceholder: 'Skill 名称（如 project-guide）',
  rolesSkillLabel: '.agents/skills/<name>/SKILL.md',
  rolesSavedMsg: '已保存角色包「{id}」（{scope}，哈希 {hash}）。使用该角色的现有成员将标记为配置待刷新。',
  rolesArchivedMsg: '已归档角色包「{id}」，成员创建列表中将不再显示该角色。',
  rolesRestoredMsg: '已恢复角色包「{id}」。',
  rolesDeletedMsg: '已删除角色包「{id}」。',
  rolesPreviewHeading: '三运行时映射预览',
  rolesPreviewEmpty:
    '点击任意角色包的「预览三端映射」，查看生成的 DSH Preset YAML、Codex 配置、Antigravity agent.md 以及受管 .git/info/exclude 规则。',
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
  settingsWorktreeRootPlaceholder: '默认：$DSH_HOME/team-buddy/worktrees',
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
