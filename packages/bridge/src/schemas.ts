/** Canonical JSON Schema definitions for all 10 `tb_*` Team Buddy collaboration tools. */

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
    description: 'Read your current Team Buddy context: team metadata, your role, active threads, open tasks, and teammates.',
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
    description: 'Send a private direct message to a teammate (@handle or memberId) or "human".',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'recipient', 'body'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        recipient: { type: 'string', minLength: 1, description: 'Teammate handle, memberId, or "human".' },
        body: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_list',
    description: 'List tasks on the current Team board with status, owner, reviewer, branch, and threadId.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'review', 'done'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_task_claim',
    description: 'Claim an open task as its owner and move it to in_progress.',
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
    description: 'Update task state, submit branch/commitSha for review, or record a review decision (reviewer cannot be owner).',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'taskId', 'action'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        taskId: { type: 'string', minLength: 1 },
        action: { type: 'string', enum: ['update', 'submit', 'approve', 'request_changes'] },
        status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'review', 'done'] },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
        note: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tb_handoff',
    description: 'Explicitly hand off a task or work item to another teammate with branch, commit, and context summary.',
    mutating: true,
    inputSchema: {
      type: 'object',
      required: ['requestId', 'toHandle', 'summary'],
      properties: {
        requestId: { type: 'string', minLength: 1 },
        toHandle: { type: 'string', minLength: 1 },
        taskId: { type: 'string' },
        threadId: { type: 'string' },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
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
])

export const TB_TOOL_SCHEMA_MAP: ReadonlyMap<string, TbToolSchemaSpec> = new Map(
  TB_TOOL_SCHEMAS.map(schema => [schema.name, schema]),
)
