/** Core protocol constants, tool names, and default policies for DSH Team Craft. */

export const PLUGIN_PACKAGE_NAME = '@magic-agents/dsh-team-craft'
export const PLUGIN_VERSION = '0.1.0'
export const DSH_COMPAT_RANGE = '>=0.2.2-rc.5 <0.2.3'
export const LEDGER_SCHEMA_VERSION = 1
export const LEDGER_RULES_VERSION = 1
export const HUMAN_ACTOR_ID = 'human'
export const HUMAN_MENTION_ALIASES: ReadonlySet<string> = new Set(['human', 'user', '用户'])

export const TC_TOOL_NAMES = Object.freeze([
  'tc_context',
  'tc_inbox',
  'tc_post',
  'tc_reply',
  'tc_dm',
  'tc_task_list',
  'tc_task_create',
  'tc_task_claim',
  'tc_task_update',
  'tc_handoff',
  'tc_status',
  'tc_memory_read',
  'tc_memory_write',
  'tc_team_summary',
  'tc_queue_claim',
  'tc_verify_run',
  'tc_blackboard_post',
] as const)

/**
 * Cooperative file-lease tools mounted ONLY for members working in a shared physical directory
 * (non-Git or `shared` mode). Independent Git worktree members never mount these tools.
 */
export const TC_SHARED_DIR_TOOL_NAMES = Object.freeze([
  'tc_file_lock',
  'tc_file_unlock',
] as const)

export const TC_ALL_TOOL_NAMES = Object.freeze([
  ...TC_TOOL_NAMES,
  ...TC_SHARED_DIR_TOOL_NAMES,
] as const)

export type TcToolName = (typeof TC_ALL_TOOL_NAMES)[number]

/**
 * Tools registered unconditionally on the Host plane by DSH 0.2.2-rc.5's built-in
 * `@deepseek-ai/dsh-tool-agent-team` or competing team bundles.
 * Must always be excluded from Team Craft DSH member sessions.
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

export const MANAGED_EXCLUDE_START = '# team-craft managed start'
export const MANAGED_EXCLUDE_END = '# team-craft managed end'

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
