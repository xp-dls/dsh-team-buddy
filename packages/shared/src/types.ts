/** Domain types, ledger operation types, adapter events, and Remote DTOs. */

import type { RuntimeError } from './errors.js'

export type RuntimeKind = 'dsh' | 'codex' | 'antigravity' | 'claude' | 'qoder'
export type WorkMode = 'code' | 'office'

export type SharedDirLockMode = 'parallel' | 'serialized'
export type RoleScope = 'global' | 'project'
export type MemberScope = 'global' | 'project'
export type TriadTrack = 'auditor' | 'builder' | 'validator'
export type WorkspaceMode = 'worktree' | 'shared' | 'readonly'
export type FsCapability = 'none' | 'read' | 'write'
export type ShellCapability = 'none' | 'readonly' | 'full'

export type MemberState =
  | 'provisioning'
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'error'
  | 'archived'

export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'settling'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type TaskStatus = 'open' | 'in_progress' | 'paused' | 'blocked' | 'review' | 'done'
export type ThreadKind = 'main' | 'discussion' | 'dm' | 'task'
export type DeliveryState = 'pending' | 'delivering' | 'delivered' | 'failed'
export type ApprovalState = 'pending' | 'approved_once' | 'approved_always' | 'denied' | 'timed_out'
export type WorktreeState = 'ready' | 'missing' | 'dirty' | 'removed'

export interface Team {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly workspacePath: string
  readonly createdAt: string
}

export interface McpServerConfig {
  readonly transport: 'stdio' | 'http' | 'streamable-http'
  readonly command?: string
  readonly args?: readonly string[]
  readonly url?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly env?: Readonly<Record<string, string>>
}

export interface McpJsonConfig {
  readonly mcpServers: Readonly<Record<string, McpServerConfig>>
}

export interface RoleYamlConfig {
  readonly apiVersion: 'team-craft/v1'
  readonly kind: 'Role'
  readonly id: string
  readonly name: string
  readonly description: string
  readonly charter: string
  readonly triadTrack?: TriadTrack
  readonly runtime: {
    readonly default: RuntimeKind
    readonly allowed: readonly RuntimeKind[]
    readonly model?: Partial<Record<RuntimeKind, string>>
    readonly options?: {
      readonly codex?: {
        readonly approvalPolicy?: 'never' | 'on-request' | 'untrusted'
        readonly sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
      }
      readonly antigravity?: {
        readonly commandExecutionPolicy?: 'off' | 'sandbox' | 'auto' | 'eager'
      }
      readonly claude?: {
        readonly permissionMode?: 'acceptEdits' | 'auto' | 'bypassPermissions' | 'manual' | 'dontAsk' | 'plan'
      }
      readonly qoder?: {
        readonly permissionMode?: 'default' | 'accept_edits' | 'bypass_permissions' | 'dont_ask' | 'auto'
      }
    }
  }
  readonly capabilities: {
    readonly fs: FsCapability
    readonly shell: ShellCapability
    readonly network: boolean
    readonly mcp: readonly string[]
  }
  readonly skills: {
    readonly roots: readonly string[]
    readonly inheritWorkspaceSkills: boolean
  }
  readonly workspace: {
    readonly mode: WorkspaceMode
    readonly branchPrefix: string
    readonly cleanup: 'keep' | 'remove-on-archive'
  }
  readonly budget: {
    readonly maxTurnsPerRun: number
    readonly maxTokensPerDay: number
  }
}

export interface DiscoveredSkill {
  readonly name: string
  readonly description: string
  readonly skillDir: string
  readonly skillFile: string
  readonly source: 'workspace' | 'role' | 'member'
  readonly content?: string
}

export interface LoadedRolePack {
  readonly id: string
  readonly scope: RoleScope
  readonly teamId?: string
  readonly packPath: string
  readonly packHash: string
  readonly config: RoleYamlConfig
  readonly roleYamlText?: string
  readonly charterContent: string
  readonly mcp: McpJsonConfig
  readonly mcpJsonText?: string
  readonly skills: readonly DiscoveredSkill[]
  readonly highRiskFlags: readonly string[]
  readonly archived?: boolean
}

