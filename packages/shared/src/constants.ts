/** Core protocol constants, tool names, and default policies for DSH Team Buddy. */

export const PLUGIN_PACKAGE_NAME = '@dsh-team-buddy/dsh-team-buddy'
export const PLUGIN_VERSION = '0.1.0'
export const DSH_COMPAT_RANGE = '>=0.2.2-rc.5 <0.2.3'
export const LEDGER_SCHEMA_VERSION = 1
export const LEDGER_RULES_VERSION = 1
export const HUMAN_ACTOR_ID = 'human'
export const HUMAN_MENTION_ALIASES: ReadonlySet<string> = new Set(['human', 'user', '用户'])

export const TB_TOOL_NAMES = Object.freeze([
  'tb_context',
  'tb_inbox',
  'tb_post',
  'tb_reply',
  'tb_dm',
  'tb_task_list',
  'tb_task_create',
  'tb_task_claim',
  'tb_task_update',
  'tb_handoff',
  'tb_status',
  'tb_memory_read',
  'tb_memory_write',
  'tb_team_summary',
  'tb_queue_claim',
  'tb_verify_run',
  'tb_blackboard_post',
] as const)

/**
 * Cooperative file-lease tools mounted ONLY for members working in a shared physical directory
 * (non-Git or `shared` mode). Independent Git worktree members never mount these tools.
 */
export const TB_SHARED_DIR_TOOL_NAMES = Object.freeze([
  'tb_file_lock',
  'tb_file_unlock',
] as const)

export const TB_ALL_TOOL_NAMES = Object.freeze([
  ...TB_TOOL_NAMES,
  ...TB_SHARED_DIR_TOOL_NAMES,
] as const)

export type TbToolName = (typeof TB_ALL_TOOL_NAMES)[number]

/**
 * Tools registered unconditionally on the Host plane by DSH 0.2.2-rc.5's built-in
 * `@deepseek-ai/dsh-tool-agent-team` or competing team bundles.
 * Must always be excluded from Team Buddy DSH member sessions.
 */
export const DSH_CONFLICTING_TEAM_TOOLS: ReadonlySet<string> = new Set([
  'team_task_create',
  'team_task_get',
  'team_task_list',
  'team_task_update',
  'spawn_teammate',
  'send_message',
  'list_agents',
  'wait_agent',
  'interrupt_agent',
  'team_inbox',
  'team_thread',
  'team_attention',
  'team_message',
  'team_dm',
  'team_task',
  'team_view',
  'team_subscription',
  'team_reminder',
  'team_worker',
])

export const DSH_FS_READ_TOOLS = Object.freeze(['read', 'read_image', 'glob', 'grep', 'list_dir', 'working_directory'] as const)
export const DSH_FS_WRITE_TOOLS = Object.freeze(['edit', 'write'] as const)
export const DSH_SHELL_TOOLS = Object.freeze(['pwsh', 'bash'] as const)
export const DSH_WEB_TOOLS = Object.freeze(['web_search', 'web_fetch'] as const)
export const DSH_SKILL_TOOLS = Object.freeze(['skill'] as const)

export const RESERVED_MCP_TEAM_NAME = 'team'

export const MANAGED_EXCLUDE_START = '# team-buddy managed start'
export const MANAGED_EXCLUDE_END = '# team-buddy managed end'

export const DEFAULT_TEAM_SETTINGS = Object.freeze({
  maxConcurrentRuns: 4,
  defaultRuntime: 'dsh' as const,
  idleDisposeMs: 30 * 60 * 1000,
  approvalTimeoutMs: 10 * 60 * 1000,
  maxConsecutiveFailures: 3,
  defaultMaxTurnsPerRun: 12,
  defaultMaxTokensPerDay: 10_000_000,
  logRetentionDays: 14,
  worktreeRoot: '',
  sharedDirLockMode: 'parallel' as const,
  emergencyStopped: false,
  workMode: 'code' as const,
  workflowTemplate: 'freeform' as const,
  humanGateMode: 'milestones' as const,
  humanGateDescription: '',
  maxAutoHandoffHops: 8,
  maxTaskRejections: 3,
  workflowContent: '',
  verificationCommands: [] as readonly string[],
  requireValidatorTests: false,
  maxDebateRounds: 2,
})

export const VALID_MEMBER_TRANSITIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  provisioning: ['idle', 'error', 'archived'],
  idle: ['running', 'paused', 'error', 'archived'],
  running: ['idle', 'waiting_approval', 'error', 'paused', 'archived'],
  waiting_approval: ['running', 'idle', 'error', 'paused', 'archived'],
  paused: ['idle', 'archived'],
  error: ['idle', 'paused', 'archived'],
  archived: ['idle'],
})

export const VALID_TASK_TRANSITIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  open: ['in_progress', 'blocked', 'done'],
  in_progress: ['paused', 'review', 'blocked', 'open', 'done'],
  paused: ['in_progress', 'open', 'done'],
  blocked: ['open', 'in_progress'],
  review: ['done', 'in_progress', 'blocked'],
  done: ['open'],
})
