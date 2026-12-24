/**
 * Federated Project-Autonomous SQLite Storage Router (`TeamBuddyStoreRouter`).
 *
 * - Each project owns its self-contained SQLite ledger & projections at:
 *     `<workspacePath>/.team-buddy/team-buddy.sqlite`
 * - The host maintains only a lightweight local registry at:
 *     `<dataDir>/registry.sqlite`
 *   storing `machine_id`, mounted project index, and legacy migration marker.
 * - Guarantees 100% global ID uniqueness across all mounted projects:
 *     * Restoring / relocating / migrating a project directory preserves its `teamId` and history.
 *     * Duplicating an active project folder on the same machine (Clone Collision) automatically
 *       re-keys every primary/foreign key atomically so two mounted projects never collide.
 * - Keeps WAL compacted via debounced idle checkpoints + explicit unmount/shutdown checkpoints
 *   so `<workspacePath>/.team-buddy/team-buddy.sqlite` stays single-file copy-safe.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_TEAM_SETTINGS,
  memberDirName,
  teamDirName,
  TeamBuddyError,
  type Approval,
  type Delivery,
  type LedgerOpRecord,
  type Member,
  type Message,
  type RoleScope,
  type Run,
  type RunEvent,
  type Task,
  type Team,
  type TeamSettings,
  type TeamSummaryEntry,
  type TeamSummaryKind,
  type Thread,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { TeamBuddyStore, type CommitOpInput, type CommitReceipt } from './storage.js'

export const PROJECT_DB_REL_PATH = '.team-buddy/team-buddy.sqlite'

export interface MountOrInitProjectResult {
  readonly team: Team
  readonly created: boolean
  readonly restored: boolean
  readonly rekeyed: boolean
  readonly migratedMachine: boolean
  readonly migratedPath: boolean
}

interface RegistryRow {
  readonly team_id: string
  readonly workspace_id: string
  readonly name: string
  readonly workspace_path: string
  readonly norm_path: string
  readonly removed: number
  readonly created_at: string
  readonly updated_at: string
}

const REGISTRY_DDL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mounted_projects (
  team_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  norm_path TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mounted_projects_norm_path ON mounted_projects(norm_path);
`

export function normalizeWorkspacePath(workspacePath: string): string {
  return resolve(workspacePath).trim().replace(/[\\/]+$/, '').toLowerCase()
}

export function projectDbPathForWorkspace(workspacePath: string): string {
  return join(resolve(workspacePath), '.team-buddy', 'team-buddy.sqlite')
}

export function projectMembersMemoryRoot(workspacePath: string): string {
  return join(resolve(workspacePath), '.team-buddy', 'members')
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

export class TeamBuddyStoreRouter {
  readonly dbPath: string
  private readonly registryDb: DatabaseSync
  private readonly machineId: string
  private readonly projectStores = new Map<string, TeamBuddyStore>()
  private readonly checkpointTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly memberToTeam = new Map<string, string>()
  private readonly threadToTeam = new Map<string, string>()
  private readonly taskToTeam = new Map<string, string>()
  private readonly runToTeam = new Map<string, string>()
  private changeVersion = 0
  private closed = false

  constructor(registryDbPath: string) {
    this.dbPath = registryDbPath
    mkdirSync(dirname(registryDbPath), { recursive: true })
    this.registryDb = new DatabaseSync(registryDbPath)
    this.registryDb.exec('PRAGMA journal_mode = WAL;')
    this.registryDb.exec('PRAGMA synchronous = NORMAL;')
    this.registryDb.exec('PRAGMA busy_timeout = 5000;')
    this.registryDb.exec(REGISTRY_DDL)

    const existingMachineId = this.getRegistryMeta('machine_id')
    if (existingMachineId) {
      this.machineId = existingMachineId
    } else {
      this.machineId = `machine-${randomUUID()}`
      this.setRegistryMeta('machine_id', this.machineId)
    }
  }

  getMachineId(): string {
    return this.machineId
  }

  getChangeVersion(): number {
    return this.changeVersion
  }

  getProjectDbPath(teamId: string): string | undefined {
    return this.projectStores.get(teamId)?.dbPath
  }

  checkIntegrity(): boolean {
    if (this.closed) return false
    try {
      const row = this.registryDb.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
      if (row?.quick_check !== 'ok') return false
      for (const store of this.projectStores.values()) {
        if (!store.checkIntegrity()) return false
      }
      return true
    } catch {
      return false
    }
  }

  private getRegistryMeta(key: string): string | undefined {
    const row = this.registryDb.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined
    return typeof row?.value === 'string' ? row.value : undefined
  }

  private setRegistryMeta(key: string, value: string): void {
    this.registryDb.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)').run(key, value)
  }

  private scheduleCheckpoint(teamId: string): void {
    if (this.closed) return
    const existing = this.checkpointTimers.get(teamId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.checkpointTimers.delete(teamId)
      const store = this.projectStores.get(teamId)
      if (store && !this.closed) {
        store.checkpointWal()
      }
    }, 5_000)
    timer.unref?.()
    this.checkpointTimers.set(teamId, timer)
  }

  private upsertRegistryProject(team: Team, removed: boolean): void {
    const now = new Date().toISOString()
    const resolvedWs = resolve(team.workspacePath)
    const normPath = normalizeWorkspacePath(resolvedWs)
    this.registryDb
      .prepare(
        `INSERT INTO mounted_projects(team_id, workspace_id, name, workspace_path, norm_path, removed, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(team_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           name = excluded.name,
           workspace_path = excluded.workspace_path,
           norm_path = excluded.norm_path,
           removed = excluded.removed,
           updated_at = excluded.updated_at`,
      )
      .run(team.id, team.workspaceId, team.name, resolvedWs, normPath, removed ? 1 : 0, team.createdAt, now)
  }

  private indexStore(teamId: string, store: TeamBuddyStore): void {
    const ids = store.listIndexedIds()
    for (const id of ids.memberIds) this.memberToTeam.set(id, teamId)
    for (const id of ids.threadIds) this.threadToTeam.set(id, teamId)
    for (const id of ids.taskIds) this.taskToTeam.set(id, teamId)
    for (const id of ids.runIds) this.runToTeam.set(id, teamId)
  }

  private unindexTeam(teamId: string): void {
    for (const [k, v] of this.memberToTeam) if (v === teamId) this.memberToTeam.delete(k)
    for (const [k, v] of this.threadToTeam) if (v === teamId) this.threadToTeam.delete(k)
    for (const [k, v] of this.taskToTeam) if (v === teamId) this.taskToTeam.delete(k)
    for (const [k, v] of this.runToTeam) if (v === teamId) this.runToTeam.delete(k)
  }

  private mountStoreInstance(team: Team, store: TeamBuddyStore): void {
    const prev = this.projectStores.get(team.id)
    if (prev && prev !== store) {
      prev.checkpointWal()
      prev.close()
    }
    this.projectStores.set(team.id, store)
    this.unindexTeam(team.id)
    this.indexStore(team.id, store)
    this.upsertRegistryProject(team, false)
  }

  /**
   * One-time lossless migration from legacy global `<dataDir>/team-buddy.sqlite`
   * into per-project `<workspacePath>/.team-buddy/team-buddy.sqlite` files.
   * Preserves the legacy database as `team-buddy.sqlite.v1.bak` for full rollback safety.
   */
  async migrateLegacyGlobalDbIfNeeded(opts: {
    readonly legacyDbPath: string
    readonly legacyTeamsDir: string
  }): Promise<{ readonly migratedTeams: readonly string[] }> {
    if (this.getRegistryMeta('legacy_migrated') === '1') {
      return { migratedTeams: [] }
    }
    if (!existsSync(opts.legacyDbPath)) {
      this.setRegistryMeta('legacy_migrated', '1')
      return { migratedTeams: [] }
    }

    const migratedTeams: string[] = []
    const legacy = new TeamBuddyStore(opts.legacyDbPath)
    try {
      const allTeams = legacy.listAllTeamsIncludingRemoved()
      for (const { team, removed } of allTeams) {
        const resolvedWs = resolve(team.workspacePath)
        if (!(await pathExists(resolvedWs))) {
          // Offline or deleted directory: record as removed in registry, preserve in .v1.bak
          this.upsertRegistryProject(team, true)
          continue
        }

        const projectDbPath = projectDbPathForWorkspace(resolvedWs)
        if (!existsSync(projectDbPath)) {
          const bundle = legacy.exportTeamBundle(team.id)
          if (bundle) {
            const projStore = new TeamBuddyStore(projectDbPath)
            try {
              projStore.importTeamBundle(bundle)
              projStore.setMeta('project_uid', team.id)
              projStore.setMeta('last_machine_id', this.machineId)
              projStore.setMeta('last_workspace_path', resolvedWs)
              projStore.setMeta('storage_layout', 'project-autonomous-v1')
              projStore.checkpointWal()
            } finally {
              projStore.close()
            }
          }
        }

        // Copy legacy member private memory (`memory.md`, `notes/`) into `<workspace>/.team-buddy/members/`.
        const legacyMembersDir = join(opts.legacyTeamsDir, teamDirName(team.id), 'members')
        if (await pathExists(legacyMembersDir)) {
          const targetMembersDir = projectMembersMemoryRoot(resolvedWs)
          await mkdir(targetMembersDir, { recursive: true })
          try {
            const entries = await readdir(legacyMembersDir, { withFileTypes: true })
            for (const entry of entries) {
              if (!entry.isDirectory()) continue
              const srcMemberDir = join(legacyMembersDir, entry.name)
              const dstMemberDir = join(targetMembersDir, entry.name)
              await mkdir(dstMemberDir, { recursive: true })
              const srcMem = join(srcMemberDir, 'memory.md')
              const dstMem = join(dstMemberDir, 'memory.md')
              if ((await pathExists(srcMem)) && !(await pathExists(dstMem))) {
                await cp(srcMem, dstMem, { force: false })
              }
              const srcNotes = join(srcMemberDir, 'notes')
              const dstNotes = join(dstMemberDir, 'notes')
              if (await pathExists(srcNotes)) {
                await cp(srcNotes, dstNotes, { recursive: true, force: false })
              }
            }
          } catch {
            // Non-fatal best-effort memory copy
          }
        }

        this.upsertRegistryProject(team, removed)
        migratedTeams.push(team.id)
      }
      legacy.checkpointWal()
    } finally {
      legacy.close()
    }

    // Rename legacy global database to `.v1.bak` (never delete user history).
    const backupPath = `${opts.legacyDbPath}.v1.bak`
    try {
      if (!existsSync(backupPath)) {
        await rename(opts.legacyDbPath, backupPath)
      } else {
        await rename(opts.legacyDbPath, `${opts.legacyDbPath}.v1-${Date.now()}.bak`)
      }
      await rm(`${opts.legacyDbPath}-wal`, { force: true }).catch(() => undefined)
      await rm(`${opts.legacyDbPath}-shm`, { force: true }).catch(() => undefined)
    } catch {
      // If rename fails on locked file, leave intact and still mark migrated once files exist
    }
    this.setRegistryMeta('legacy_migrated', '1')
    return { migratedTeams }
  }

  /**
   * Mount all non-removed projects recorded in `<dataDir>/registry.sqlite` on startup.
   */
  mountAllActiveProjects(): Team[] {
    const rows = this.registryDb
      .prepare('SELECT * FROM mounted_projects WHERE removed = 0 ORDER BY created_at ASC')
      .all() as unknown as RegistryRow[]
    const mounted: Team[] = []
    for (const row of rows) {
      const resolvedWs = resolve(row.workspace_path)
      const projectDbPath = projectDbPathForWorkspace(resolvedWs)
      if (!existsSync(projectDbPath)) {
        continue
      }
      try {
        const store = new TeamBuddyStore(projectDbPath)
        const team = store.getTeam(row.team_id) ?? store.listTeams()[0]
        if (!team) {
          store.close()
          continue
        }
        store.setMeta('project_uid', team.id)
        store.setMeta('last_machine_id', this.machineId)
        store.setMeta('last_workspace_path', resolvedWs)
        this.mountStoreInstance(team, store)
        mounted.push(team)
      } catch {
        // Isolate a single corrupted or inaccessible workspace DB from blocking other projects.
      }
    }
    return mounted
  }

  /**
   * Mount an existing project-autonomous SQLite store (restoring, relocating, or re-keying on clone)
   * or initialize a brand-new per-project SQLite database under `<workspacePath>/.team-buddy/`.
   */
  async mountOrInitProject(params: {
    readonly workspaceId: string
    readonly name: string
    readonly workspacePath: string
    readonly requestId?: string
  }): Promise<MountOrInitProjectResult> {
    const resolvedWs = resolve(params.workspacePath)
    const normPath = normalizeWorkspacePath(resolvedWs)

    // 1. Already mounted active project at this exact workspace path?
    for (const store of this.projectStores.values()) {
      for (const t of store.listTeams()) {
        if (normalizeWorkspacePath(t.workspacePath) === normPath || t.workspaceId === params.workspaceId) {
          return {
            team: t,
            created: false,
            restored: false,
            rekeyed: false,
            migratedMachine: false,
            migratedPath: false,
          }
        }
      }
    }

    const projectDbPath = projectDbPathForWorkspace(resolvedWs)
    const hasExistingDb = existsSync(projectDbPath)

    if (hasExistingDb) {
      const store = new TeamBuddyStore(projectDbPath)
      const existingRec = store.listAllTeamsIncludingRemoved()[0]

      if (existingRec) {
        const existingTeamId = existingRec.team.id
        const regRow = this.registryDb
          .prepare('SELECT * FROM mounted_projects WHERE team_id = ?')
          .get(existingTeamId) as unknown as RegistryRow | undefined

        // Clone Collision check: does another ACTIVE mounted project at a different still-existing path own this teamId?
        const isCloneCollision =
          Boolean(regRow) &&
          regRow!.removed === 0 &&
          regRow!.norm_path !== normPath &&
          existsSync(regRow!.workspace_path)

        if (isCloneCollision) {
          const rekeyRes = store.rekeyProjectAtomic({
            newWorkspacePath: resolvedWs,
            newWorkspaceId: params.workspaceId,
            newName: params.name.trim() || existingRec.team.name,
          })

          // Rename per-member private memory dirs to match the newly generated member IDs.
          const membersRoot = projectMembersMemoryRoot(resolvedWs)
          if (await pathExists(membersRoot)) {
            for (const [oldMemberId, newMemberId] of rekeyRes.memberIdMap) {
              const oldDir = join(membersRoot, memberDirName(oldMemberId))
              const newDir = join(membersRoot, memberDirName(newMemberId))
              if ((await pathExists(oldDir)) && !(await pathExists(newDir))) {
                try {
                  await rename(oldDir, newDir)
                } catch {
                  // best-effort rename
                }
              }
            }
          }

          store.setMeta('project_uid', rekeyRes.newTeamId)
          store.setMeta('last_machine_id', this.machineId)
          store.setMeta('last_workspace_path', resolvedWs)
          store.setMeta('storage_layout', 'project-autonomous-v1')
          store.checkpointWal()

          const clonedTeam = store.getTeam(rekeyRes.newTeamId)!
          this.mountStoreInstance(clonedTeam, store)
          this.changeVersion += 1
          return {
            team: clonedTeam,
            created: false,
            restored: true,
            rekeyed: true,
            migratedMachine: true,
            migratedPath: true,
          }
        }

        // Restore / Relocate / Cross-Machine Migration: preserve teamId and all project data!
        const lastMachineId = store.getMeta('last_machine_id')
        const lastWorkspacePath = store.getMeta('last_workspace_path') ?? existingRec.team.workspacePath
        const migratedPath = normalizeWorkspacePath(lastWorkspacePath) !== normPath
        const migratedMachine = Boolean(lastMachineId && lastMachineId !== this.machineId)

        // If an older mounted instance for this teamId pointed to a vanished old path, detach it first.
        if (this.projectStores.has(existingTeamId)) {
          const oldStore = this.projectStores.get(existingTeamId)!
          if (oldStore !== store) {
            oldStore.close()
          }
          this.projectStores.delete(existingTeamId)
          this.unindexTeam(existingTeamId)
        }

        store.sanitizeForMigration(resolvedWs, {
          clearBindings: migratedMachine || migratedPath,
          clearStaleWorktrees: migratedMachine || migratedPath,
          // Preserve original project name when restoring; fallback to user input only if empty.
          newName: existingRec.team.name || params.name.trim(),
          newWorkspaceId: existingRec.team.workspaceId || params.workspaceId,
        })
        store.setMeta('project_uid', existingTeamId)
        store.setMeta('last_machine_id', this.machineId)
        store.setMeta('last_workspace_path', resolvedWs)
        store.setMeta('storage_layout', 'project-autonomous-v1')
        store.checkpointWal()

        const restoredTeam = store.getTeam(existingTeamId)!
        this.mountStoreInstance(restoredTeam, store)
        this.changeVersion += 1
        return {
          team: restoredTeam,
          created: false,
          restored: true,
          rekeyed: false,
          migratedMachine,
          migratedPath,
        }
      }

      // Empty SQLite file existed with no team row -> initialize cleanly inside it
      return this.initializeFreshInStore(store, resolvedWs, params)
    }

    const store = new TeamBuddyStore(projectDbPath)
    return this.initializeFreshInStore(store, resolvedWs, params)
  }

  private initializeFreshInStore(
    store: TeamBuddyStore,
    resolvedWs: string,
    params: { readonly workspaceId: string; readonly name: string; readonly requestId?: string },
  ): MountOrInitProjectResult {
    const teamId = `team-${randomUUID()}`
    const mainThreadId = `thread-main-${teamId}`
    store.commitOp({
      teamId,
      actor: 'human',
      idempotencyKey: params.requestId ?? `init-team:${params.workspaceId}:${teamId}`,
      opType: 'team/initialized',
      payload: {
        workspaceId: params.workspaceId,
        name: params.name,
        workspacePath: resolvedWs,
        mainThreadId,
      },
    })
    store.setMeta('project_uid', teamId)
    store.setMeta('last_machine_id', this.machineId)
    store.setMeta('last_workspace_path', resolvedWs)
    store.setMeta('storage_layout', 'project-autonomous-v1')
    store.checkpointWal()

    const team = store.getTeam(teamId)!
    this.mountStoreInstance(team, store)
    this.changeVersion += 1
    return {
      team,
      created: true,
      restored: false,
      rekeyed: false,
      migratedMachine: false,
      migratedPath: false,
    }
  }

  /**
   * Unmount a project cleanly: mark removed in local DB + registry, compact WAL to single file,
   * and close its SQLite handle so the folder can be moved/copied immediately on Windows.
   */
  unmountProject(teamId: string, requestId?: string): void {
    const timer = this.checkpointTimers.get(teamId)
    if (timer) {
      clearTimeout(timer)
      this.checkpointTimers.delete(teamId)
    }

    const store = this.projectStores.get(teamId)
    if (store) {
      try {
        store.commitOp({
          teamId,
          actor: 'human',
          idempotencyKey: requestId ?? `remove-team:${teamId}:${Date.now()}`,
          opType: 'team/removed',
          payload: { teamId },
        })
      } catch {
        // non-fatal if already marked removed
      }
      store.checkpointWal()
      store.close()
      this.projectStores.delete(teamId)
    }

    this.unindexTeam(teamId)
    const now = new Date().toISOString()
    this.registryDb
      .prepare('UPDATE mounted_projects SET removed = 1, updated_at = ? WHERE team_id = ?')
      .run(now, teamId)
    this.changeVersion += 1
  }

  private requireStoreForTeam(teamId: string): TeamBuddyStore {
    const store = this.projectStores.get(teamId)
    if (!store) {
      throw new TeamBuddyError('team/not-found', `Project store for team "${teamId}" is not mounted`)
    }
    return store
  }

  private resolveStoreByMemberId(memberId: string): TeamBuddyStore | undefined {
    const teamId = this.memberToTeam.get(memberId)
    if (teamId) {
      const store = this.projectStores.get(teamId)
      if (store) return store
    }
    for (const [tid, store] of this.projectStores) {
      if (store.getMember(memberId)) {
        this.memberToTeam.set(memberId, tid)
        return store
      }
    }
    return undefined
  }

  private resolveStoreByThreadId(threadId: string): TeamBuddyStore | undefined {
    const teamId = this.threadToTeam.get(threadId)
    if (teamId) {
      const store = this.projectStores.get(teamId)
      if (store) return store
    }
    for (const [tid, store] of this.projectStores) {
      if (store.getThread(threadId)) {
        this.threadToTeam.set(threadId, tid)
        return store
      }
    }
    return undefined
  }

  private resolveStoreByTaskId(taskId: string): TeamBuddyStore | undefined {
    const teamId = this.taskToTeam.get(taskId)
    if (teamId) {
      const store = this.projectStores.get(teamId)
      if (store) return store
    }
    for (const [tid, store] of this.projectStores) {
      if (store.getTask(taskId)) {
        this.taskToTeam.set(taskId, tid)
        return store
      }
    }
    return undefined
  }

  private resolveStoreByRunId(runId: string): TeamBuddyStore | undefined {
    const teamId = this.runToTeam.get(runId)
    if (teamId) {
      const store = this.projectStores.get(teamId)
      if (store) return store
    }
    for (const [tid, store] of this.projectStores) {
      if (store.getRun(runId)) {
        this.runToTeam.set(runId, tid)
        return store
      }
    }
    return undefined
  }

  // ---- TeamBuddyStore-compatible federated API ----

  commitOp(input: CommitOpInput): CommitReceipt {
    const store = this.requireStoreForTeam(input.teamId)
    const receipt = store.commitOp(input)
    if (receipt.committed) {
      this.changeVersion += 1
      const p = input.payload
      if (input.opType === 'member/added' && typeof p.memberId === 'string') {
        this.memberToTeam.set(p.memberId, input.teamId)
      } else if (input.opType === 'member/deleted' && typeof p.memberId === 'string') {
        this.memberToTeam.delete(p.memberId)
        if (typeof p.dmThreadId === 'string') this.threadToTeam.delete(p.dmThreadId)
      } else if (input.opType === 'thread/started' && typeof p.threadId === 'string') {
        this.threadToTeam.set(p.threadId, input.teamId)
      } else if (input.opType === 'thread/deleted' && typeof p.threadId === 'string') {
        this.threadToTeam.delete(p.threadId)
      } else if (input.opType === 'task/created' && typeof p.taskId === 'string') {
        this.taskToTeam.set(p.taskId, input.teamId)
      } else if (input.opType === 'task/deleted' && typeof p.taskId === 'string') {
        this.taskToTeam.delete(p.taskId)
      } else if (input.opType === 'run/started' && typeof p.runId === 'string') {
        this.runToTeam.set(p.runId, input.teamId)
      }
      this.scheduleCheckpoint(input.teamId)
    }
    return {
      ...receipt,
      changeVersion: this.changeVersion,
    }
  }

  appendRunEvent(event: Omit<RunEvent, 'seq' | 'at'> & { at?: string }): number {
    const store = this.projectStores.get(event.teamId)
    if (!store) return 0
    const seq = store.appendRunEvent(event)
    this.runToTeam.set(event.runId, event.teamId)
    this.scheduleCheckpoint(event.teamId)
    return seq
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 200): RunEvent[] {
    const store = this.resolveStoreByRunId(runId)
    return store ? store.listRunEvents(runId, afterSeq, limit) : []
  }

  pruneOldRunEvents(retentionDays: number): number {
    let total = 0
    for (const store of this.projectStores.values()) {
      total += store.pruneOldRunEvents(retentionDays)
    }
    return total
  }

  recoverInterruptedRuns(): number {
    let total = 0
    for (const [teamId, store] of this.projectStores) {
      const recovered = store.recoverInterruptedRuns()
      if (recovered > 0) {
        total += recovered
        this.scheduleCheckpoint(teamId)
      }
    }
    if (total > 0) this.changeVersion += 1
    return total
  }

  listTeams(): Team[] {
    const teams: Team[] = []
    for (const store of this.projectStores.values()) {
      teams.push(...store.listTeams())
    }
    return teams.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  getTeam(teamId: string): Team | undefined {
    return this.projectStores.get(teamId)?.getTeam(teamId)
  }

  getTeamByWorkspaceId(workspaceId: string): Team | undefined {
    for (const store of this.projectStores.values()) {
      const hit = store.getTeamByWorkspaceId(workspaceId)
      if (hit) return hit
    }
    return undefined
  }

  findTeamRecordByWorkspace(
    workspaceId: string,
    workspacePath: string,
  ): { readonly team: Team; readonly removed: boolean } | undefined {
    const normPath = normalizeWorkspacePath(workspacePath)
    const row = this.registryDb
      .prepare('SELECT * FROM mounted_projects WHERE workspace_id = ? OR norm_path = ? ORDER BY created_at ASC LIMIT 1')
      .get(workspaceId, normPath) as unknown as RegistryRow | undefined
    if (!row) return undefined
    return {
      team: {
        id: row.team_id,
        workspaceId: row.workspace_id,
        name: row.name,
        workspacePath: row.workspace_path,
        createdAt: row.created_at,
      },
      removed: row.removed === 1,
    }
  }

  getArchivedRoleKeys(teamId: string): Set<string> {
    return this.projectStores.get(teamId)?.getArchivedRoleKeys(teamId) ?? new Set<string>()
  }

  isRoleArchived(teamId: string, roleId: string, scope: RoleScope): boolean {
    return this.projectStores.get(teamId)?.isRoleArchived(teamId, roleId, scope) ?? false
  }

  getTeamTokenUsage(teamId: string): { readonly todayTokens: number; readonly totalTokens: number } {
    return this.projectStores.get(teamId)?.getTeamTokenUsage(teamId) ?? { todayTokens: 0, totalTokens: 0 }
  }

  listMembers(teamId: string): Member[] {
    return this.projectStores.get(teamId)?.listMembers(teamId) ?? []
  }

  getMember(memberId: string): Member | undefined {
    return this.resolveStoreByMemberId(memberId)?.getMember(memberId)
  }

  getMemberByHandle(teamId: string, handle: string): Member | undefined {
    return this.projectStores.get(teamId)?.getMemberByHandle(teamId, handle)
  }

  hasMemberHandle(teamId: string, handle: string): boolean {
    return this.projectStores.get(teamId)?.hasMemberHandle(teamId, handle) ?? false
  }

  hasMemberHandleAnywhere(handle: string): boolean {
    for (const store of this.projectStores.values()) {
      if (store.hasMemberHandleAnywhere(handle)) return true
    }
    return false
  }

  listThreads(teamId: string): Thread[] {
    return this.projectStores.get(teamId)?.listThreads(teamId) ?? []
  }

  getThread(threadId: string): Thread | undefined {
    return this.resolveStoreByThreadId(threadId)?.getThread(threadId)
  }

  getMainThread(teamId: string): Thread | undefined {
    return this.projectStores.get(teamId)?.getMainThread(teamId)
  }

  listMessages(teamId: string, threadId?: string, limit = 200): Message[] {
    return this.projectStores.get(teamId)?.listMessages(teamId, threadId, limit) ?? []
  }

  listUnreadMessagesForMember(teamId: string, memberId: string, limit = 50): Message[] {
    return this.projectStores.get(teamId)?.listUnreadMessagesForMember(teamId, memberId, limit) ?? []
  }

  listTasks(teamId: string): Task[] {
    return this.projectStores.get(teamId)?.listTasks(teamId) ?? []
  }

  getTask(taskId: string): Task | undefined {
    return this.resolveStoreByTaskId(taskId)?.getTask(taskId)
  }

  listRuns(teamId: string, memberId?: string, limit = 100): Run[] {
    return this.projectStores.get(teamId)?.listRuns(teamId, memberId, limit) ?? []
  }

  getRun(runId: string): Run | undefined {
    return this.resolveStoreByRunId(runId)?.getRun(runId)
  }

  listPendingDeliveries(teamId?: string): Delivery[] {
    if (teamId) {
      return this.projectStores.get(teamId)?.listPendingDeliveries(teamId) ?? []
    }
    const all: Delivery[] = []
    for (const store of this.projectStores.values()) {
      all.push(...store.listPendingDeliveries())
    }
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  listApprovals(teamId: string, onlyPending = false): Approval[] {
    return this.projectStores.get(teamId)?.listApprovals(teamId, onlyPending) ?? []
  }

  getSettings(teamId: string): TeamSettings {
    return this.projectStores.get(teamId)?.getSettings(teamId) ?? { ...DEFAULT_TEAM_SETTINGS }
  }

  listLedgerOps(teamId?: string, afterSeq = 0, limit = 500): LedgerOpRecord[] {
    if (teamId) {
      return this.projectStores.get(teamId)?.listLedgerOps(teamId, afterSeq, limit) ?? []
    }
    const all: LedgerOpRecord[] = []
    for (const store of this.projectStores.values()) {
      all.push(...store.listLedgerOps(undefined, afterSeq, limit))
    }
    return all.sort((a, b) => a.at.localeCompare(b.at)).slice(0, limit)
  }

  appendTeamSummary(entry: TeamSummaryEntry): number {
    const store = this.projectStores.get(entry.teamId)
    if (!store) return 0
    const seq = store.appendTeamSummary(entry)
    this.scheduleCheckpoint(entry.teamId)
    return seq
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
    return this.projectStores.get(teamId)?.listTeamSummaries(teamId, filter) ?? []
  }

  listTeamSummariesAfterSeq(
    teamId: string,
    afterSeq: number,
    excludeActor: string,
    kinds?: readonly TeamSummaryKind[],
    limit = 8,
  ): TeamSummaryEntry[] {
    return this.projectStores.get(teamId)?.listTeamSummariesAfterSeq(teamId, afterSeq, excludeActor, kinds, limit) ?? []
  }

  getLatestTeamSummarySeq(teamId: string): number {
    return this.projectStores.get(teamId)?.getLatestTeamSummarySeq(teamId) ?? 0
  }

  getMemberBlackboardCursor(memberId: string): number {
    return this.resolveStoreByMemberId(memberId)?.getMemberBlackboardCursor(memberId) ?? 0
  }

  setMemberBlackboardCursor(teamId: string, memberId: string, lastSeq: number): void {
    const store = this.projectStores.get(teamId)
    if (!store) return
    store.setMemberBlackboardCursor(teamId, memberId, lastSeq)
    this.scheduleCheckpoint(teamId)
  }

  checkpointAll(): void {
    for (const store of this.projectStores.values()) {
      store.checkpointWal()
    }
    try {
      this.registryDb.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // ignore
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const timer of this.checkpointTimers.values()) {
      clearTimeout(timer)
    }
    this.checkpointTimers.clear()
    for (const store of this.projectStores.values()) {
      store.close()
    }
    this.projectStores.clear()
    this.memberToTeam.clear()
    this.threadToTeam.clear()
    this.taskToTeam.clear()
    this.runToTeam.clear()
    try {
      this.registryDb.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // ignore
    }
    this.registryDb.close()
  }
}
