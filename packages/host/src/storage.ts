/**
 * Single SQLite (WAL) authoritative ledger and projections (Design Option A).
 *
 * Every domain mutation runs inside one `BEGIN IMMEDIATE` transaction that checks
 * idempotency + invariants, appends to `ledger_ops`, and updates projection tables
 * atomically. High-frequency `run_events` live in a dedicated non-ledger table.
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_TEAM_SETTINGS,
  LEDGER_RULES_VERSION,
  LEDGER_SCHEMA_VERSION,
  TeamBuddyError,
  VALID_MEMBER_TRANSITIONS,
  VALID_TASK_TRANSITIONS,
  type Approval,
  type ApprovalState,
  type Delivery,
  type DeliveryKind,
  type DeliveryPriority,
  type DeliveryState,
  type LedgerOpRecord,
  type LedgerOpType,
  type Member,
  type MemberScope,
  type MemberState,
  type Message,
  type RoleScope,
  type Run,
  type RunEvent,
  type RunStatus,
  type RuntimeError,
  type RuntimeKind,
  type RuntimeRef,
  type Task,
  type TaskKind,
  type TaskStatus,
  type Team,
  type TeamSettings,
  type TeamSummaryEntry,
  type TeamSummaryKind,
  type Thread,
  type ThreadKind,
  type TokenUsage,
  type VerificationEvidence,
  type WorktreeRecord,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export interface CommitOpInput {
  readonly teamId: string
  readonly actor: string
  readonly idempotencyKey: string
  readonly opType: LedgerOpType
  readonly payload: Readonly<Record<string, unknown>>
  readonly at?: string
}

export interface CommitReceipt {
  readonly seq: number
  readonly committed: boolean
  readonly changeVersion: number
  readonly at: string
}

export interface ExportedTeamBundle {
  readonly teamId: string
  readonly team: Record<string, unknown>
  readonly rolesIndex: readonly Record<string, unknown>[]
  readonly members: readonly Record<string, unknown>[]
  readonly threads: readonly Record<string, unknown>[]
  readonly messages: readonly Record<string, unknown>[]
  readonly messageReads: readonly Record<string, unknown>[]
  readonly tasks: readonly Record<string, unknown>[]
  readonly runs: readonly Record<string, unknown>[]
  readonly deliveries: readonly Record<string, unknown>[]
  readonly approvals: readonly Record<string, unknown>[]
  readonly usageDaily: readonly Record<string, unknown>[]
  readonly settings: readonly Record<string, unknown>[]
  readonly runEvents: readonly Record<string, unknown>[]
  readonly teamSummaries: readonly Record<string, unknown>[]
  readonly blackboardCursors: readonly Record<string, unknown>[]
  readonly ledgerOps: readonly Record<string, unknown>[]
}

export interface RekeyProjectResult {
  readonly oldTeamId: string
  readonly newTeamId: string
  readonly memberIdMap: ReadonlyMap<string, string>
}

const DDL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  op_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_ops_team_seq ON ledger_ops(team_id, seq);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles_index (
  team_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  pack_path TEXT NOT NULL,
  pack_hash TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (team_id, role_id, scope)
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  member_scope TEXT NOT NULL DEFAULT 'project',
  role_id TEXT NOT NULL,
  role_scope TEXT NOT NULL,
  runtime TEXT NOT NULL,
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL,
  state TEXT NOT NULL,
  dm_thread_id TEXT,
  model_override TEXT,
  reasoning_effort TEXT,
  avatar TEXT,
  config_hash TEXT NOT NULL,
  config_stale INTEGER NOT NULL DEFAULT 0,
  binding_json TEXT,
  worktree_json TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  active_run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(team_id, handle)
);
CREATE INDEX IF NOT EXISTS idx_members_team ON members(team_id);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  participants_json TEXT NOT NULL,
  task_id TEXT,
  closed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_team ON threads(team_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions_json TEXT NOT NULL,
  reply_to TEXT,
  run_id TEXT,
  task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_team_thread ON messages(team_id, thread_id, created_at);

CREATE TABLE IF NOT EXISTS message_reads (
  team_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (member_id, message_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'work',
  stage TEXT,
  status TEXT NOT NULL,
  owner_member_id TEXT,
  reviewer_member_id TEXT,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  workspace_mode TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  branch TEXT,
  commit_sha TEXT,
  source_branch TEXT,
  source_commit_sha TEXT,
  merge_commit_sha TEXT,
  review_note TEXT,
  rejection_count INTEGER NOT NULL DEFAULT 0,
  verification_evidence_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_team ON tasks(team_id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  trigger_text TEXT NOT NULL,
  trigger_thread_id TEXT,
  trigger_by_human INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  runtime_ref_json TEXT,
  final_output TEXT,
  posted_message_ids_json TEXT NOT NULL DEFAULT '[]',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error_json TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_team_member ON runs(team_id, member_id, started_at);

CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  message_ids_json TEXT NOT NULL,
  thread_ids_json TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  task_id TEXT,
  kind TEXT,
  priority INTEGER,
  source_actor TEXT,
  source_run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_member_state ON deliveries(member_id, state);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail_json TEXT,
  state TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_team_state ON approvals(team_id, state);

CREATE TABLE IF NOT EXISTS usage_daily (
  team_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  day TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, member_id, day)
);

CREATE TABLE IF NOT EXISTS settings (
  team_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Non-ledger high-frequency run trajectory table (prunable by retention policy).
CREATE TABLE IF NOT EXISTS run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq);

-- Project-level event-driven rolling summary table (independent of per-member private memory).
CREATE TABLE IF NOT EXISTS team_summaries (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  actor_handle TEXT NOT NULL,
  stage TEXT,
  task_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  branch TEXT,
  commit_sha TEXT,
  breaking INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_summaries_team_created ON team_summaries(team_id, created_at DESC);

-- Per-member cursor for Active Shared Blackboard Push-on-Turn.
CREATE TABLE IF NOT EXISTS member_blackboard_cursor (
  member_id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`

function todayKey(iso?: string): string {
  return (iso ?? new Date().toISOString()).slice(0, 10)
}

export class TeamBuddyStore {
  private readonly db: DatabaseSync
  readonly dbPath: string

  constructor(dbPath: string) {
    this.dbPath = dbPath
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA synchronous = NORMAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec(DDL)
    this.ensureSchemaMigrations()
    this.verifyAndInitMeta()
  }

  private ensureSchemaMigrations(): void {
    const teamCols = this.db.prepare('PRAGMA table_info(teams)').all() as Array<{ name: string }>
    if (!teamCols.some(c => c.name === 'removed')) {
      this.db.exec('ALTER TABLE teams ADD COLUMN removed INTEGER NOT NULL DEFAULT 0')
    }
    const memberCols = this.db.prepare('PRAGMA table_info(members)').all() as Array<{ name: string }>
    if (!memberCols.some(c => c.name === 'member_scope')) {
      this.db.exec("ALTER TABLE members ADD COLUMN member_scope TEXT NOT NULL DEFAULT 'project'")
    }
    if (!memberCols.some(c => c.name === 'dm_thread_id')) {
      this.db.exec('ALTER TABLE members ADD COLUMN dm_thread_id TEXT')
    }
    if (!memberCols.some(c => c.name === 'reasoning_effort')) {
      this.db.exec('ALTER TABLE members ADD COLUMN reasoning_effort TEXT')
    }
    if (!memberCols.some(c => c.name === 'avatar')) {
      this.db.exec('ALTER TABLE members ADD COLUMN avatar TEXT')
    }
    const messageCols = this.db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>
    if (!messageCols.some(c => c.name === 'task_id')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN task_id TEXT')
    }
    const taskCols = this.db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>
    const taskColNames = new Set(taskCols.map(c => c.name))
    if (!taskColNames.has('kind')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'work'")
    }
    if (!taskColNames.has('stage')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN stage TEXT')
    }
    if (!taskColNames.has('depends_on_json')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]'")
    }
    if (!taskColNames.has('artifacts_json')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN artifacts_json TEXT NOT NULL DEFAULT '[]'")
    }
    if (!taskColNames.has('source_branch')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN source_branch TEXT')
    }
    if (!taskColNames.has('source_commit_sha')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN source_commit_sha TEXT')
    }
    if (!taskColNames.has('rejection_count')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN rejection_count INTEGER NOT NULL DEFAULT 0')
    }
    if (!taskColNames.has('verification_evidence_json')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN verification_evidence_json TEXT')
    }
    const summaryCols = this.db.prepare('PRAGMA table_info(team_summaries)').all() as Array<{ name: string }>
    if (!summaryCols.some(c => c.name === 'breaking')) {
      this.db.exec('ALTER TABLE team_summaries ADD COLUMN breaking INTEGER NOT NULL DEFAULT 0')
    }
    const deliveryCols = this.db.prepare('PRAGMA table_info(deliveries)').all() as Array<{ name: string }>
    const deliveryColNames = new Set(deliveryCols.map(c => c.name))
    if (!deliveryColNames.has('task_id')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN task_id TEXT')
    }
    if (!deliveryColNames.has('kind')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN kind TEXT')
    }
    if (!deliveryColNames.has('priority')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN priority INTEGER')
    }
    if (!deliveryColNames.has('source_actor')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN source_actor TEXT')
    }
    if (!deliveryColNames.has('source_run_id')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN source_run_id TEXT')
    }
  }

  private verifyAndInitMeta(): void {
    const getMeta = this.db.prepare('SELECT value FROM meta WHERE key = ?')
    const setMeta = this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)')

    const schemaRow = getMeta.get('schema_version') as { value: string } | undefined
    const rulesRow = getMeta.get('rules_version') as { value: string } | undefined

    if (schemaRow === undefined) {
      setMeta.run('schema_version', String(LEDGER_SCHEMA_VERSION))
    } else {
      const stored = Number(schemaRow.value)
      if (!Number.isInteger(stored) || stored > LEDGER_SCHEMA_VERSION) {
        throw new TeamBuddyError(
          'storage/unsupported-schema',
          `SQLite schema_version ${schemaRow.value} is newer than supported version ${LEDGER_SCHEMA_VERSION}`,
          'Upgrade the dsh-team-buddy plugin before opening this database.',
        )
      }
    }

    if (rulesRow === undefined) {
      setMeta.run('rules_version', String(LEDGER_RULES_VERSION))
    } else {
      const stored = Number(rulesRow.value)
      if (!Number.isInteger(stored) || stored > LEDGER_RULES_VERSION) {
        throw new TeamBuddyError(
          'storage/unsupported-rules',
          `SQLite rules_version ${rulesRow.value} is newer than supported version ${LEDGER_RULES_VERSION}`,
          'Upgrade the dsh-team-buddy plugin before opening this database.',
        )
      }
    }

    if (getMeta.get('change_version') === undefined) {
      setMeta.run('change_version', '0')
    }
  }

  getChangeVersion(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'change_version'").get() as { value: string } | undefined
    return row ? Number(row.value) : 0
  }

  checkIntegrity(): boolean {
    try {
      const row = this.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
      return row?.quick_check === 'ok'
    } catch {
      return false
    }
  }

  /**
   * Commit one immutable ledger operation and update projections inside a single
   * `BEGIN IMMEDIATE` transaction. Replaying the same `idempotencyKey` returns
   * `committed: false` with the original `seq`.
   */
  commitOp(input: CommitOpInput): CommitReceipt {
    const at = input.at ?? new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db
        .prepare('SELECT seq, at, op_type, payload_json FROM ledger_ops WHERE idempotency_key = ?')
        .get(input.idempotencyKey) as { seq: number; at: string; op_type: string; payload_json: string } | undefined

      if (existing !== undefined) {
        if (existing.op_type !== input.opType) {
          throw new TeamBuddyError(
            'ledger/idempotency-conflict',
            `Idempotency key "${input.idempotencyKey}" already used for "${existing.op_type}", cannot reuse for "${input.opType}"`,
          )
        }
        this.db.exec('COMMIT')
        return {
          seq: Number(existing.seq),
          committed: false,
          changeVersion: this.getChangeVersion(),
          at: existing.at,
        }
      }

      this.validateInvariants(input)

      const insertResult = this.db
        .prepare(
          'INSERT INTO ledger_ops(team_id, at, actor, idempotency_key, op_type, payload_json, schema_version) VALUES(?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          input.teamId,
          at,
          input.actor,
          input.idempotencyKey,
          input.opType,
          JSON.stringify(input.payload),
          LEDGER_SCHEMA_VERSION,
        )

      const seq = Number(insertResult.lastInsertRowid)
      const record: LedgerOpRecord = {
        seq,
        teamId: input.teamId,
        at,
        actor: input.actor,
        idempotencyKey: input.idempotencyKey,
        opType: input.opType,
        payload: input.payload,
        schemaVersion: LEDGER_SCHEMA_VERSION,
      }

      this.applyOpToProjections(record)

      const nextVersion = this.getChangeVersion() + 1
      this.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('change_version', ?)").run(String(nextVersion))

      this.db.exec('COMMIT')
      return { seq, committed: true, changeVersion: nextVersion, at }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private validateInvariants(input: CommitOpInput): void {
    const p = input.payload
    switch (input.opType) {
      case 'team/removed':
      case 'team/restored': {
        const existing = this.db.prepare('SELECT id FROM teams WHERE id = ?').get(input.teamId) as { id: string } | undefined
        if (!existing) throw new TeamBuddyError('team/not-found', `Team "${input.teamId}" does not exist`)
        break
      }
      case 'member/added': {
        const handle = String(p.handle ?? '').trim()
        if (!handle) {
          throw new TeamBuddyError('member/invalid-handle', 'Member handle must not be empty')
        }
        const dup = this.db
          .prepare('SELECT id FROM members WHERE team_id = ? AND lower(handle) = lower(?)')
          .get(input.teamId, handle) as { id: string } | undefined
        if (dup) {
          throw new TeamBuddyError('member/duplicate-handle', `Member handle "@${handle}" already exists in this project`)
        }
        break
      }
      case 'member/updated': {
        const memberId = String(p.memberId ?? '')
        const existing = this.db.prepare('SELECT team_id FROM members WHERE id = ?').get(memberId) as { team_id: string } | undefined
        if (!existing || existing.team_id !== input.teamId) {
          throw new TeamBuddyError('member/not-found', `Member "${memberId}" does not exist`)
        }
        break
      }
      case 'member/deleted': {
        const memberId = String(p.memberId ?? '')
        const existing = this.db.prepare('SELECT team_id FROM members WHERE id = ?').get(memberId) as { team_id: string } | undefined
        if (!existing || existing.team_id !== input.teamId) {
          throw new TeamBuddyError('member/not-found', `Member "${memberId}" does not exist`)
        }
        break
      }
      case 'member/state-changed': {
        const memberId = String(p.memberId ?? '')
        const nextState = String(p.state ?? '')
        const current = this.db.prepare('SELECT state FROM members WHERE id = ?').get(memberId) as { state: string } | undefined
        if (!current) throw new TeamBuddyError('member/not-found', `Member "${memberId}" does not exist`)
        if (current.state !== nextState) {
          const allowed = VALID_MEMBER_TRANSITIONS[current.state] ?? []
          if (!allowed.includes(nextState)) {
            throw new TeamBuddyError(
              'member/invalid-transition',
              `Illegal member state transition: ${current.state} -> ${nextState}`,
            )
          }
        }
        break
      }
      case 'run/started': {
        const memberId = String(p.memberId ?? '')
        const row = this.db.prepare('SELECT state, active_run_id FROM members WHERE id = ?').get(memberId) as
          | { state: string; active_run_id: string | null }
          | undefined
        if (!row) throw new TeamBuddyError('member/not-found', `Member "${memberId}" does not exist`)
        if (row.state === 'archived' || row.state === 'paused') {
          throw new TeamBuddyError('member/not-runnable', `Member "${memberId}" is ${row.state} and cannot start a run`)
        }
        if (row.active_run_id !== null) {
          throw new TeamBuddyError('run/concurrent-disallowed', `Member "${memberId}" already has active run "${row.active_run_id}"`)
        }
        break
      }
      case 'task/created': {
        const owner = p.ownerMemberId ? String(p.ownerMemberId) : undefined
        const reviewer = p.reviewerMemberId ? String(p.reviewerMemberId) : undefined
        if (owner && reviewer && owner === reviewer) {
          throw new TeamBuddyError('task/self-review-forbidden', 'Task reviewer cannot be the same member as the task owner')
        }
        break
      }
      case 'task/updated': {
        const taskId = String(p.taskId ?? '')
        const existing = this.db
          .prepare('SELECT status, owner_member_id, reviewer_member_id FROM tasks WHERE id = ?')
          .get(taskId) as { status: string; owner_member_id: string | null; reviewer_member_id: string | null } | undefined
        if (!existing) throw new TeamBuddyError('task/not-found', `Task "${taskId}" does not exist`)
        const nextOwner = p.ownerMemberId !== undefined ? (p.ownerMemberId ? String(p.ownerMemberId) : null) : existing.owner_member_id
        const nextReviewer = p.reviewerMemberId !== undefined ? (p.reviewerMemberId ? String(p.reviewerMemberId) : null) : existing.reviewer_member_id
        if (nextOwner && nextReviewer && nextOwner === nextReviewer) {
          throw new TeamBuddyError('task/self-review-forbidden', 'Task reviewer cannot be the same member as the task owner')
        }
        if (p.status !== undefined && String(p.status) !== existing.status) {
          const allowed = VALID_TASK_TRANSITIONS[existing.status] ?? []
          if (!allowed.includes(String(p.status))) {
            throw new TeamBuddyError('task/invalid-transition', `Illegal task transition: ${existing.status} -> ${String(p.status)}`)
          }
        }
        break
      }
      case 'task/deleted': {
        const taskId = String(p.taskId ?? '')
        const existing = this.db
          .prepare('SELECT status FROM tasks WHERE id = ?')
          .get(taskId) as { status: string } | undefined
        if (!existing) throw new TeamBuddyError('task/not-found', `Task "${taskId}" does not exist`)
        if (existing.status !== 'paused') {
          throw new TeamBuddyError('task/must-be-paused', 'Only paused tasks can be removed; pause the task first')
        }
        break
      }
      case 'task/reviewed': {
        const taskId = String(p.taskId ?? '')
        const reviewerActor = String(p.reviewerMemberId ?? input.actor)
        const existing = this.db
          .prepare('SELECT owner_member_id, status FROM tasks WHERE id = ?')
          .get(taskId) as { owner_member_id: string | null; status: string } | undefined
        if (!existing) throw new TeamBuddyError('task/not-found', `Task "${taskId}" does not exist`)
        if (existing.owner_member_id && reviewerActor === existing.owner_member_id) {
          throw new TeamBuddyError('task/self-review-forbidden', 'An agent cannot review or accept its own task')
        }
        break
      }
      case 'thread/deleted': {
        const threadId = String(p.threadId ?? '')
        const thread = this.db
          .prepare('SELECT kind, team_id FROM threads WHERE id = ?')
          .get(threadId) as { kind: string; team_id: string } | undefined
        if (!thread || thread.team_id !== input.teamId) {
          throw new TeamBuddyError('thread/not-found', `Thread "${threadId}" does not exist`)
        }
        if (thread.kind === 'main') {
          throw new TeamBuddyError('thread/cannot-delete-main', 'The project main conversation cannot be deleted')
        }
        break
      }
      default:
        break
    }
  }

  private applyOpToProjections(op: LedgerOpRecord): void {
    const p = op.payload
    switch (op.opType) {
      case 'team/initialized': {
        this.db
          .prepare('INSERT OR REPLACE INTO teams(id, workspace_id, name, workspace_path, removed, created_at) VALUES(?, ?, ?, ?, 0, ?)')
          .run(op.teamId, String(p.workspaceId), String(p.name), String(p.workspacePath), op.at)
        const mainThreadId = String(p.mainThreadId ?? `thread-main-${op.teamId}`)
        this.db
          .prepare(
            'INSERT OR IGNORE INTO threads(id, team_id, kind, title, participants_json, task_id, closed, created_at, updated_at) VALUES(?, ?, ?, ?, ?, NULL, 0, ?, ?)',
          )
          .run(mainThreadId, op.teamId, 'main', 'Main Stream', '[]', op.at, op.at)
        this.db
          .prepare('INSERT OR IGNORE INTO settings(team_id, settings_json, updated_at) VALUES(?, ?, ?)')
          .run(op.teamId, JSON.stringify(DEFAULT_TEAM_SETTINGS), op.at)
        break
      }
      case 'team/removed': {
        this.db.prepare('UPDATE teams SET removed = 1 WHERE id = ?').run(op.teamId)
        break
      }
      case 'team/restored': {
        this.db
          .prepare('UPDATE teams SET removed = 0, name = COALESCE(?, name), workspace_id = COALESCE(?, workspace_id) WHERE id = ?')
          .run(p.name ? String(p.name) : null, p.workspaceId ? String(p.workspaceId) : null, op.teamId)
        break
      }
      case 'role/registered':
      case 'role/updated': {
        this.db
          .prepare(
            `INSERT INTO roles_index(team_id, role_id, scope, pack_path, pack_hash, archived, updated_at)
             VALUES(?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(team_id, role_id, scope) DO UPDATE SET
               pack_path = excluded.pack_path,
               pack_hash = excluded.pack_hash,
               updated_at = excluded.updated_at`,
          )
          .run(op.teamId, String(p.roleId), String(p.scope ?? 'global'), String(p.packPath ?? ''), String(p.packHash ?? ''), op.at)
        if (op.opType === 'role/updated' && p.packHash) {
          this.db
            .prepare('UPDATE members SET config_stale = 1, updated_at = ? WHERE team_id = ? AND role_id = ? AND role_scope = ? AND config_hash != ?')
            .run(op.at, op.teamId, String(p.roleId), String(p.scope ?? 'global'), String(p.packHash))
        }
        break
      }
      case 'role/archived': {
        this.db
          .prepare(
            `INSERT INTO roles_index(team_id, role_id, scope, pack_path, pack_hash, archived, updated_at)
             VALUES(?, ?, ?, ?, ?, 1, ?)
             ON CONFLICT(team_id, role_id, scope) DO UPDATE SET
               archived = 1,
               updated_at = excluded.updated_at`,
          )
          .run(op.teamId, String(p.roleId), String(p.scope ?? 'project'), String(p.packPath ?? ''), String(p.packHash ?? ''), op.at)
        break
      }
      case 'role/restored': {
        this.db
          .prepare(
            `INSERT INTO roles_index(team_id, role_id, scope, pack_path, pack_hash, archived, updated_at)
             VALUES(?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(team_id, role_id, scope) DO UPDATE SET
               archived = 0,
               updated_at = excluded.updated_at`,
          )
          .run(op.teamId, String(p.roleId), String(p.scope ?? 'project'), String(p.packPath ?? ''), String(p.packHash ?? ''), op.at)
        break
      }
      case 'role/deleted': {
        this.db
          .prepare('DELETE FROM roles_index WHERE team_id = ? AND role_id = ? AND scope = ?')
          .run(op.teamId, String(p.roleId), String(p.scope ?? 'project'))
        break
      }
      case 'member/added': {
        this.db
          .prepare(
            `INSERT INTO members(
              id, team_id, member_scope, role_id, role_scope, runtime, handle, display_name, state,
              dm_thread_id, model_override, reasoning_effort, avatar, config_hash, config_stale, binding_json, worktree_json,
              consecutive_failures, last_error, active_run_id, created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, 0, NULL, NULL, ?, ?)`,
          )
          .run(
            String(p.memberId),
            op.teamId,
            String(p.memberScope ?? 'project'),
            String(p.roleId),
            String(p.roleScope ?? 'global'),
            String(p.runtime),
            String(p.handle),
            String(p.displayName ?? p.handle),
            String(p.state ?? 'idle'),
            p.dmThreadId ? String(p.dmThreadId) : null,
            p.modelOverride ? String(p.modelOverride) : null,
            p.reasoningEffort ? String(p.reasoningEffort) : null,
            p.avatar ? String(p.avatar) : null,
            String(p.configHash ?? ''),
            op.at,
            op.at,
          )
        break
      }
      case 'member/updated': {
        const memberId = String(p.memberId)
        if (p.roleId !== undefined) {
          this.db.prepare('UPDATE members SET role_id = ?, updated_at = ? WHERE id = ?').run(String(p.roleId), op.at, memberId)
        }
        if (p.roleScope !== undefined) {
          this.db.prepare('UPDATE members SET role_scope = ?, updated_at = ? WHERE id = ?').run(String(p.roleScope), op.at, memberId)
        }
        if (p.dmThreadId !== undefined) {
          this.db.prepare('UPDATE members SET dm_thread_id = ?, updated_at = ? WHERE id = ?').run(p.dmThreadId ? String(p.dmThreadId) : null, op.at, memberId)
        }
        if (p.runtime !== undefined) {
          this.db.prepare('UPDATE members SET runtime = ?, updated_at = ? WHERE id = ?').run(String(p.runtime), op.at, memberId)
        }
        if (p.displayName !== undefined) {
          this.db.prepare('UPDATE members SET display_name = ?, updated_at = ? WHERE id = ?').run(String(p.displayName), op.at, memberId)
        }
        if (p.modelOverride !== undefined) {
          this.db
            .prepare('UPDATE members SET model_override = ?, updated_at = ? WHERE id = ?')
            .run(p.modelOverride ? String(p.modelOverride) : null, op.at, memberId)
        }
        if (p.reasoningEffort !== undefined) {
          this.db
            .prepare('UPDATE members SET reasoning_effort = ?, updated_at = ? WHERE id = ?')
            .run(p.reasoningEffort ? String(p.reasoningEffort) : null, op.at, memberId)
        }
        if (p.avatar !== undefined) {
          this.db
            .prepare('UPDATE members SET avatar = ?, updated_at = ? WHERE id = ?')
            .run(p.avatar ? String(p.avatar) : null, op.at, memberId)
        }
        if (p.configHash !== undefined) {
          this.db
            .prepare('UPDATE members SET config_hash = ?, config_stale = 0, updated_at = ? WHERE id = ?')
            .run(String(p.configHash), op.at, memberId)
        }
        break
      }
      case 'member/deleted': {
        const memberId = String(p.memberId)
        const existing = this.db
          .prepare('SELECT dm_thread_id, handle FROM members WHERE id = ?')
          .get(memberId) as { dm_thread_id: string | null; handle: string } | undefined
        const dmThreadId =
          typeof p.dmThreadId === 'string' && p.dmThreadId && p.dmThreadId !== '__deleted__'
            ? p.dmThreadId
            : existing?.dm_thread_id && existing.dm_thread_id !== '__deleted__'
              ? existing.dm_thread_id
              : null
        if (dmThreadId) {
          const thread = this.db.prepare('SELECT kind FROM threads WHERE id = ?').get(dmThreadId) as { kind: string } | undefined
          if (thread && thread.kind !== 'main') {
            this.db
              .prepare('DELETE FROM message_reads WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)')
              .run(dmThreadId)
            this.db.prepare('DELETE FROM messages WHERE thread_id = ?').run(dmThreadId)
            this.db.prepare('DELETE FROM threads WHERE id = ?').run(dmThreadId)
          }
        }
        const handle = typeof p.handle === 'string' ? p.handle : existing?.handle
        if (handle) {
          const extraDms = this.db
            .prepare("SELECT id FROM threads WHERE team_id = ? AND kind = 'dm' AND lower(title) = lower(?)")
            .all(op.teamId, handle) as Array<{ id: string }>
          for (const th of extraDms) {
            this.db
              .prepare('DELETE FROM message_reads WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)')
              .run(th.id)
            this.db.prepare('DELETE FROM messages WHERE thread_id = ?').run(th.id)
            this.db.prepare('DELETE FROM threads WHERE id = ?').run(th.id)
          }
        }
        this.db.prepare('DELETE FROM message_reads WHERE member_id = ?').run(memberId)
        this.db.prepare('DELETE FROM deliveries WHERE member_id = ?').run(memberId)
        this.db.prepare('DELETE FROM member_blackboard_cursor WHERE member_id = ?').run(memberId)
        this.db.prepare('UPDATE tasks SET owner_member_id = NULL, updated_at = ? WHERE owner_member_id = ?').run(op.at, memberId)
        this.db.prepare('UPDATE tasks SET reviewer_member_id = NULL, updated_at = ? WHERE reviewer_member_id = ?').run(op.at, memberId)
        this.db.prepare('DELETE FROM members WHERE id = ?').run(memberId)
        break
      }
      case 'member/state-changed': {
        const memberId = String(p.memberId)
        const state = String(p.state)
        const resetFailures = state === 'idle' && p.clearError === true
        if (resetFailures) {
          this.db
            .prepare('UPDATE members SET state = ?, consecutive_failures = 0, last_error = NULL, active_run_id = NULL, updated_at = ? WHERE id = ?')
            .run(state, op.at, memberId)
        } else {
          this.db
            .prepare('UPDATE members SET state = ?, last_error = COALESCE(?, last_error), updated_at = ? WHERE id = ?')
            .run(state, p.error ? String(p.error) : null, op.at, memberId)
        }
        if (state === 'archived') {
          this.db.prepare('UPDATE members SET active_run_id = NULL WHERE id = ?').run(memberId)
        }
        break
      }
      case 'member/bound': {
        this.db
          .prepare('UPDATE members SET binding_json = ?, updated_at = ? WHERE id = ?')
          .run(p.binding ? JSON.stringify(p.binding) : null, op.at, String(p.memberId))
        break
      }
      case 'member/worktree-bound': {
        this.db
          .prepare('UPDATE members SET worktree_json = ?, updated_at = ? WHERE id = ?')
          .run(p.worktree ? JSON.stringify(p.worktree) : null, op.at, String(p.memberId))
        break
      }
      case 'thread/started': {
        this.db
          .prepare(
            'INSERT OR REPLACE INTO threads(id, team_id, kind, title, participants_json, task_id, closed, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, 0, ?, ?)',
          )
          .run(
            String(p.threadId),
            op.teamId,
            String(p.kind),
            String(p.title),
            JSON.stringify(p.participants ?? []),
            p.taskId ? String(p.taskId) : null,
            op.at,
            op.at,
          )
        break
      }
      case 'thread/closed': {
        this.db.prepare('UPDATE threads SET closed = 1, updated_at = ? WHERE id = ?').run(op.at, String(p.threadId))
        break
      }
      case 'thread/deleted': {
        const threadId = String(p.threadId)
        this.db.prepare('DELETE FROM message_reads WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)').run(threadId)
        this.db.prepare('DELETE FROM messages WHERE thread_id = ?').run(threadId)
        this.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId)
        this.db
          .prepare("UPDATE members SET dm_thread_id = '__deleted__', updated_at = ? WHERE dm_thread_id = ?")
          .run(op.at, threadId)
        break
      }
      case 'message/posted': {
        const messageId = String(p.messageId)
        const threadId = String(p.threadId)
        this.db
          .prepare(
            'INSERT INTO messages(id, team_id, thread_id, author, body, mentions_json, reply_to, run_id, task_id, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            messageId,
            op.teamId,
            threadId,
            String(p.author),
            String(p.body),
            JSON.stringify(p.mentions ?? []),
            p.replyTo ? String(p.replyTo) : null,
            p.runId ? String(p.runId) : null,
            p.taskId ? String(p.taskId) : null,
            op.at,
          )
        this.db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(op.at, threadId)
        if (p.runId) {
          const runRow = this.db.prepare('SELECT posted_message_ids_json FROM runs WHERE id = ?').get(String(p.runId)) as
            | { posted_message_ids_json: string }
            | undefined
          if (runRow) {
            const ids = JSON.parse(runRow.posted_message_ids_json) as string[]
            if (!ids.includes(messageId)) {
              ids.push(messageId)
              this.db.prepare('UPDATE runs SET posted_message_ids_json = ? WHERE id = ?').run(JSON.stringify(ids), String(p.runId))
            }
          }
        }
        break
      }
      case 'message/read': {
        const messageIds = (p.messageIds as string[]) ?? []
        const stmt = this.db.prepare('INSERT OR IGNORE INTO message_reads(team_id, member_id, message_id, read_at) VALUES(?, ?, ?, ?)')
        for (const mid of messageIds) {
          stmt.run(op.teamId, String(p.memberId), mid, op.at)
        }
        break
      }
      case 'task/created': {
        const threadId = String(p.threadId)
        const taskId = String(p.taskId)
        this.db
          .prepare(
            'INSERT OR IGNORE INTO threads(id, team_id, kind, title, participants_json, task_id, closed, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, 0, ?, ?)',
          )
          .run(threadId, op.teamId, 'task', String(p.title), JSON.stringify([]), taskId, op.at, op.at)
        this.db
          .prepare(
            `INSERT INTO tasks(
              id, team_id, title, description, acceptance, kind, stage, status, owner_member_id,
              reviewer_member_id, depends_on_json, artifacts_json, workspace_mode, thread_id,
              branch, commit_sha, source_branch, source_commit_sha, merge_commit_sha, review_note,
              rejection_count, verification_evidence_json, created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)`,
          )
          .run(
            taskId,
            op.teamId,
            String(p.title),
            String(p.description ?? ''),
            String(p.acceptance ?? ''),
            String(p.kind ?? 'work'),
            p.stage ? String(p.stage) : null,
            String(p.status ?? 'open'),
            p.ownerMemberId ? String(p.ownerMemberId) : null,
            p.reviewerMemberId ? String(p.reviewerMemberId) : null,
            JSON.stringify(Array.isArray(p.dependsOn) ? p.dependsOn : []),
            JSON.stringify(Array.isArray(p.artifacts) ? p.artifacts : []),
            String(p.workspaceMode ?? 'worktree'),
            threadId,
            p.branch ? String(p.branch) : null,
            p.commitSha ? String(p.commitSha) : null,
            p.sourceBranch ? String(p.sourceBranch) : null,
            p.sourceCommitSha ? String(p.sourceCommitSha) : null,
            p.verificationEvidence ? JSON.stringify(p.verificationEvidence) : null,
            op.at,
            op.at,
          )
        break
      }
      case 'task/updated': {
        const taskId = String(p.taskId)
        if (p.title !== undefined) this.db.prepare('UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?').run(String(p.title), op.at, taskId)
        if (p.description !== undefined) this.db.prepare('UPDATE tasks SET description = ?, updated_at = ? WHERE id = ?').run(String(p.description), op.at, taskId)
        if (p.acceptance !== undefined) this.db.prepare('UPDATE tasks SET acceptance = ?, updated_at = ? WHERE id = ?').run(String(p.acceptance), op.at, taskId)
        if (p.kind !== undefined) this.db.prepare('UPDATE tasks SET kind = ?, updated_at = ? WHERE id = ?').run(String(p.kind), op.at, taskId)
        if (p.stage !== undefined) this.db.prepare('UPDATE tasks SET stage = ?, updated_at = ? WHERE id = ?').run(p.stage ? String(p.stage) : null, op.at, taskId)
        if (p.status !== undefined) this.db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(String(p.status), op.at, taskId)
        if (p.ownerMemberId !== undefined) {
          this.db.prepare('UPDATE tasks SET owner_member_id = ?, updated_at = ? WHERE id = ?').run(p.ownerMemberId ? String(p.ownerMemberId) : null, op.at, taskId)
        }
        if (p.reviewerMemberId !== undefined) {
          this.db.prepare('UPDATE tasks SET reviewer_member_id = ?, updated_at = ? WHERE id = ?').run(p.reviewerMemberId ? String(p.reviewerMemberId) : null, op.at, taskId)
        }
        if (p.dependsOn !== undefined) {
          this.db.prepare('UPDATE tasks SET depends_on_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(Array.isArray(p.dependsOn) ? p.dependsOn : []), op.at, taskId)
        }
        if (p.artifacts !== undefined) {
          this.db.prepare('UPDATE tasks SET artifacts_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(Array.isArray(p.artifacts) ? p.artifacts : []), op.at, taskId)
        }
        if (p.branch !== undefined) {
          this.db.prepare('UPDATE tasks SET branch = ?, updated_at = ? WHERE id = ?').run(p.branch ? String(p.branch) : null, op.at, taskId)
        }
        if (p.commitSha !== undefined) {
          this.db.prepare('UPDATE tasks SET commit_sha = ?, updated_at = ? WHERE id = ?').run(p.commitSha ? String(p.commitSha) : null, op.at, taskId)
        }
        if (p.sourceBranch !== undefined) {
          this.db.prepare('UPDATE tasks SET source_branch = ?, updated_at = ? WHERE id = ?').run(p.sourceBranch ? String(p.sourceBranch) : null, op.at, taskId)
        }
        if (p.sourceCommitSha !== undefined) {
          this.db.prepare('UPDATE tasks SET source_commit_sha = ?, updated_at = ? WHERE id = ?').run(p.sourceCommitSha ? String(p.sourceCommitSha) : null, op.at, taskId)
        }
        if (p.mergeCommitSha !== undefined) {
          this.db.prepare('UPDATE tasks SET merge_commit_sha = ?, updated_at = ? WHERE id = ?').run(String(p.mergeCommitSha), op.at, taskId)
        }
        if (p.verificationEvidence !== undefined) {
          this.mergeTaskVerificationEvidence(taskId, p.verificationEvidence as VerificationEvidence | null, op.at)
        }
        break
      }
      case 'task/deleted': {
        const taskId = String(p.taskId)
        this.db.prepare("DELETE FROM deliveries WHERE task_id = ? AND state = 'pending'").run(taskId)
        this.db.prepare("DELETE FROM threads WHERE task_id = ? AND kind = 'task'").run(taskId)
        this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId)
        break
      }
      case 'task/submitted': {
        const taskId = String(p.taskId)
        this.db
          .prepare(
            `UPDATE tasks SET
              status = ?,
              branch = COALESCE(?, branch),
              commit_sha = COALESCE(?, commit_sha),
              source_branch = COALESCE(?, source_branch),
              source_commit_sha = COALESCE(?, source_commit_sha),
              artifacts_json = COALESCE(?, artifacts_json),
              updated_at = ?
            WHERE id = ?`,
          )
          .run(
            'review',
            p.branch ? String(p.branch) : null,
            p.commitSha ? String(p.commitSha) : null,
            p.sourceBranch ? String(p.sourceBranch) : p.branch ? String(p.branch) : null,
            p.sourceCommitSha ? String(p.sourceCommitSha) : p.commitSha ? String(p.commitSha) : null,
            Array.isArray(p.artifacts) ? JSON.stringify(p.artifacts) : null,
            op.at,
            taskId,
          )
        if (p.verificationEvidence !== undefined) {
          this.mergeTaskVerificationEvidence(taskId, p.verificationEvidence as VerificationEvidence | null, op.at)
        }
        break
      }
      case 'task/reviewed': {
        const approved = Boolean(p.approved)
        const nextStatus = approved ? 'done' : p.blocked ? 'blocked' : 'in_progress'
        const rejectionDelta = approved ? 0 : 1
        this.db
          .prepare(
            `UPDATE tasks SET
              status = ?,
              review_note = ?,
              reviewer_member_id = COALESCE(?, reviewer_member_id),
              merge_commit_sha = COALESCE(?, merge_commit_sha),
              rejection_count = rejection_count + ?,
              updated_at = ?
            WHERE id = ?`,
          )
          .run(
            nextStatus,
            p.note ? String(p.note) : null,
            p.reviewerMemberId ? String(p.reviewerMemberId) : null,
            p.mergeCommitSha ? String(p.mergeCommitSha) : null,
            rejectionDelta,
            op.at,
            String(p.taskId),
          )
        if (p.verificationEvidence !== undefined) {
          this.mergeTaskVerificationEvidence(String(p.taskId), p.verificationEvidence as VerificationEvidence | null, op.at)
        }
        break
      }
      case 'run/started': {
        const runId = String(p.runId)
        const memberId = String(p.memberId)
        this.db
          .prepare(
            `INSERT INTO runs(
              id, team_id, member_id, trigger_text, trigger_thread_id, trigger_by_human,
              status, runtime_ref_json, final_output, posted_message_ids_json,
              input_tokens, output_tokens, error_json, started_at, ended_at
            ) VALUES(?, ?, ?, ?, ?, ?, 'running', ?, NULL, '[]', 0, 0, NULL, ?, NULL)`,
          )
          .run(
            runId,
            op.teamId,
            memberId,
            String(p.trigger ?? 'delivery'),
            p.triggerThreadId ? String(p.triggerThreadId) : null,
            p.triggerByHuman ? 1 : 0,
            p.runtimeRef ? JSON.stringify(p.runtimeRef) : null,
            op.at,
          )
        this.db
          .prepare("UPDATE members SET state = 'running', active_run_id = ?, updated_at = ? WHERE id = ?")
          .run(runId, op.at, memberId)
        break
      }
      case 'run/ended': {
        const runId = String(p.runId)
        const memberId = String(p.memberId)
        const status = String(p.status) as RunStatus
        const inputTokens = Number((p.usage as TokenUsage | undefined)?.inputTokens ?? 0)
        const outputTokens = Number((p.usage as TokenUsage | undefined)?.outputTokens ?? 0)
        const errorObj = p.error as RuntimeError | undefined
        const maxFailures = Number(p.maxConsecutiveFailures ?? DEFAULT_TEAM_SETTINGS.maxConsecutiveFailures)

        this.db
          .prepare(
            `UPDATE runs SET
              status = ?,
              final_output = COALESCE(?, final_output),
              input_tokens = ?,
              output_tokens = ?,
              error_json = ?,
              runtime_ref_json = COALESCE(?, runtime_ref_json),
              ended_at = ?
            WHERE id = ?`,
          )
          .run(
            status,
            p.finalOutput !== undefined ? String(p.finalOutput) : null,
            inputTokens,
            outputTokens,
            errorObj ? JSON.stringify(errorObj) : null,
            p.runtimeRef ? JSON.stringify(p.runtimeRef) : null,
            op.at,
            runId,
          )

        if (inputTokens > 0 || outputTokens > 0) {
          this.db
            .prepare(
              `INSERT INTO usage_daily(team_id, member_id, day, input_tokens, output_tokens)
               VALUES(?, ?, ?, ?, ?)
               ON CONFLICT(team_id, member_id, day) DO UPDATE SET
                 input_tokens = input_tokens + excluded.input_tokens,
                 output_tokens = output_tokens + excluded.output_tokens`,
            )
            .run(op.teamId, memberId, todayKey(op.at), inputTokens, outputTokens)
        }

        const memberRow = this.db.prepare('SELECT state, consecutive_failures FROM members WHERE id = ?').get(memberId) as
          | { state: string; consecutive_failures: number }
          | undefined

        if (memberRow && memberRow.state !== 'archived') {
          if (status === 'failed') {
            const failures = memberRow.consecutive_failures + 1
            const nextState = failures >= maxFailures ? 'error' : memberRow.state === 'paused' ? 'paused' : 'idle'
            this.db
              .prepare('UPDATE members SET state = ?, active_run_id = NULL, consecutive_failures = ?, last_error = ?, updated_at = ? WHERE id = ?')
              .run(nextState, failures, errorObj?.message ?? 'Run failed', op.at, memberId)
          } else {
            const nextState = memberRow.state === 'paused' ? 'paused' : 'idle'
            this.db
              .prepare('UPDATE members SET state = ?, active_run_id = NULL, consecutive_failures = 0, last_error = NULL, updated_at = ? WHERE id = ?')
              .run(nextState, op.at, memberId)
          }
        }
        break
      }
      case 'delivery/created': {
        this.db
          .prepare(
            `INSERT INTO deliveries(
              id, team_id, member_id, message_ids_json, thread_ids_json, state, attempts, last_error,
              task_id, kind, priority, source_actor, source_run_id, created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            String(p.deliveryId),
            op.teamId,
            String(p.memberId),
            JSON.stringify(p.messageIds ?? []),
            JSON.stringify(p.threadIds ?? []),
            'pending',
            p.taskId ? String(p.taskId) : null,
            p.kind ? String(p.kind) : null,
            p.priority !== undefined && p.priority !== null ? Number(p.priority) : null,
            p.sourceActor ? String(p.sourceActor) : null,
            p.sourceRunId ? String(p.sourceRunId) : null,
            op.at,
            op.at,
          )
        break
      }
      case 'delivery/updated': {
        this.db
          .prepare('UPDATE deliveries SET state = ?, attempts = COALESCE(?, attempts), last_error = ?, updated_at = ? WHERE id = ?')
          .run(
            String(p.state),
            p.attempts !== undefined ? Number(p.attempts) : null,
            p.lastError ? String(p.lastError) : null,
            op.at,
            String(p.deliveryId),
          )
        break
      }
      case 'approval/requested': {
        this.db
          .prepare(
            `INSERT INTO approvals(
              id, team_id, run_id, member_id, kind, action, summary, detail_json,
              state, decided_by, decided_at, expires_at, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
          )
          .run(
            String(p.approvalId),
            op.teamId,
            String(p.runId),
            String(p.memberId),
            String(p.kind),
            String(p.action),
            String(p.summary),
            p.detail ? JSON.stringify(p.detail) : null,
            String(p.expiresAt),
            op.at,
          )
        this.db
          .prepare("UPDATE members SET state = 'waiting_approval', updated_at = ? WHERE id = ? AND state = 'running'")
          .run(op.at, String(p.memberId))
        break
      }
      case 'approval/decided': {
        this.db
          .prepare('UPDATE approvals SET state = ?, decided_by = ?, decided_at = ? WHERE id = ?')
          .run(String(p.state), String(p.decidedBy ?? op.actor), op.at, String(p.approvalId))
        const row = this.db.prepare('SELECT member_id FROM approvals WHERE id = ?').get(String(p.approvalId)) as { member_id: string } | undefined
        if (row) {
          this.db
            .prepare("UPDATE members SET state = 'running', updated_at = ? WHERE id = ? AND state = 'waiting_approval'")
            .run(op.at, row.member_id)
        }
        break
      }
      case 'settings/updated': {
        const current = this.getSettings(op.teamId)
        const merged: TeamSettings = { ...current, ...(p.settings as Partial<TeamSettings>) }
        this.db
          .prepare('INSERT OR REPLACE INTO settings(team_id, settings_json, updated_at) VALUES(?, ?, ?)')
          .run(op.teamId, JSON.stringify(merged), op.at)
        break
      }
    }
  }

  /**
   * Append a high-frequency run event outside the immutable ledger_ops table.
   */
  appendRunEvent(event: Omit<RunEvent, 'seq' | 'at'> & { at?: string }): number {
    const at = event.at ?? new Date().toISOString()
    const res = this.db
      .prepare('INSERT INTO run_events(run_id, team_id, member_id, kind, payload_json, at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(event.runId, event.teamId, event.memberId, event.kind, JSON.stringify(event.payload), at)
    return Number(res.lastInsertRowid)
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 200): RunEvent[] {
    const rows = this.db
      .prepare('SELECT seq, run_id, team_id, member_id, kind, payload_json, at FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(runId, afterSeq, limit) as Array<{
      seq: number
      run_id: string
      team_id: string
      member_id: string
      kind: RunEvent['kind']
      payload_json: string
      at: string
    }>
    return rows.map(r => ({
      seq: Number(r.seq),
      runId: r.run_id,
      teamId: r.team_id,
      memberId: r.member_id,
      kind: r.kind,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      at: r.at,
    }))
  }

  pruneOldRunEvents(retentionDays: number): number {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString()
    const res = this.db.prepare('DELETE FROM run_events WHERE at < ?').run(cutoff)
    return Number(res.changes)
  }

  /**
   * Rebuild all projection tables deterministically from `ledger_ops`.
   */
  rebuildProjections(): number {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of [
        'teams',
        'roles_index',
        'members',
        'threads',
        'messages',
        'message_reads',
        'tasks',
        'runs',
        'deliveries',
        'approvals',
        'usage_daily',
        'settings',
      ]) {
        this.db.exec(`DELETE FROM ${table}`)
      }
      const ops = this.db
        .prepare('SELECT seq, team_id, at, actor, idempotency_key, op_type, payload_json, schema_version FROM ledger_ops ORDER BY seq ASC')
        .all() as Array<{
        seq: number
        team_id: string
        at: string
        actor: string
        idempotency_key: string
        op_type: LedgerOpType
        payload_json: string
        schema_version: number
      }>
      for (const row of ops) {
        this.applyOpToProjections({
          seq: Number(row.seq),
          teamId: row.team_id,
          at: row.at,
          actor: row.actor,
          idempotencyKey: row.idempotency_key,
          opType: row.op_type,
          payload: JSON.parse(row.payload_json) as Record<string, unknown>,
          schemaVersion: Number(row.schema_version),
        })
      }
      this.db.exec('COMMIT')
      return ops.length
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Crash-recovery pass on Host boot: settle unfinished runs as failed without duplicating messages.
   */
  recoverInterruptedRuns(): number {
    const unfinished = this.db
      .prepare("SELECT id, team_id, member_id FROM runs WHERE status IN ('queued', 'starting', 'running', 'settling')")
      .all() as Array<{ id: string; team_id: string; member_id: string }>

    for (const run of unfinished) {
      this.commitOp({
        teamId: run.team_id,
        actor: 'system',
        idempotencyKey: `recover-run:${run.id}`,
        opType: 'run/ended',
        payload: {
          runId: run.id,
          memberId: run.member_id,
          status: 'failed',
          error: {
            category: 'transport',
            code: 'host/restarted',
            message: 'Host restarted while run was in flight',
            retryable: true,
          },
        },
      })
    }

    const stuckDeliveries = this.db
      .prepare("SELECT id, team_id, attempts FROM deliveries WHERE state = 'delivering'")
      .all() as Array<{ id: string; team_id: string; attempts: number }>
    for (const del of stuckDeliveries) {
      this.commitOp({
        teamId: del.team_id,
        actor: 'system',
        idempotencyKey: `recover-delivery:${del.id}:${del.attempts}`,
        opType: 'delivery/updated',
        payload: {
          deliveryId: del.id,
          state: 'pending',
          attempts: del.attempts,
          lastError: 'Host restarted during delivery',
        },
      })
    }

    return unfinished.length
  }

  // ---- Query projections ----

  listTeams(): Team[] {
    const rows = this.db
      .prepare('SELECT id, workspace_id, name, workspace_path, created_at FROM teams WHERE removed = 0 ORDER BY created_at ASC')
      .all() as Array<{
      id: string
      workspace_id: string
      name: string
      workspace_path: string
      created_at: string
    }>
    return rows.map(r => ({
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      workspacePath: r.workspace_path,
      createdAt: r.created_at,
    }))
  }

  getTeam(teamId: string): Team | undefined {
    const r = this.db.prepare('SELECT id, workspace_id, name, workspace_path, created_at FROM teams WHERE id = ?').get(teamId) as
      | { id: string; workspace_id: string; name: string; workspace_path: string; created_at: string }
      | undefined
    if (!r) return undefined
    return { id: r.id, workspaceId: r.workspace_id, name: r.name, workspacePath: r.workspace_path, createdAt: r.created_at }
  }

  getTeamByWorkspaceId(workspaceId: string): Team | undefined {
    const r = this.db
      .prepare('SELECT id, workspace_id, name, workspace_path, created_at FROM teams WHERE workspace_id = ? AND removed = 0')
      .get(workspaceId) as
      | { id: string; workspace_id: string; name: string; workspace_path: string; created_at: string }
      | undefined
    if (!r) return undefined
    return { id: r.id, workspaceId: r.workspace_id, name: r.name, workspacePath: r.workspace_path, createdAt: r.created_at }
  }

  findTeamRecordByWorkspace(
    workspaceId: string,
    workspacePath: string,
  ): { readonly team: Team; readonly removed: boolean } | undefined {
    const normPath = workspacePath.trim().replace(/[\\/]+$/, '').toLowerCase()
    const rows = this.db
      .prepare('SELECT id, workspace_id, name, workspace_path, removed, created_at FROM teams ORDER BY created_at ASC')
      .all() as Array<{
      id: string
      workspace_id: string
      name: string
      workspace_path: string
      removed: number
      created_at: string
    }>
    const hit = rows.find(
      r =>
        r.workspace_id === workspaceId ||
        r.workspace_path.trim().replace(/[\\/]+$/, '').toLowerCase() === normPath,
    )
    if (!hit) return undefined
    return {
      team: {
        id: hit.id,
        workspaceId: hit.workspace_id,
        name: hit.name,
        workspacePath: hit.workspace_path,
        createdAt: hit.created_at,
      },
      removed: hit.removed === 1,
    }
  }

  getArchivedRoleKeys(teamId: string): Set<string> {
    const rows = this.db
      .prepare('SELECT role_id, scope FROM roles_index WHERE team_id = ? AND archived = 1')
      .all(teamId) as Array<{ role_id: string; scope: string }>
    return new Set(rows.map(r => `${r.scope}:${r.role_id}`))
  }

  isRoleArchived(teamId: string, roleId: string, scope: RoleScope): boolean {
    const row = this.db
      .prepare('SELECT archived FROM roles_index WHERE team_id = ? AND role_id = ? AND scope = ?')
      .get(teamId, roleId, scope) as { archived: number } | undefined
    return Boolean(row?.archived)
  }

  getTeamTokenUsage(teamId: string): { readonly todayTokens: number; readonly totalTokens: number } {
    const day = todayKey()
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN day = ? THEN input_tokens + output_tokens ELSE 0 END), 0) AS today_tokens,
           COALESCE(SUM(input_tokens + output_tokens), 0) AS total_tokens
         FROM usage_daily
         WHERE team_id = ?`,
      )
      .get(day, teamId) as { today_tokens?: number; total_tokens?: number } | undefined
    return {
      todayTokens: Number(row?.today_tokens ?? 0),
      totalTokens: Number(row?.total_tokens ?? 0),
    }
  }

  listMembers(teamId: string): Member[] {
    const day = todayKey()
    const rows = this.db
      .prepare(
        `SELECT m.*,
                COALESCE(u.input_tokens, 0) + COALESCE(u.output_tokens, 0) AS today_tokens,
                COALESCE(
                  (SELECT SUM(ua.input_tokens + ua.output_tokens)
                   FROM usage_daily ua
                   WHERE ua.team_id = m.team_id AND ua.member_id = m.id),
                  0
                ) AS total_tokens
         FROM members m
         LEFT JOIN usage_daily u ON u.team_id = m.team_id AND u.member_id = m.id AND u.day = ?
         WHERE m.team_id = ?
         ORDER BY m.created_at ASC`,
      )
      .all(day, teamId) as Array<Record<string, unknown>>
    return rows.map(r => this.mapMemberRow(r))
  }

  getMember(memberId: string): Member | undefined {
    const day = todayKey()
    const row = this.db
      .prepare(
        `SELECT m.*,
                COALESCE(u.input_tokens, 0) + COALESCE(u.output_tokens, 0) AS today_tokens,
                COALESCE(
                  (SELECT SUM(ua.input_tokens + ua.output_tokens)
                   FROM usage_daily ua
                   WHERE ua.team_id = m.team_id AND ua.member_id = m.id),
                  0
                ) AS total_tokens
         FROM members m
         LEFT JOIN usage_daily u ON u.team_id = m.team_id AND u.member_id = m.id AND u.day = ?
         WHERE m.id = ?`,
      )
      .get(day, memberId) as Record<string, unknown> | undefined
    return row ? this.mapMemberRow(row) : undefined
  }

  getMemberByHandle(teamId: string, handle: string): Member | undefined {
    const day = todayKey()
    const row = this.db
      .prepare(
        `SELECT m.*,
                COALESCE(u.input_tokens, 0) + COALESCE(u.output_tokens, 0) AS today_tokens,
                COALESCE(
                  (SELECT SUM(ua.input_tokens + ua.output_tokens)
                   FROM usage_daily ua
                   WHERE ua.team_id = m.team_id AND ua.member_id = m.id),
                  0
                ) AS total_tokens
         FROM members m
         LEFT JOIN usage_daily u ON u.team_id = m.team_id AND u.member_id = m.id AND u.day = ?
         WHERE m.team_id = ? AND lower(m.handle) = lower(?)`,
      )
      .get(day, teamId, handle) as Record<string, unknown> | undefined
    return row ? this.mapMemberRow(row) : undefined
  }

  hasMemberHandle(teamId: string, handle: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM members WHERE team_id = ? AND lower(handle) = lower(?) LIMIT 1')
      .get(teamId, handle.trim()) as { found?: number } | undefined
    return Boolean(row?.found)
  }

  hasMemberHandleAnywhere(handle: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM members WHERE lower(handle) = lower(?) LIMIT 1')
      .get(handle.trim()) as { found?: number } | undefined
    return Boolean(row?.found)
  }

  private mapMemberRow(r: Record<string, unknown>): Member {
    return {
      id: String(r.id),
      teamId: String(r.team_id),
      memberScope: (r.member_scope ? String(r.member_scope) : 'project') as MemberScope,
      roleId: String(r.role_id),
      roleScope: String(r.role_scope) as RoleScope,
      runtime: String(r.runtime) as RuntimeKind,
      handle: String(r.handle),
      displayName: String(r.display_name),
      state: String(r.state) as MemberState,
      ...(r.dm_thread_id ? { dmThreadId: String(r.dm_thread_id) } : {}),
      ...(r.model_override ? { modelOverride: String(r.model_override) } : {}),
      ...(r.reasoning_effort ? { reasoningEffort: String(r.reasoning_effort) } : {}),
      ...(r.avatar ? { avatar: String(r.avatar) } : {}),
      configHash: String(r.config_hash),
      configStale: Boolean(r.config_stale),
      ...(r.binding_json ? { binding: JSON.parse(String(r.binding_json)) as RuntimeRef } : {}),
      ...(r.worktree_json ? { worktree: JSON.parse(String(r.worktree_json)) as WorktreeRecord } : {}),
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
      ...(r.active_run_id ? { activeRunId: String(r.active_run_id) } : {}),
      todayTokens: Number(r.today_tokens ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  listThreads(teamId: string): Thread[] {
    const rows = this.db
      .prepare('SELECT * FROM threads WHERE team_id = ? ORDER BY updated_at DESC')
      .all(teamId) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      kind: String(r.kind) as ThreadKind,
      title: String(r.title),
      participants: JSON.parse(String(r.participants_json)) as string[],
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      closed: Boolean(r.closed),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }))
  }

  getThread(threadId: string): Thread | undefined {
    const r = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as Record<string, unknown> | undefined
    if (!r) return undefined
    return {
      id: String(r.id),
      teamId: String(r.team_id),
      kind: String(r.kind) as ThreadKind,
      title: String(r.title),
      participants: JSON.parse(String(r.participants_json)) as string[],
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      closed: Boolean(r.closed),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  getMainThread(teamId: string): Thread | undefined {
    const r = this.db.prepare("SELECT * FROM threads WHERE team_id = ? AND kind = 'main' LIMIT 1").get(teamId) as Record<string, unknown> | undefined
    if (!r) return undefined
    return {
      id: String(r.id),
      teamId: String(r.team_id),
      kind: 'main',
      title: String(r.title),
      participants: JSON.parse(String(r.participants_json)) as string[],
      closed: Boolean(r.closed),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  listMessages(teamId: string, threadId?: string, limit = 200): Message[] {
    const rows = (threadId
      ? this.db
          .prepare('SELECT * FROM messages WHERE team_id = ? AND thread_id = ? ORDER BY created_at ASC LIMIT ?')
          .all(teamId, threadId, limit)
      : this.db
          .prepare('SELECT * FROM messages WHERE team_id = ? ORDER BY created_at ASC LIMIT ?')
          .all(teamId, limit)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      threadId: String(r.thread_id),
      author: String(r.author),
      body: String(r.body),
      mentions: JSON.parse(String(r.mentions_json)) as string[],
      ...(r.reply_to ? { replyTo: String(r.reply_to) } : {}),
      ...(r.run_id ? { runId: String(r.run_id) } : {}),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      createdAt: String(r.created_at),
    }))
  }

  listUnreadMessagesForMember(teamId: string, memberId: string, limit = 50): Message[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m
         LEFT JOIN message_reads mr ON mr.message_id = m.id AND mr.member_id = ?
         WHERE m.team_id = ? AND mr.message_id IS NULL AND m.author != ?
         ORDER BY m.created_at ASC
         LIMIT ?`,
      )
      .all(memberId, teamId, memberId, limit) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      threadId: String(r.thread_id),
      author: String(r.author),
      body: String(r.body),
      mentions: JSON.parse(String(r.mentions_json)) as string[],
      ...(r.reply_to ? { replyTo: String(r.reply_to) } : {}),
      ...(r.run_id ? { runId: String(r.run_id) } : {}),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      createdAt: String(r.created_at),
    }))
  }

  private mergeTaskVerificationEvidence(taskId: string, patch: VerificationEvidence | null, at: string): void {
    if (patch === null) {
      this.db.prepare('UPDATE tasks SET verification_evidence_json = NULL, updated_at = ? WHERE id = ?').run(at, taskId)
      return
    }
    const existingRow = this.db
      .prepare('SELECT verification_evidence_json FROM tasks WHERE id = ?')
      .get(taskId) as { verification_evidence_json: string | null } | undefined
    let prev: VerificationEvidence = {}
    if (existingRow?.verification_evidence_json) {
      try {
        prev = JSON.parse(existingRow.verification_evidence_json) as VerificationEvidence
      } catch {
        prev = {}
      }
    }
    const merged: VerificationEvidence = {
      ...prev,
      ...patch,
    }
    this.db
      .prepare('UPDATE tasks SET verification_evidence_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(merged), at, taskId)
  }

  private mapTaskRow(r: Record<string, unknown>): Task {
    const dependsOn = JSON.parse(String(r.depends_on_json ?? '[]')) as string[]
    const artifacts = JSON.parse(String(r.artifacts_json ?? '[]')) as string[]
    const rejectionCount = Number(r.rejection_count ?? 0)
    let verificationEvidence: VerificationEvidence | undefined
    if (r.verification_evidence_json) {
      try {
        verificationEvidence = JSON.parse(String(r.verification_evidence_json)) as VerificationEvidence
      } catch {
        verificationEvidence = undefined
      }
    }
    return {
      id: String(r.id),
      teamId: String(r.team_id),
      title: String(r.title),
      description: String(r.description),
      acceptance: String(r.acceptance),
      kind: (r.kind ? String(r.kind) : 'work') as TaskKind,
      ...(r.stage ? { stage: String(r.stage) } : {}),
      status: String(r.status) as TaskStatus,
      ...(r.owner_member_id ? { ownerMemberId: String(r.owner_member_id) } : {}),
      ...(r.reviewer_member_id ? { reviewerMemberId: String(r.reviewer_member_id) } : {}),
      ...(dependsOn.length > 0 ? { dependsOn } : {}),
      ...(artifacts.length > 0 ? { artifacts } : {}),
      workspaceMode: String(r.workspace_mode) as Task['workspaceMode'],
      threadId: String(r.thread_id),
      ...(r.branch ? { branch: String(r.branch) } : {}),
      ...(r.commit_sha ? { commitSha: String(r.commit_sha) } : {}),
      ...(r.source_branch ? { sourceBranch: String(r.source_branch) } : {}),
      ...(r.source_commit_sha ? { sourceCommitSha: String(r.source_commit_sha) } : {}),
      ...(r.merge_commit_sha ? { mergeCommitSha: String(r.merge_commit_sha) } : {}),
      ...(r.review_note ? { reviewNote: String(r.review_note) } : {}),
      ...(rejectionCount > 0 ? { rejectionCount } : {}),
      ...(verificationEvidence ? { verificationEvidence } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  listTasks(teamId: string): Task[] {
    const rows = this.db.prepare('SELECT * FROM tasks WHERE team_id = ? ORDER BY updated_at DESC').all(teamId) as Array<Record<string, unknown>>
    return rows.map(r => this.mapTaskRow(r))
  }

  getTask(taskId: string): Task | undefined {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined
    if (!r) return undefined
    return this.mapTaskRow(r)
  }

  listRuns(teamId: string, memberId?: string, limit = 100): Run[] {
    const rows = (memberId
      ? this.db.prepare('SELECT * FROM runs WHERE team_id = ? AND member_id = ? ORDER BY started_at DESC LIMIT ?').all(teamId, memberId, limit)
      : this.db.prepare('SELECT * FROM runs WHERE team_id = ? ORDER BY started_at DESC LIMIT ?').all(teamId, limit)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      memberId: String(r.member_id),
      trigger: String(r.trigger_text),
      ...(r.trigger_thread_id ? { triggerThreadId: String(r.trigger_thread_id) } : {}),
      triggerByHuman: Boolean(r.trigger_by_human),
      status: String(r.status) as RunStatus,
      ...(r.runtime_ref_json ? { runtimeRef: JSON.parse(String(r.runtime_ref_json)) as RuntimeRef } : {}),
      ...(r.final_output !== null && r.final_output !== undefined ? { finalOutput: String(r.final_output) } : {}),
      postedMessageIds: JSON.parse(String(r.posted_message_ids_json ?? '[]')) as string[],
      usage: { inputTokens: Number(r.input_tokens ?? 0), outputTokens: Number(r.output_tokens ?? 0) },
      ...(r.error_json ? { error: JSON.parse(String(r.error_json)) as RuntimeError } : {}),
      startedAt: String(r.started_at),
      ...(r.ended_at ? { endedAt: String(r.ended_at) } : {}),
    }))
  }

  getRun(runId: string): Run | undefined {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as Record<string, unknown> | undefined
    if (!r) return undefined
    return {
      id: String(r.id),
      teamId: String(r.team_id),
      memberId: String(r.member_id),
      trigger: String(r.trigger_text),
      ...(r.trigger_thread_id ? { triggerThreadId: String(r.trigger_thread_id) } : {}),
      triggerByHuman: Boolean(r.trigger_by_human),
      status: String(r.status) as RunStatus,
      ...(r.runtime_ref_json ? { runtimeRef: JSON.parse(String(r.runtime_ref_json)) as RuntimeRef } : {}),
      ...(r.final_output !== null && r.final_output !== undefined ? { finalOutput: String(r.final_output) } : {}),
      postedMessageIds: JSON.parse(String(r.posted_message_ids_json ?? '[]')) as string[],
      usage: { inputTokens: Number(r.input_tokens ?? 0), outputTokens: Number(r.output_tokens ?? 0) },
      ...(r.error_json ? { error: JSON.parse(String(r.error_json)) as RuntimeError } : {}),
      startedAt: String(r.started_at),
      ...(r.ended_at ? { endedAt: String(r.ended_at) } : {}),
    }
  }

  listPendingDeliveries(teamId?: string): Delivery[] {
    const rows = (teamId
      ? this.db.prepare("SELECT * FROM deliveries WHERE team_id = ? AND state = 'pending' ORDER BY created_at ASC").all(teamId)
      : this.db.prepare("SELECT * FROM deliveries WHERE state = 'pending' ORDER BY created_at ASC").all()) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      memberId: String(r.member_id),
      messageIds: JSON.parse(String(r.message_ids_json)) as string[],
      threadIds: JSON.parse(String(r.thread_ids_json)) as string[],
      state: String(r.state) as DeliveryState,
      attempts: Number(r.attempts ?? 0),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      ...(r.kind ? { kind: String(r.kind) as DeliveryKind } : {}),
      ...(r.priority !== null && r.priority !== undefined ? { priority: Number(r.priority) as DeliveryPriority } : {}),
      ...(r.source_actor ? { sourceActor: String(r.source_actor) } : {}),
      ...(r.source_run_id ? { sourceRunId: String(r.source_run_id) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }))
  }

  listApprovals(teamId: string, onlyPending = false): Approval[] {
    const rows = (onlyPending
      ? this.db.prepare("SELECT * FROM approvals WHERE team_id = ? AND state = 'pending' ORDER BY created_at DESC").all(teamId)
      : this.db.prepare('SELECT * FROM approvals WHERE team_id = ? ORDER BY created_at DESC LIMIT 100').all(teamId)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: String(r.id),
      teamId: String(r.team_id),
      runId: String(r.run_id),
      memberId: String(r.member_id),
      kind: String(r.kind) as Approval['kind'],
      action: String(r.action),
      summary: String(r.summary),
      ...(r.detail_json ? { detail: JSON.parse(String(r.detail_json)) as Record<string, unknown> } : {}),
      state: String(r.state) as ApprovalState,
      ...(r.decided_by ? { decidedBy: String(r.decided_by) } : {}),
      ...(r.decided_at ? { decidedAt: String(r.decided_at) } : {}),
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    }))
  }

  getSettings(teamId: string): TeamSettings {
    const row = this.db.prepare('SELECT settings_json FROM settings WHERE team_id = ?').get(teamId) as { settings_json: string } | undefined
    if (!row) return { ...DEFAULT_TEAM_SETTINGS }
    return { ...DEFAULT_TEAM_SETTINGS, ...(JSON.parse(row.settings_json) as Partial<TeamSettings>) }
  }

  listLedgerOps(teamId?: string, afterSeq = 0, limit = 500): LedgerOpRecord[] {
    const rows = (teamId
      ? this.db.prepare('SELECT * FROM ledger_ops WHERE team_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?').all(teamId, afterSeq, limit)
      : this.db.prepare('SELECT * FROM ledger_ops WHERE seq > ? ORDER BY seq ASC LIMIT ?').all(afterSeq, limit)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      seq: Number(r.seq),
      teamId: String(r.team_id),
      at: String(r.at),
      actor: String(r.actor),
      idempotencyKey: String(r.idempotency_key),
      opType: String(r.op_type) as LedgerOpType,
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      schemaVersion: Number(r.schema_version),
    }))
  }

  appendTeamSummary(entry: TeamSummaryEntry): number {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO team_summaries(
          id, team_id, kind, actor, actor_handle, stage, task_id, title, summary, artifacts_json, branch, commit_sha, breaking, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.teamId,
        entry.kind,
        entry.actor,
        entry.actorHandle,
        entry.stage ?? null,
        entry.taskId ?? null,
        entry.title,
        entry.summary,
        JSON.stringify(entry.artifacts ?? []),
        entry.branch ?? null,
        entry.commitSha ?? null,
        entry.breaking ? 1 : 0,
        entry.createdAt,
      )
    return Number(res.lastInsertRowid ?? 0)
  }

  private mapTeamSummaryRow(r: Record<string, unknown>): TeamSummaryEntry {
    const artifacts = JSON.parse(String(r.artifacts_json ?? '[]')) as string[]
    return {
      id: String(r.id),
      ...(r.seq !== undefined && r.seq !== null ? { seq: Number(r.seq) } : {}),
      teamId: String(r.team_id),
      kind: String(r.kind) as TeamSummaryKind,
      actor: String(r.actor),
      actorHandle: String(r.actor_handle),
      ...(r.stage ? { stage: String(r.stage) } : {}),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      title: String(r.title),
      summary: String(r.summary),
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(r.branch ? { branch: String(r.branch) } : {}),
      ...(r.commit_sha ? { commitSha: String(r.commit_sha) } : {}),
      ...(r.breaking ? { breaking: true } : {}),
      createdAt: String(r.created_at),
    }
  }

  listTeamSummaries(
    teamId: string,
    filter: {
      readonly limit?: number
      readonly stage?: string
      readonly memberHandle?: string
      readonly kind?: TeamSummaryKind
    } = {},
  ): TeamSummaryEntry[] {
    const limit = Math.max(1, Math.min(50, Math.floor(filter.limit ?? 20)))
    const clauses: string[] = ['team_id = ?']
    const params: Array<string | number> = [teamId]
    if (filter.stage && filter.stage.trim()) {
      clauses.push('LOWER(stage) = LOWER(?)')
      params.push(filter.stage.trim())
    }
    if (filter.memberHandle && filter.memberHandle.trim()) {
      const normalizedHandle = filter.memberHandle.trim().replace(/^@/, '')
      clauses.push('LOWER(actor_handle) = LOWER(?)')
      params.push(normalizedHandle)
    }
    if (filter.kind) {
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    params.push(limit)
    const rows = this.db
      .prepare(`SELECT rowid AS seq, * FROM team_summaries WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>
    return rows.map(r => this.mapTeamSummaryRow(r))
  }

  listTeamSummariesAfterSeq(
    teamId: string,
    afterSeq: number,
    excludeActor: string,
    kinds?: readonly TeamSummaryKind[],
    limit = 8,
  ): TeamSummaryEntry[] {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)))
    const clauses: string[] = ['team_id = ?', 'rowid > ?', 'actor != ?']
    const params: Array<string | number> = [teamId, afterSeq, excludeActor]
    if (kinds && kinds.length > 0) {
      clauses.push(`kind IN (${kinds.map(() => '?').join(', ')})`)
      params.push(...kinds)
    }
    params.push(safeLimit)
    const rows = this.db
      .prepare(`SELECT rowid AS seq, * FROM team_summaries WHERE ${clauses.join(' AND ')} ORDER BY rowid ASC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>
    return rows.map(r => this.mapTeamSummaryRow(r))
  }

  getLatestTeamSummarySeq(teamId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS max_seq FROM team_summaries WHERE team_id = ?')
      .get(teamId) as { max_seq?: number } | undefined
    return Number(row?.max_seq ?? 0)
  }

  getMemberBlackboardCursor(memberId: string): number {
    const row = this.db
      .prepare('SELECT last_seq FROM member_blackboard_cursor WHERE member_id = ?')
      .get(memberId) as { last_seq?: number } | undefined
    return Number(row?.last_seq ?? 0)
  }

  setMemberBlackboardCursor(teamId: string, memberId: string, lastSeq: number): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO member_blackboard_cursor(member_id, team_id, last_seq, updated_at)
         VALUES(?, ?, ?, ?)
         ON CONFLICT(member_id) DO UPDATE SET
           last_seq = MAX(last_seq, excluded.last_seq),
           updated_at = excluded.updated_at`,
      )
      .run(memberId, teamId, Math.max(0, Math.floor(lastSeq)), now)
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined
    return typeof row?.value === 'string' ? row.value : undefined
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)').run(key, value)
  }

  checkpointWal(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // Non-fatal if another reader temporarily holds a lock or DB is in-memory
    }
  }

  listAllTeamsIncludingRemoved(): Array<{ readonly team: Team; readonly removed: boolean }> {
    const rows = this.db
      .prepare('SELECT id, workspace_id, name, workspace_path, removed, created_at FROM teams ORDER BY created_at ASC')
      .all() as Array<{
      id: string
      workspace_id: string
      name: string
      workspace_path: string
      removed: number
      created_at: string
    }>
    return rows.map(r => ({
      team: {
        id: r.id,
        workspaceId: r.workspace_id,
        name: r.name,
        workspacePath: r.workspace_path,
        createdAt: r.created_at,
      },
      removed: r.removed === 1,
    }))
  }

  listIndexedIds(): {
    readonly memberIds: string[]
    readonly threadIds: string[]
    readonly taskIds: string[]
    readonly runIds: string[]
  } {
    const pluck = (sql: string): string[] =>
      (this.db.prepare(sql).all() as Array<{ id: string }>).map(r => String(r.id))
    return {
      memberIds: pluck('SELECT id FROM members'),
      threadIds: pluck('SELECT id FROM threads'),
      taskIds: pluck('SELECT id FROM tasks'),
      runIds: pluck('SELECT id FROM runs'),
    }
  }

  /**
   * Clean up machine-specific or interrupted runtime state when restoring/relocating/migrating
   * a project SQLite store to a new path or machine.
   */
  sanitizeForMigration(
    newWorkspacePath: string,
    opts: {
      readonly clearBindings: boolean
      readonly clearStaleWorktrees: boolean
      readonly newName?: string
      readonly newWorkspaceId?: string
    },
  ): void {
    const resolvedWs = resolve(newWorkspacePath)
    const normWs = resolvedWs.replace(/[\\/]+$/, '').toLowerCase()
    const now = new Date().toISOString()

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const teamRow = this.db.prepare('SELECT id, name, workspace_id FROM teams ORDER BY created_at ASC LIMIT 1').get() as
        | { id: string; name: string; workspace_id: string }
        | undefined
      if (teamRow) {
        this.db
          .prepare('UPDATE teams SET workspace_path = ?, removed = 0, name = COALESCE(?, name), workspace_id = COALESCE(?, workspace_id) WHERE id = ?')
          .run(resolvedWs, opts.newName?.trim() || null, opts.newWorkspaceId?.trim() || null, teamRow.id)
      }

      if (opts.clearBindings) {
        this.db.prepare('UPDATE members SET binding_json = NULL, updated_at = ?').run(now)
      }

      if (opts.clearStaleWorktrees) {
        const members = this.db.prepare('SELECT id, worktree_json FROM members WHERE worktree_json IS NOT NULL').all() as Array<{
          id: string
          worktree_json: string
        }>
        for (const m of members) {
          try {
            const wt = JSON.parse(m.worktree_json) as { path?: string }
            const wtNorm = typeof wt.path === 'string' ? resolve(wt.path).replace(/[\\/]+$/, '').toLowerCase() : ''
            const insideNewWs = wtNorm === normWs || wtNorm.startsWith(`${normWs}\\`) || wtNorm.startsWith(`${normWs}/`)
            if (!insideNewWs) {
              this.db.prepare('UPDATE members SET worktree_json = NULL, updated_at = ? WHERE id = ?').run(now, m.id)
            }
          } catch {
            this.db.prepare('UPDATE members SET worktree_json = NULL, updated_at = ? WHERE id = ?').run(now, m.id)
          }
        }
      }

      // Recover any stale running/waiting state left over from before removal or machine migration.
      const errJson = JSON.stringify({
        code: 'runtime/interrupted-on-migration',
        category: 'transport',
        message: 'Run was interrupted before project removal or migration.',
        retryable: true,
      })
      this.db
        .prepare(`UPDATE runs SET status = 'failed', error_json = COALESCE(error_json, ?), ended_at = COALESCE(ended_at, ?) WHERE status IN ('queued', 'starting', 'running', 'settling')`)
        .run(errJson, now)
      this.db
        .prepare(`UPDATE members SET state = 'idle', active_run_id = NULL, updated_at = ? WHERE state IN ('running', 'waiting_approval', 'provisioning') OR active_run_id IS NOT NULL`)
        .run(now)
      this.db
        .prepare(`UPDATE approvals SET state = 'timed_out', decided_by = 'system', decided_at = COALESCE(decided_at, ?) WHERE state = 'pending'`)
        .run(now)
      this.db
        .prepare(`UPDATE deliveries SET state = 'pending', updated_at = ? WHERE state = 'delivering'`)
        .run(now)

      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Atomically re-key every primary & foreign key inside this single-project SQLite database
   * when a user duplicates an existing project folder on the same machine (Clone Collision).
   * Guarantees 100% global ID uniqueness across all mounted projects without losing history.
   */
  rekeyProjectAtomic(params: {
    readonly newWorkspacePath: string
    readonly newWorkspaceId: string
    readonly newName?: string
  }): RekeyProjectResult {
    const resolvedWs = resolve(params.newWorkspacePath)
    const now = new Date().toISOString()

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const teamRow = this.db
        .prepare('SELECT id, name, created_at FROM teams ORDER BY created_at ASC LIMIT 1')
        .get() as { id: string; name: string; created_at: string } | undefined
      if (!teamRow) {
        throw new TeamBuddyError('team/not-found', 'Cannot re-key empty project database without a team row')
      }

      const oldTeamId = teamRow.id
      const newTeamId = `team-${randomUUID()}`

      const memberIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM members').all() as Array<{ id: string }>) {
        memberIdMap.set(r.id, `member-${randomUUID()}`)
      }

      const threadIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id, kind FROM threads').all() as Array<{ id: string; kind: string }>) {
        threadIdMap.set(
          r.id,
          r.kind === 'main' ? `thread-main-${newTeamId}` : `thread-${randomUUID()}`,
        )
      }

      const messageIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM messages').all() as Array<{ id: string }>) {
        messageIdMap.set(r.id, `msg-${randomUUID()}`)
      }

      const taskIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM tasks').all() as Array<{ id: string }>) {
        taskIdMap.set(r.id, `task-${randomUUID()}`)
      }

      const runIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM runs').all() as Array<{ id: string }>) {
        runIdMap.set(r.id, `run-${randomUUID()}`)
      }

      const deliveryIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM deliveries').all() as Array<{ id: string }>) {
        deliveryIdMap.set(r.id, `del-${randomUUID()}`)
      }

      const approvalIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM approvals').all() as Array<{ id: string }>) {
        approvalIdMap.set(r.id, `apr-${randomUUID()}`)
      }

      const summaryIdMap = new Map<string, string>()
      for (const r of this.db.prepare('SELECT id FROM team_summaries').all() as Array<{ id: string }>) {
        summaryIdMap.set(r.id, `sum-${randomUUID()}`)
      }

      const mapOrKeep = (map: Map<string, string>, val: unknown): string | null => {
        if (typeof val !== 'string' || !val) return null
        return map.get(val) ?? val
      }
      const mapJsonIdList = (map: Map<string, string>, raw: unknown): string => {
        try {
          const arr = JSON.parse(String(raw ?? '[]')) as unknown[]
          return JSON.stringify(arr.map(v => (typeof v === 'string' ? map.get(v) ?? v : v)))
        } catch {
          return '[]'
        }
      }

      // 1. teams
      this.db
        .prepare('UPDATE teams SET id = ?, workspace_id = ?, name = ?, workspace_path = ?, removed = 0 WHERE id = ?')
        .run(newTeamId, params.newWorkspaceId, params.newName?.trim() || teamRow.name, resolvedWs, oldTeamId)

      // 2. roles_index
      this.db.prepare('UPDATE roles_index SET team_id = ? WHERE team_id = ?').run(newTeamId, oldTeamId)

      // 3. members
      const memberRows = this.db.prepare('SELECT * FROM members').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM members').run()
      const insMember = this.db.prepare(
        `INSERT INTO members(
          id, team_id, member_scope, role_id, role_scope, runtime, handle, display_name, state, dm_thread_id,
          model_override, reasoning_effort, avatar, config_hash, config_stale, binding_json, worktree_json,
          consecutive_failures, last_error, active_run_id, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of memberRows) {
        const nextState =
          r.state === 'running' || r.state === 'waiting_approval' || r.state === 'provisioning'
            ? 'idle'
            : String(r.state)
        insMember.run(
          memberIdMap.get(String(r.id))!,
          newTeamId,
          String(r.member_scope ?? 'project'),
          String(r.role_id),
          String(r.role_scope),
          String(r.runtime),
          String(r.handle),
          String(r.display_name),
          nextState,
          mapOrKeep(threadIdMap, r.dm_thread_id),
          r.model_override ? String(r.model_override) : null,
          r.reasoning_effort ? String(r.reasoning_effort) : null,
          r.avatar ? String(r.avatar) : null,
          String(r.config_hash ?? ''),
          Number(r.config_stale ?? 0),
          null, // clear machine/session binding on clone
          null, // clear old worktree path on clone
          Number(r.consecutive_failures ?? 0),
          r.last_error ? String(r.last_error) : null,
          null,
          String(r.created_at),
          now,
        )
      }

      // 4. threads
      const threadRows = this.db.prepare('SELECT * FROM threads').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM threads').run()
      const insThread = this.db.prepare(
        `INSERT INTO threads(id, team_id, kind, title, participants_json, task_id, closed, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of threadRows) {
        insThread.run(
          threadIdMap.get(String(r.id))!,
          newTeamId,
          String(r.kind),
          String(r.title),
          mapJsonIdList(memberIdMap, r.participants_json),
          mapOrKeep(taskIdMap, r.task_id),
          Number(r.closed ?? 0),
          String(r.created_at),
          String(r.updated_at),
        )
      }

      // 5. messages
      const msgRows = this.db.prepare('SELECT * FROM messages').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM messages').run()
      const insMsg = this.db.prepare(
        `INSERT INTO messages(id, team_id, thread_id, author, body, mentions_json, reply_to, run_id, task_id, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of msgRows) {
        insMsg.run(
          messageIdMap.get(String(r.id))!,
          newTeamId,
          mapOrKeep(threadIdMap, r.thread_id) ?? String(r.thread_id),
          mapOrKeep(memberIdMap, r.author) ?? String(r.author),
          String(r.body),
          String(r.mentions_json ?? '[]'),
          mapOrKeep(messageIdMap, r.reply_to),
          mapOrKeep(runIdMap, r.run_id),
          mapOrKeep(taskIdMap, r.task_id),
          String(r.created_at),
        )
      }

      // 6. message_reads
      const readRows = this.db.prepare('SELECT * FROM message_reads').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM message_reads').run()
      const insRead = this.db.prepare(
        'INSERT OR IGNORE INTO message_reads(team_id, member_id, message_id, read_at) VALUES(?, ?, ?, ?)',
      )
      for (const r of readRows) {
        insRead.run(
          newTeamId,
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          mapOrKeep(messageIdMap, r.message_id) ?? String(r.message_id),
          String(r.read_at),
        )
      }

      // 7. tasks
      const taskRows = this.db.prepare('SELECT * FROM tasks').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM tasks').run()
      const insTask = this.db.prepare(
        `INSERT INTO tasks(
          id, team_id, title, description, acceptance, kind, stage, status, owner_member_id, reviewer_member_id,
          depends_on_json, artifacts_json, workspace_mode, thread_id, branch, commit_sha, source_branch,
          source_commit_sha, merge_commit_sha, review_note, rejection_count, verification_evidence_json, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of taskRows) {
        insTask.run(
          taskIdMap.get(String(r.id))!,
          newTeamId,
          String(r.title),
          String(r.description),
          String(r.acceptance),
          String(r.kind ?? 'work'),
          r.stage ? String(r.stage) : null,
          String(r.status),
          mapOrKeep(memberIdMap, r.owner_member_id),
          mapOrKeep(memberIdMap, r.reviewer_member_id),
          mapJsonIdList(taskIdMap, r.depends_on_json),
          String(r.artifacts_json ?? '[]'),
          String(r.workspace_mode),
          mapOrKeep(threadIdMap, r.thread_id) ?? String(r.thread_id),
          r.branch ? String(r.branch) : null,
          r.commit_sha ? String(r.commit_sha) : null,
          r.source_branch ? String(r.source_branch) : null,
          r.source_commit_sha ? String(r.source_commit_sha) : null,
          r.merge_commit_sha ? String(r.merge_commit_sha) : null,
          r.review_note ? String(r.review_note) : null,
          Number(r.rejection_count ?? 0),
          r.verification_evidence_json ? String(r.verification_evidence_json) : null,
          String(r.created_at),
          String(r.updated_at),
        )
      }

      // 8. runs
      const runRows = this.db.prepare('SELECT * FROM runs').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM runs').run()
      const insRun = this.db.prepare(
        `INSERT INTO runs(
          id, team_id, member_id, trigger_text, trigger_thread_id, trigger_by_human, status, runtime_ref_json,
          final_output, posted_message_ids_json, input_tokens, output_tokens, error_json, started_at, ended_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of runRows) {
        const isStaleActive =
          r.status === 'queued' || r.status === 'starting' || r.status === 'running' || r.status === 'settling'
        insRun.run(
          runIdMap.get(String(r.id))!,
          newTeamId,
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          String(r.trigger_text),
          mapOrKeep(threadIdMap, r.trigger_thread_id),
          Number(r.trigger_by_human ?? 0),
          isStaleActive ? 'failed' : String(r.status),
          r.runtime_ref_json ? String(r.runtime_ref_json) : null,
          r.final_output !== null && r.final_output !== undefined ? String(r.final_output) : null,
          mapJsonIdList(messageIdMap, r.posted_message_ids_json),
          Number(r.input_tokens ?? 0),
          Number(r.output_tokens ?? 0),
          r.error_json ? String(r.error_json) : null,
          String(r.started_at),
          r.ended_at ? String(r.ended_at) : isStaleActive ? now : null,
        )
      }

      // 9. deliveries
      const delRows = this.db.prepare('SELECT * FROM deliveries').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM deliveries').run()
      const insDel = this.db.prepare(
        `INSERT INTO deliveries(
          id, team_id, member_id, message_ids_json, thread_ids_json, state, attempts, last_error,
          task_id, kind, priority, source_actor, source_run_id, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of delRows) {
        insDel.run(
          deliveryIdMap.get(String(r.id))!,
          newTeamId,
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          mapJsonIdList(messageIdMap, r.message_ids_json),
          mapJsonIdList(threadIdMap, r.thread_ids_json),
          r.state === 'delivering' ? 'pending' : String(r.state),
          Number(r.attempts ?? 0),
          r.last_error ? String(r.last_error) : null,
          mapOrKeep(taskIdMap, r.task_id),
          r.kind ? String(r.kind) : null,
          r.priority !== null && r.priority !== undefined ? Number(r.priority) : null,
          mapOrKeep(memberIdMap, r.source_actor),
          mapOrKeep(runIdMap, r.source_run_id),
          String(r.created_at),
          String(r.updated_at),
        )
      }

      // 10. approvals
      const aprRows = this.db.prepare('SELECT * FROM approvals').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM approvals').run()
      const insApr = this.db.prepare(
        `INSERT INTO approvals(
          id, team_id, run_id, member_id, kind, action, summary, detail_json, state,
          decided_by, decided_at, expires_at, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of aprRows) {
        const isPending = r.state === 'pending'
        insApr.run(
          approvalIdMap.get(String(r.id))!,
          newTeamId,
          mapOrKeep(runIdMap, r.run_id) ?? String(r.run_id),
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          String(r.kind),
          String(r.action),
          String(r.summary),
          r.detail_json ? String(r.detail_json) : null,
          isPending ? 'timed_out' : String(r.state),
          isPending ? 'system' : r.decided_by ? String(r.decided_by) : null,
          isPending ? now : r.decided_at ? String(r.decided_at) : null,
          String(r.expires_at),
          String(r.created_at),
        )
      }

      // 11. usage_daily
      const usageRows = this.db.prepare('SELECT * FROM usage_daily').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM usage_daily').run()
      const insUsage = this.db.prepare(
        'INSERT INTO usage_daily(team_id, member_id, day, input_tokens, output_tokens) VALUES(?, ?, ?, ?, ?)',
      )
      for (const r of usageRows) {
        insUsage.run(
          newTeamId,
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          String(r.day),
          Number(r.input_tokens ?? 0),
          Number(r.output_tokens ?? 0),
        )
      }

      // 12. settings
      this.db.prepare('UPDATE settings SET team_id = ? WHERE team_id = ?').run(newTeamId, oldTeamId)

      // 13. run_events
      const evRows = this.db.prepare('SELECT * FROM run_events ORDER BY seq ASC').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM run_events').run()
      const insEv = this.db.prepare(
        'INSERT INTO run_events(run_id, team_id, member_id, kind, payload_json, at) VALUES(?, ?, ?, ?, ?, ?)',
      )
      for (const r of evRows) {
        insEv.run(
          mapOrKeep(runIdMap, r.run_id) ?? String(r.run_id),
          newTeamId,
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          String(r.kind),
          String(r.payload_json),
          String(r.at),
        )
      }

      // 14. team_summaries
      const sumRows = this.db.prepare('SELECT * FROM team_summaries ORDER BY rowid ASC').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM team_summaries').run()
      const insSum = this.db.prepare(
        `INSERT INTO team_summaries(
          id, team_id, kind, actor, actor_handle, stage, task_id, title, summary, artifacts_json, branch, commit_sha, breaking, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of sumRows) {
        insSum.run(
          summaryIdMap.get(String(r.id))!,
          newTeamId,
          String(r.kind),
          mapOrKeep(memberIdMap, r.actor) ?? String(r.actor),
          String(r.actor_handle),
          r.stage ? String(r.stage) : null,
          mapOrKeep(taskIdMap, r.task_id),
          String(r.title),
          String(r.summary),
          String(r.artifacts_json ?? '[]'),
          r.branch ? String(r.branch) : null,
          r.commit_sha ? String(r.commit_sha) : null,
          Number(r.breaking ?? 0),
          String(r.created_at),
        )
      }

      // 15. member_blackboard_cursor
      const curRows = this.db.prepare('SELECT * FROM member_blackboard_cursor').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM member_blackboard_cursor').run()
      const insCur = this.db.prepare(
        'INSERT INTO member_blackboard_cursor(member_id, team_id, last_seq, updated_at) VALUES(?, ?, ?, ?)',
      )
      for (const r of curRows) {
        insCur.run(
          mapOrKeep(memberIdMap, r.member_id) ?? String(r.member_id),
          newTeamId,
          Number(r.last_seq ?? 0),
          String(r.updated_at),
        )
      }

      // 16. ledger_ops (re-scope team_id & idempotency_key cleanly)
      const opRows = this.db.prepare('SELECT * FROM ledger_ops ORDER BY seq ASC').all() as Array<Record<string, unknown>>
      this.db.prepare('DELETE FROM ledger_ops').run()
      const insOp = this.db.prepare(
        `INSERT INTO ledger_ops(team_id, at, actor, idempotency_key, op_type, payload_json, schema_version)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const r of opRows) {
        insOp.run(
          newTeamId,
          String(r.at),
          mapOrKeep(memberIdMap, r.actor) ?? String(r.actor),
          `rekey:${newTeamId}:${String(r.seq)}:${String(r.idempotency_key)}`,
          String(r.op_type),
          String(r.payload_json),
          Number(r.schema_version ?? LEDGER_SCHEMA_VERSION),
        )
      }

      // 17. meta
      this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)').run('project_uid', newTeamId)
      this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)').run('last_workspace_path', resolvedWs)

      this.db.exec('COMMIT')
      return { oldTeamId, newTeamId, memberIdMap }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Export every row belonging to `teamId` for lossless one-time migration from a legacy
   * global multi-team SQLite database into a standalone per-project SQLite database.
   */
  exportTeamBundle(teamId: string): ExportedTeamBundle | undefined {
    const team = this.db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId) as Record<string, unknown> | undefined
    if (!team) return undefined
    const q = (sql: string): Record<string, unknown>[] =>
      this.db.prepare(sql).all(teamId) as Record<string, unknown>[]
    return {
      teamId,
      team,
      rolesIndex: q('SELECT * FROM roles_index WHERE team_id = ?'),
      members: q('SELECT * FROM members WHERE team_id = ?'),
      threads: q('SELECT * FROM threads WHERE team_id = ?'),
      messages: q('SELECT * FROM messages WHERE team_id = ?'),
      messageReads: q('SELECT * FROM message_reads WHERE team_id = ?'),
      tasks: q('SELECT * FROM tasks WHERE team_id = ?'),
      runs: q('SELECT * FROM runs WHERE team_id = ?'),
      deliveries: q('SELECT * FROM deliveries WHERE team_id = ?'),
      approvals: q('SELECT * FROM approvals WHERE team_id = ?'),
      usageDaily: q('SELECT * FROM usage_daily WHERE team_id = ?'),
      settings: q('SELECT * FROM settings WHERE team_id = ?'),
      runEvents: q('SELECT * FROM run_events WHERE team_id = ? ORDER BY seq ASC'),
      teamSummaries: q('SELECT * FROM team_summaries WHERE team_id = ? ORDER BY rowid ASC'),
      blackboardCursors: q('SELECT * FROM member_blackboard_cursor WHERE team_id = ?'),
      ledgerOps: q('SELECT * FROM ledger_ops WHERE team_id = ? ORDER BY seq ASC'),
    }
  }

  /**
   * Import an exported team bundle into a fresh per-project SQLite database atomically.
   */
  importTeamBundle(bundle: ExportedTeamBundle): void {
    const insertRows = (table: string, rows: readonly Record<string, unknown>[], skipCols: readonly string[] = []) => {
      if (rows.length === 0) return
      const skip = new Set(skipCols)
      const cols = Object.keys(rows[0]!).filter(c => !skip.has(c))
      const placeholders = cols.map(() => '?').join(', ')
      const stmt = this.db.prepare(`INSERT OR REPLACE INTO ${table}(${cols.join(', ')}) VALUES(${placeholders})`)
      for (const row of rows) {
        stmt.run(...(cols.map(c => (row[c] === undefined ? null : row[c])) as Array<string | number | null>))
      }
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      insertRows('teams', [bundle.team])
      insertRows('roles_index', bundle.rolesIndex)
      insertRows('members', bundle.members)
      insertRows('threads', bundle.threads)
      insertRows('messages', bundle.messages)
      insertRows('message_reads', bundle.messageReads)
      insertRows('tasks', bundle.tasks)
      insertRows('runs', bundle.runs)
      insertRows('deliveries', bundle.deliveries)
      insertRows('approvals', bundle.approvals)
      insertRows('usage_daily', bundle.usageDaily)
      insertRows('settings', bundle.settings)
      insertRows('run_events', bundle.runEvents, ['seq'])
      insertRows('team_summaries', bundle.teamSummaries)
      insertRows('member_blackboard_cursor', bundle.blackboardCursors)
      insertRows('ledger_ops', bundle.ledgerOps, ['seq'])
      this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)').run('project_uid', bundle.teamId)
      if (typeof bundle.team.workspace_path === 'string') {
        this.db
          .prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)')
          .run('last_workspace_path', bundle.team.workspace_path)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // ignore on in-memory or already-closed db
    }
    this.db.close()
  }
}
