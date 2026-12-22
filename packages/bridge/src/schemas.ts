/** Canonical JSON Schema definitions for all 17 `tb_*` Team Buddy collaboration tools. */

import type { TbToolName } from '@dsh-team-buddy/dsh-team-buddy/shared'

export interface TbToolSchemaSpec {
  readonly name: TbToolName
  readonly description: string
  readonly mutating: boolean
  readonly inputSchema: Readonly<Record<string, unknown>>
}

export const TB_TOOL_SCHEMAS: readonly TbToolSchemaSpec[] = Object.freeze([
  {
    name: 'tb_context',
    description:
      'Read your current Team Buddy context: team metadata, your role, project-wide specification (.team-buddy/PROJECT.md), project workflow & human-gate policy, active threads, open tasks, and concise teammate roster.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        includeMessagesLimit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_inbox',
    description: 'Read unread messages and task assignments waiting for you. Optionally mark returned messages as read.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        markRead: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_post',
    description: 'Post a peer-visible Markdown message to the Main stream or a specific Task thread. Mention teammates with @handle.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'body'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        threadId: { type: 'string', description: 'Target thread ID. Defaults to the team Main stream when omitted.' },
        body: { type: 'string', minLength: 1, description: 'Markdown message body. Use @handle to notify teammates.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_reply',
    description: 'Reply directly to a specific earlier message in the same thread.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'threadId', 'replyTo', 'body'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        threadId: { type: 'string', minLength: 1 },
        replyTo: { type: 'string', minLength: 1, description: 'Message ID being answered.' },
        body: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_dm',
    description:
      'Send a private direct message to "human" (in your own Human <-> Member private chat). Teammate-to-teammate messages must happen in Project Main Chat via tb_post/tb_handoff; passing a teammate handle here automatically routes to Project Main Chat.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'recipient', 'body'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        recipient: { type: 'string', minLength: 1, description: '"human" for private Human <-> Member chat (teammates route to Project Main Chat).' },
        body: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_list',
    description: 'List tasks on the current Team board with kind, stage, status, dependencies, artifacts, owner, reviewer, branch/commit, and threadId.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'in_progress', 'paused', 'blocked', 'review', 'done'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_create',
    description:
      'Create a structured work task or dedicated artifact review/merge task (`kind: "review_merge"`) on the team board with optional stage, dependencies (`dependsOn`), deliverable paths (`artifacts`), and source git branch/commit.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'title'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        title: { type: 'string', minLength: 1 },
        description: { type: 'string' },
        acceptance: { type: 'string' },
        kind: { type: 'string', enum: ['work', 'review_merge'], default: 'work' },
        stage: { type: 'string', description: 'Workflow stage label (e.g. prd, architecture, dev, qa, acceptance, review_merge).' },
        ownerHandle: { type: 'string', description: 'Optional assignee handle (or "human").' },
        reviewerHandle: { type: 'string', description: 'Optional reviewer handle (or "human"). Must differ from owner.' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: 'Task IDs that must be done before claiming this task.' },
        artifacts: { type: 'array', items: { type: 'string' }, description: 'Expected or produced relative artifact file paths.' },
        sourceBranch: { type: 'string', description: 'Git branch holding the deliverable commit to review/merge.' },
        sourceCommitSha: { type: 'string', description: 'Git commit SHA holding the deliverable to review/merge.' },
        workspaceMode: { type: 'string', enum: ['worktree', 'shared', 'readonly'] },
        notifyOwner: { type: 'boolean', default: false, description: 'If true and ownerHandle is an active teammate, post a notice to wake them.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_claim',
    description: 'Claim an open task as its owner and move it to in_progress (fails if any `dependsOn` prerequisite task is not done).',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'taskId'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        taskId: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_update',
    description:
      'Update task state/stage/artifacts, submit committed branch/commitSha for review (enforces clean git commit in worktree mode), or record a review decision (reviewer cannot be owner; repeated rejections auto-block and escalate to @human).',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'taskId', 'action'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        taskId: { type: 'string', minLength: 1 },
        action: { type: 'string', enum: ['update', 'submit', 'approve', 'request_changes'] },
        status: { type: 'string', enum: ['open', 'in_progress', 'paused', 'blocked', 'review', 'done'] },
        stage: { type: 'string' },
        artifacts: { type: 'array', items: { type: 'string' } },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
        mergeCommitSha: { type: 'string', description: 'Optional merge commit SHA recorded when approving a review_merge task.' },
        note: { type: 'string' },
        checklist: {
          type: 'array',
          description: 'Structured acceptance checklist items verified during validation or final audit.',
          items: {
            type: 'object',
            required: ['item', 'status'],
            properties: {
              item: { type: 'string', minLength: 1 },
              status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
              evidence: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        validatorTestFiles: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Relative paths of independent test files authored or executed by the Validator.',
        },
        auditSummary: {
          type: 'string',
          description: 'Concise final audit summary prepared by the Auditor for human acceptance.',
        },
        risks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Explicit residual risks or caveats surfaced to the human reviewer.',
        },
        debateRound: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Optional intra-role adversarial debate round counter (Auditor/Validator tracks only).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_handoff',
    description:
      'Hand off committed deliverables or a work item to another teammate or "human". In Git worktree mode, verifies deliverables are committed first and auto-attaches branch/commitSha. Set `createReviewTask: true` to open a dedicated `review_merge` task for commit review & merge.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'toHandle', 'summary'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        toHandle: { type: 'string', minLength: 1 },
        taskId: { type: 'string' },
        threadId: { type: 'string' },
        nextStage: { type: 'string', description: 'Optional next workflow stage label (e.g. architecture, dev, qa, acceptance).' },
        artifacts: { type: 'array', items: { type: 'string' }, description: 'Relative paths of committed deliverables being handed off.' },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
        createReviewTask: {
          type: 'boolean',
          default: false,
          description: 'When true, creates a dedicated `review_merge` task in `review` state assigned to `toHandle` as reviewer (never self-review).',
        },
        reviewTitle: { type: 'string', description: 'Optional custom title for the generated review_merge task.' },
        transferOwnership: {
          type: 'boolean',
          default: false,
          description: 'When true and `taskId` is provided, transfers task ownership to `toHandle` for the next stage.',
        },
        checklist: {
          type: 'array',
          description: 'Structured acceptance checklist items attached to the handed-off task.',
          items: {
            type: 'object',
            required: ['item', 'status'],
            properties: {
              item: { type: 'string', minLength: 1 },
              status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
              evidence: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        validatorTestFiles: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Relative paths of independent test files authored by the Validator.',
        },
        auditSummary: {
          type: 'string',
          description: 'Concise final audit summary for human acceptance.',
        },
        risks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Residual risks or caveats surfaced during final audit.',
        },
        debateRound: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Optional intra-role adversarial debate round counter (Auditor/Validator tracks only).',
        },
        summary: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_status',
    description: 'Inspect your current member state, active run, today token usage, and budget limits.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'tb_memory_read',
    description:
      'Read your own private member memory index (`memory.md`) or a detailed private note under `notes/`. Strictly scoped to your own tasks and notes.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        note: {
          type: 'string',
          description: 'Optional note slug under your private `notes/` directory (e.g. "auth-refactor"). Omit to read `memory.md`.',
        },
        listNotes: {
          type: 'boolean',
          default: true,
          description: 'Whether to also return the list of existing private note slugs in `notes/`.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_memory_write',
    description:
      'Persist your own task-focused private memory (`memory.md` index <= 8 KiB, or a detailed note in `notes/<note>.md`). Record only your own progress, technical decisions, file/branch pointers, and next steps — do NOT store other teammates\' work here.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'content'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        content: { type: 'string', minLength: 1, description: 'Markdown content to write or append.' },
        mode: {
          type: 'string',
          enum: ['replace', 'append'],
          default: 'replace',
          description: 'Replace the target file or append to it.',
        },
        note: {
          type: 'string',
          description: 'Optional note slug under `notes/` (e.g. "api-design"). Omit to update your concise `memory.md` index.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_team_summary',
    description:
      'Query the project-level event-driven rolling summary of milestones across all teammates (task submissions, reviews, merges, handoffs, completions, approvals). Use this when you need to catch up on what other teammates have done.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        stage: { type: 'string', description: 'Optional workflow stage filter (e.g. prd, architecture, dev, qa).' },
        memberHandle: { type: 'string', description: 'Optional actor handle filter (e.g. "architect-1" or "human").' },
        kind: {
          type: 'string',
          enum: [
            'task_submitted',
            'task_reviewed',
            'task_merged',
            'task_handoff',
            'task_completed',
            'approval_decided',
            'project_spec_updated',
            'contract_approved',
            'shared_blackboard',
          ],
          description: 'Optional summary event kind filter.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_queue_claim',
    description:
      'Absorb one or more related queued delivery buckets listed under `Queued Next` into your current run. Transitioned items leave the pending queue immediately (marked delivered when this run completes, or rolled back to pending if this run fails/cancels). Do NOT claim unrelated tasks — leave them queued for subsequent turns.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'queueIds'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        queueIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'string', minLength: 1 },
          description: 'Queue bucket IDs (e.g. ["q-a1b2c3d4"]) from the `Queued Next` radar.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_verify_run',
    description:
      'Execute objective verification commands on the Host in your workspace/worktree, record unforgeable exit codes, duration, output tail, independent validator test files, and real `git diff --stat`, and bind the verification evidence to `taskId`.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'taskId'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        taskId: { type: 'string', minLength: 1, description: 'Task ID to bind the objective verification evidence to.' },
        commands: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Optional commands to run. Defaults to the team configured `verificationCommands`.',
        },
        validatorTestFiles: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Optional relative paths of independent test files created by the Validator; Host verifies they exist on disk.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_blackboard_post',
    description:
      'Post a concise shared project knowledge / interface change / environment pitfall note to the team Shared Blackboard. Other teammates receive it automatically on their next turn; set `breaking: true` to live-alert currently running teammates.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'topic', 'summary'],
      properties: {
        requestId: { type: 'string', minLength: 1, description: 'Idempotency key for safe retries.' },
        topic: { type: 'string', minLength: 1, maxLength: 160, description: 'Short topic heading (e.g. "API schema change: /api/orders").' },
        summary: { type: 'string', minLength: 1, maxLength: 2000, description: 'Concise factual update for teammates.' },
        breaking: {
          type: 'boolean',
          default: false,
          description: 'When true, also sends a live non-blocking alert to other currently running teammates.',
        },
        artifacts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional related file paths or references.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_file_lock',
    description:
      'Acquire a cooperative short-lived file lease on a shared workspace file (e.g. a shared Excel workbook or master spec) before modifying it in a shared/non-Git directory. Automatically released when your run finishes or TTL expires. Not needed for brand-new member-owned files.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, description: 'Workspace-relative file path to lock.' },
        reason: { type: 'string', maxLength: 240, description: 'Optional brief note explaining the planned edit.' },
        ttlMs: { type: 'integer', minimum: 10000, maximum: 900000, description: 'Lease TTL in milliseconds (default 300000).' },
        waitMs: { type: 'integer', minimum: 0, maximum: 30000, description: 'Optional max time to wait (ms) if another teammate currently holds the lease (default 0).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_file_unlock',
    description: 'Release a cooperative file lease previously acquired via `tb_file_lock`.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, description: 'Workspace-relative file path to unlock.' },
      },
      additionalProperties: false,
    },
  },
])

export const TB_TOOL_SCHEMA_MAP: ReadonlyMap<string, TbToolSchemaSpec> = new Map(
  TB_TOOL_SCHEMAS.map(schema => [schema.name, schema]),
)