export interface RuntimeRef {
  readonly runtime: RuntimeKind
  readonly sessionId?: string
  readonly threadId?: string
  readonly conversationId?: string
  readonly presetId?: string
  readonly nativeStorage?: string
}

export interface WorktreeRecord {
  readonly teamId: string
  readonly memberId: string
  readonly mode: WorkspaceMode
  readonly path: string
  readonly branch: string
  readonly base: string
  readonly state: WorktreeState
  readonly managedExcludeEntries: readonly string[]
}

export interface Member {
  readonly id: string
  readonly teamId: string
  readonly memberScope?: MemberScope
  readonly roleId: string
  readonly roleScope: RoleScope
  readonly runtime: RuntimeKind
  readonly handle: string
  readonly displayName: string
  readonly state: MemberState
  readonly dmThreadId?: string
  readonly modelOverride?: string
  readonly reasoningEffort?: string
  /** Optional kawaii avatar icon preset id chosen when creating the member (e.g. `cat`, `shiba`, `bunny`). */
  readonly avatar?: string
  readonly configHash: string
  readonly configStale: boolean
  readonly binding?: RuntimeRef
  readonly worktree?: WorktreeRecord
  readonly consecutiveFailures: number
  readonly lastError?: string
  readonly activeRunId?: string
  /** Transient runtime hint when member is queued waiting for a physical directory read/write lock. */
  readonly waitingDirLockBy?: string
  /** Transient count of remaining pending delivery buckets queued for this member. */
  readonly pendingQueueCount?: number
  /** Transient ordered preview of pending delivery buckets queued for this member. */
  readonly pendingBuckets?: readonly QueuedBucketPreview[]
  readonly todayTokens: number
  readonly totalTokens: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface Thread {
  readonly id: string
  readonly teamId: string
  readonly kind: ThreadKind
  readonly title: string
  readonly participants: readonly string[]
  readonly taskId?: string
  readonly closed: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface Message {
  readonly id: string
  readonly teamId: string
  readonly threadId: string
  readonly author: string
  readonly body: string
  readonly mentions: readonly string[]
  readonly replyTo?: string
  readonly runId?: string
  readonly taskId?: string
  readonly createdAt: string
}

export type TaskKind = 'work' | 'review_merge'

export type BuiltinWorkflowTemplateId = 'freeform' | 'software-delivery' | 'parallel-research' | 'triad-contract' | 'custom'

/** Built-in template id or a globally saved custom template slug. */
export type WorkflowTemplateId = string

export type HumanGateMode = 'milestones' | 'exceptions_only' | 'custom'

export interface WorkflowTemplateRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly builtin: boolean
  readonly content: string
  readonly defaultHumanGateMode?: HumanGateMode
  readonly defaultHumanGateDescription?: string
  readonly updatedAt: string
}

export interface VerificationCommandResult {
  readonly command: string
  readonly exitCode: number
  readonly passed: boolean
  readonly durationMs: number
  readonly outputTail: string
}

export interface GitDiffStatFile {
  readonly path: string
  readonly insertions: number
  readonly deletions: number
}

export interface GitDiffStatSummary {
  readonly filesChanged: number
  readonly insertions: number
  readonly deletions: number
  readonly files: readonly GitDiffStatFile[]
}

export interface AcceptanceChecklistItem {
  readonly item: string
  readonly status: 'pass' | 'warn' | 'fail'
  readonly evidence?: string
}

export interface VerificationEvidence {
  readonly verifiedAt?: string
  readonly verifiedBy?: string
  readonly verifiedByHandle?: string
  readonly commitSha?: string
  readonly allPassed?: boolean
  readonly commands?: readonly VerificationCommandResult[]
  readonly diffStat?: GitDiffStatSummary
  readonly validatorTestFiles?: readonly string[]
  readonly checklist?: readonly AcceptanceChecklistItem[]
  readonly auditSummary?: string
  readonly risks?: readonly string[]
}

export interface TaskDiffResult {
  readonly taskId: string
  readonly baseRef?: string
  readonly targetRef?: string
  readonly diffStat?: GitDiffStatSummary
  readonly diffText: string
  readonly truncated: boolean
}

export interface Task {
  readonly id: string
  readonly teamId: string
  readonly title: string
  readonly description: string
  readonly acceptance: string
  readonly kind?: TaskKind
  readonly stage?: string
  readonly status: TaskStatus
  readonly ownerMemberId?: string
  readonly reviewerMemberId?: string
  readonly dependsOn?: readonly string[]
  readonly artifacts?: readonly string[]
  readonly workspaceMode: WorkspaceMode
  readonly threadId: string
  readonly branch?: string
  readonly commitSha?: string
  readonly sourceBranch?: string
  readonly sourceCommitSha?: string
  readonly mergeCommitSha?: string
  readonly reviewNote?: string
  readonly rejectionCount?: number
  readonly verificationEvidence?: VerificationEvidence
  readonly createdAt: string
  readonly updatedAt: string
}

export interface TokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface Run {
  readonly id: string
  readonly teamId: string
  readonly memberId: string
  readonly trigger: string
  readonly triggerThreadId?: string
  readonly triggerByHuman: boolean
  readonly status: RunStatus
  readonly runtimeRef?: RuntimeRef
  readonly finalOutput?: string
  readonly postedMessageIds: readonly string[]
  readonly usage: TokenUsage
  readonly error?: RuntimeError
  readonly startedAt: string
  readonly endedAt?: string
}

export interface RunEvent {
  readonly seq: number
  readonly runId: string
  readonly teamId: string
  readonly memberId: string
  readonly kind: 'status' | 'tool.call' | 'tool.result' | 'message.final' | 'permission' | 'error' | 'info'
  readonly payload: Readonly<Record<string, unknown>>
  readonly at: string
}

export type DeliveryPriority = 0 | 1 | 2

export type DeliveryKind =
  | 'human_message'
  | 'agent_message'
  | 'task_assigned'
  | 'review_requested'
  | 'review_feedback'
  | 'task_handoff'

export interface QueuedBucketPreview {
  readonly queueId: string
  readonly priority: DeliveryPriority
  readonly priorityLabel: 'P0' | 'P1' | 'P2'
  readonly deliveryIds: readonly string[]
  readonly threadId: string
  readonly taskId?: string
  readonly fromHandles: readonly string[]
  readonly messageCount: number
  readonly preview: string
  readonly createdAt: string
}

export interface Delivery {
  readonly id: string
  readonly teamId: string
  readonly memberId: string
  readonly messageIds: readonly string[]
  readonly threadIds: readonly string[]
  readonly state: DeliveryState
  readonly attempts: number
  readonly lastError?: string
  /** Structured task ID explicitly associated by the triggering Host action (never regex-scraped from prose). */
  readonly taskId?: string
  /** Semantic origin of this delivery for deterministic bucketing & priority. */
  readonly kind?: DeliveryKind
  /** Deterministic priority assigned at creation time (0=P0, 1=P1, 2=P2). */
  readonly priority?: DeliveryPriority
  /** Author actor ID (`human`, `system`, or sender `member.id`). */
  readonly sourceActor?: string
  /** Sender's active Run ID when created during an agent run (for same-runId coalescing & deferred release). */
  readonly sourceRunId?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PermissionRequest {
  readonly id: string
  readonly kind: 'fs_write' | 'shell_exec' | 'network' | 'mcp_tool' | 'other'
  readonly action: string
  readonly summary: string
  readonly detail?: Readonly<Record<string, unknown>>
  readonly readOnly: boolean
}

export type PermissionDecision = 'approved_once' | 'approved_always' | 'denied'

export interface Approval {
  readonly id: string
  readonly teamId: string
  readonly runId: string
  readonly memberId: string
  readonly kind: PermissionRequest['kind']
  readonly action: string
  readonly summary: string
  readonly detail?: Readonly<Record<string, unknown>>
  readonly state: ApprovalState
  readonly decidedBy?: string
  readonly decidedAt?: string
  readonly expiresAt: string
  readonly createdAt: string
}

export type SessionOrigin = 'resumed' | 'fresh' | 'fallback_fresh'

export type TeamSummaryKind =
  | 'task_submitted'
  | 'task_reviewed'
  | 'task_merged'
  | 'task_handoff'
  | 'task_completed'
  | 'approval_decided'
  | 'project_spec_updated'
  | 'contract_approved'
  | 'shared_blackboard'

export interface TeamSummaryEntry {
  readonly id: string
  readonly seq?: number
  readonly teamId: string
  readonly kind: TeamSummaryKind
  readonly actor: string
  readonly actorHandle: string
  readonly stage?: string
  readonly taskId?: string
  readonly title: string
  readonly summary: string
  readonly artifacts?: readonly string[]
  readonly branch?: string
  readonly commitSha?: string
  readonly breaking?: boolean
  readonly createdAt: string
}

export interface TeamSettings {
  readonly maxConcurrentRuns: number
  readonly defaultRuntime: RuntimeKind
  readonly idleDisposeMs: number
  readonly approvalTimeoutMs: number
  readonly maxConsecutiveFailures: number
  readonly defaultMaxTurnsPerRun: number
  readonly defaultMaxTokensPerDay: number
  readonly logRetentionDays: number
  readonly worktreeRoot: string
  /**
   * Concurrency strategy when multiple members share the same physical directory (non-Git or `shared` mode).
   * - `parallel`: allow concurrent runs up to `maxConcurrentRuns` with cooperative `tc_file_lock` leases and
   *   automatic conflict detection + pre-overwrite backup into `.team-craft/conflict-backups/`.
   * - `serialized`: enforce a whole-run fair per-directory RWLock (single writer exclusive).
   * Has zero effect on independent Git worktree members, which always run in full parallel.
   */
  readonly sharedDirLockMode?: SharedDirLockMode
  readonly emergencyStopped: boolean
  readonly workMode?: WorkMode
  readonly workflowTemplate: WorkflowTemplateId
  readonly humanGateMode: HumanGateMode
  readonly humanGateDescription: string
  readonly maxAutoHandoffHops: number
  readonly maxTaskRejections: number
  readonly workflowContent: string
  readonly verificationCommands: readonly string[]
  readonly requireValidatorTests: boolean
  readonly maxDebateRounds: number
}

export interface RuntimeProbeResult {
  readonly runtime: RuntimeKind
  readonly available: boolean
  readonly version?: string
  readonly authenticated?: boolean
  readonly executable?: string
  readonly mode?: string
  readonly capabilities: readonly string[]
  readonly guidance?: string
  readonly checkedAt: string
}

export interface RuntimeReasoningEffortOption {
  /** Stable reasoning effort value stored in `member.reasoningEffort` (e.g. `low`, `medium`, `high`, `xhigh`). */
  readonly id: string
  /** Optional human-readable label for selectors. */
  readonly label?: string
  readonly description?: string
}

export interface RuntimeModelInfo {
  /** Exact override value stored in `member.modelOverride` (e.g. `deepseek/deepseek-reasoner`, `gpt-6-luna`, `gemini-4-neon`). */
  readonly id: string
  /** Human-readable display label shown in the dropdown. */
  readonly label: string
  /** Optional provider route id (used by DSH native runtime when multiple providers are configured). */
  readonly provider?: string
  /** Optional provider-local model id when `id` is `provider/model`. */
  readonly modelId?: string
  readonly description?: string
  readonly isDefault?: boolean
  /** Supported reasoning effort levels for this model, ordered from lowest to highest when known. */
  readonly supportedReasoningEfforts?: readonly RuntimeReasoningEffortOption[]
  /** Default reasoning effort id when none is explicitly selected. */
  readonly defaultReasoningEffort?: string
  /**
   * Optional mapping from reasoning effort id to native variant model id when a runtime exposes
   * separate model IDs per reasoning effort (e.g. Antigravity ACP).
   */
  readonly reasoningVariantIds?: Readonly<Record<string, string>>
}

export interface RuntimeModelsEntry {
  readonly runtime: RuntimeKind
  readonly models: readonly RuntimeModelInfo[]
  readonly fetchedAt: string
  readonly error?: string
}

export type RuntimeModelsSnapshot = Readonly<Record<RuntimeKind, RuntimeModelsEntry>>

export interface HealthSnapshot {
  readonly dshVersion: string
  readonly dshCompatible: boolean
  readonly bridgeEndpoint?: string
  readonly sqlitePath: string
  readonly sqliteOk: boolean
  readonly runtimes: Readonly<Record<RuntimeKind, RuntimeProbeResult>>
}

export type LedgerOpType =
  | 'team/initialized'
  | 'team/removed'
  | 'team/restored'
  | 'role/registered'
  | 'role/updated'
  | 'role/archived'
  | 'role/restored'
  | 'role/deleted'
  | 'member/added'
  | 'member/updated'
  | 'member/deleted'
  | 'member/state-changed'
  | 'member/bound'
  | 'member/worktree-bound'
  | 'thread/started'
  | 'thread/closed'
  | 'thread/deleted'
  | 'message/posted'
  | 'message/read'
  | 'task/created'
  | 'task/updated'
  | 'task/deleted'
  | 'task/submitted'
  | 'task/reviewed'
  | 'run/started'
  | 'run/ended'
  | 'delivery/created'
  | 'delivery/updated'
  | 'approval/requested'
  | 'approval/decided'
  | 'settings/updated'

export interface LedgerOpRecord {
  readonly seq: number
  readonly teamId: string
  readonly at: string
  readonly actor: string
  readonly idempotencyKey: string
  readonly opType: LedgerOpType
  readonly payload: Readonly<Record<string, unknown>>
  readonly schemaVersion: number
}

export type RuntimeEvent =
  | { readonly type: 'status'; readonly state: MemberState }
  | { readonly type: 'message.delta'; readonly text: string }
  | { readonly type: 'message.final'; readonly text: string }
  | { readonly type: 'tool.call'; readonly id: string; readonly name: string; readonly inputDigest: string; readonly summary?: string }
  | { readonly type: 'tool.result'; readonly id: string; readonly ok: boolean; readonly summary?: string }
  | { readonly type: 'permission.request'; readonly request: PermissionRequest }
  | { readonly type: 'permission.resolved'; readonly approvalId: string; readonly state: ApprovalState; readonly reason?: string }
  | { readonly type: 'usage'; readonly inputTokens?: number; readonly outputTokens?: number }
  | { readonly type: 'binding'; readonly runtimeRef: RuntimeRef }
  | { readonly type: 'error'; readonly error: RuntimeError }

export type ChangeScope =
  | 'teams'
  | 'members'
  | 'threads'
  | 'messages'
  | 'tasks'
  | 'roles'
  | 'runs'
  | 'approvals'
  | 'settings'
  | 'health'

export interface ChangeNotification {
  readonly version: number
  readonly teamId: string
  readonly scopes: readonly ChangeScope[]
  readonly at: string
}

export interface TeamSnapshot {
  readonly version: number
  readonly team: Team
  readonly teams: readonly Team[]
  readonly members: readonly Member[]
  readonly threads: readonly Thread[]
  readonly messages: readonly Message[]
  readonly tasks: readonly Task[]
  readonly roles: readonly LoadedRolePack[]
  readonly runs: readonly Run[]
  readonly approvals: readonly Approval[]
  readonly settings: TeamSettings
  readonly projectSpecContent?: string
  readonly workflowContent?: string
  readonly workflowTemplates?: readonly WorkflowTemplateRecord[]
  readonly workspaceIsGitRepo?: boolean
  readonly tokenUsage?: { readonly todayTokens: number; readonly totalTokens: number }
  readonly health: HealthSnapshot
}

export interface MaterializationPreview {
  readonly roleId: string
  readonly scope: RoleScope
  readonly dshPresetYaml: string
  readonly codexConfigPreview: string
  readonly antigravityAgentMd: string
  readonly antigravityExcludeEntries: readonly string[]
  readonly claudeConfigPreview?: string
  readonly qoderConfigPreview?: string
  readonly warnings: readonly string[]
}
