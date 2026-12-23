/**
 * Cooperative soft file-lease manager (`tb_file_lock` / `tb_file_unlock`) and
 * zero-intrusion concurrent write conflict detector with automatic pre-overwrite backup.
 *
 * Strictly scoped to shared physical directories (non-Git or `shared` mode).
 * Independent Git worktree members have isolated directories and never invoke
 * conflict snapshots or cross-member file locks.
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { assertInsideRoot } from '@dsh-team-buddy/dsh-team-buddy/shared'

const DEFAULT_LEASE_TTL_MS = 5 * 60 * 1000
const MIN_LEASE_TTL_MS = 10_000
const MAX_LEASE_TTL_MS = 15 * 60 * 1000
const MAX_WAIT_MS = 30_000

const IGNORED_SCAN_DIRS = new Set([
  '.git',
  '.team-buddy',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
])

const MAX_SCAN_FILES = 2000
const MAX_BACKUP_FILE_BYTES = 20 * 1024 * 1024
const MAX_CAPTURED_FILES_PER_RUN = 20

function normalizePathKey(absPath: string): string {
  const resolved = resolve(absPath).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function normalizeRelPath(dirRoot: string, absPath: string): string {
  return relative(resolve(dirRoot), resolve(absPath)).replaceAll('\\', '/')
}

function sanitizeBackupSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'file'
}

export interface FileLeaseRecord {
  readonly lockKey: string
  readonly absPath: string
  readonly dirKey: string
  readonly relPath: string
  readonly teamId: string
  readonly memberId: string
  readonly handle: string
  readonly runId?: string
  readonly reason?: string
  readonly acquiredAt: string
  readonly expiresAt: string
  readonly expiresAtMs: number
}

export type AcquireFileLeaseResult =
  | {
      readonly acquired: true
      readonly renewed: boolean
      readonly path: string
      readonly lease: FileLeaseRecord
    }
  | {
      readonly acquired: false
      readonly path: string
      readonly heldBy: {
        readonly memberId: string
        readonly handle: string
        readonly runId?: string
        readonly reason?: string
        readonly acquiredAt: string
        readonly expiresAt: string
      }
    }

export class SharedFileLeaseManager {
  private readonly leases = new Map<string, FileLeaseRecord>()
  private readonly waiters = new Map<string, Set<() => void>>()

  private reapExpired(nowMs = Date.now()): void {
    for (const [key, lease] of [...this.leases.entries()]) {
      if (lease.expiresAtMs <= nowMs) {
        this.leases.delete(key)
        this.notifyWaiters(key)
      }
    }
  }

  private notifyWaiters(lockKey: string): void {
    const set = this.waiters.get(lockKey)
    if (!set || set.size === 0) return
    this.waiters.delete(lockKey)
    for (const wake of set) {
      wake()
    }
  }

  private waitForChange(lockKey: string, timeoutMs: number): Promise<void> {
    if (timeoutMs <= 0) return Promise.resolve()
    return new Promise(resolveWait => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const set = this.waiters.get(lockKey)
        if (set) {
          set.delete(done)
          if (set.size === 0) this.waiters.delete(lockKey)
        }
        resolveWait()
      }
      const timer = setTimeout(done, timeoutMs)
      let set = this.waiters.get(lockKey)
      if (!set) {
        set = new Set()
        this.waiters.set(lockKey, set)
      }
      set.add(done)
    })
  }

  async acquire(params: {
    readonly dirRoot: string
    readonly relPath: string
    readonly teamId: string
    readonly memberId: string
    readonly handle: string
    readonly runId?: string
    readonly reason?: string
    readonly ttlMs?: number
    readonly waitMs?: number
  }): Promise<AcquireFileLeaseResult> {
    const resolvedRoot = resolve(params.dirRoot)
    const trimmedPath = params.relPath.trim()
    if (!trimmedPath) {
      throw new Error('path is required for tb_file_lock')
    }
    const absPath = assertInsideRoot(resolvedRoot, resolve(resolvedRoot, trimmedPath))
    const relPath = normalizeRelPath(resolvedRoot, absPath)
    const lockKey = normalizePathKey(absPath)
    const dirKey = normalizePathKey(resolvedRoot)

    const ttlMs = Math.min(
      MAX_LEASE_TTL_MS,
      Math.max(MIN_LEASE_TTL_MS, Math.floor(params.ttlMs ?? DEFAULT_LEASE_TTL_MS)),
    )
    const waitMs = Math.min(MAX_WAIT_MS, Math.max(0, Math.floor(params.waitMs ?? 0)))
    const deadlineMs = Date.now() + waitMs

    while (true) {
      const nowMs = Date.now()
      this.reapExpired(nowMs)

      const existing = this.leases.get(lockKey)
      if (!existing || existing.memberId === params.memberId) {
        const renewed = existing !== undefined
        const next: FileLeaseRecord = {
          lockKey,
          absPath,
          dirKey,
          relPath,
          teamId: params.teamId,
          memberId: params.memberId,
          handle: params.handle,
          ...(params.runId ? { runId: params.runId } : {}),
          ...(params.reason?.trim() ? { reason: params.reason.trim() } : existing?.reason ? { reason: existing.reason } : {}),
          acquiredAt: existing?.acquiredAt ?? new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + ttlMs).toISOString(),
          expiresAtMs: nowMs + ttlMs,
        }
        this.leases.set(lockKey, next)
        return {
          acquired: true,
          renewed,
          path: relPath,
          lease: next,
        }
      }

      const remainingWait = deadlineMs - nowMs
      if (remainingWait <= 0) {
        return {
          acquired: false,
          path: relPath,
          heldBy: {
            memberId: existing.memberId,
            handle: existing.handle,
            ...(existing.runId ? { runId: existing.runId } : {}),
            ...(existing.reason ? { reason: existing.reason } : {}),
            acquiredAt: existing.acquiredAt,
            expiresAt: existing.expiresAt,
          },
        }
      }

      const untilExpiry = Math.max(1, existing.expiresAtMs - nowMs)
      await this.waitForChange(lockKey, Math.min(remainingWait, untilExpiry))
    }
  }

  release(params: {
    readonly dirRoot: string
    readonly relPath: string
    readonly memberId: string
  }): { readonly released: boolean; readonly path: string; readonly heldByHandle?: string } {
    this.reapExpired()
    const resolvedRoot = resolve(params.dirRoot)
    const absPath = assertInsideRoot(resolvedRoot, resolve(resolvedRoot, params.relPath.trim()))
    const relPath = normalizeRelPath(resolvedRoot, absPath)
    const lockKey = normalizePathKey(absPath)

    const existing = this.leases.get(lockKey)
    if (!existing) {
      return { released: false, path: relPath }
    }
    if (existing.memberId !== params.memberId) {
      return { released: false, path: relPath, heldByHandle: existing.handle }
    }
    this.leases.delete(lockKey)
    this.notifyWaiters(lockKey)
    return { released: true, path: relPath }
  }

  releaseAllForMember(memberId: string, runId?: string): number {
    this.reapExpired()
    let released = 0
    for (const [key, lease] of [...this.leases.entries()]) {
      if (lease.memberId !== memberId) continue
      if (runId && lease.runId && lease.runId !== runId) continue
      this.leases.delete(key)
      this.notifyWaiters(key)
      released++
    }
    return released
  }

  listActiveLeases(dirRoot?: string): FileLeaseRecord[] {
    this.reapExpired()
    const filterKey = dirRoot ? normalizePathKey(dirRoot) : undefined
    const out: FileLeaseRecord[] = []
    for (const lease of this.leases.values()) {
      if (filterKey && lease.dirKey !== filterKey) continue
      out.push(lease)
    }
    return out
  }

  clear(): void {
    const keys = [...this.waiters.keys()]
    this.leases.clear()
    for (const k of keys) {
      this.notifyWaiters(k)
    }
  }
}

interface FileStatEntry {
  readonly mtimeMs: number
  readonly size: number
}

export interface SharedRunToolCallInfo {
  readonly callId?: string
  readonly name: string
  readonly inputDigest?: string
  readonly summary?: string
}

export interface SharedRunToolResultInfo {
  readonly callId?: string
  readonly ok: boolean
  readonly summary?: string
}

interface PendingToolCall {
  readonly kind: 'explicit_write' | 'opaque_write' | 'readonly'
  readonly relPath?: string
}

interface ActiveSharedRun {
  readonly runId: string
  readonly dirKey: string
  readonly dirPath: string
  readonly memberId: string
  readonly handle: string
  readonly startedAtMs: number
  readonly startSnapshot: Map<string, FileStatEntry>
  hadConcurrentOverlap: boolean
  observedToolCalls: number
  readonly pendingTools: Map<string, PendingToolCall>
  readonly explicitWritePaths: Set<string>
  readonly lockedRelPaths: Set<string>
  opaqueWriteToolCount: number
}

const READONLY_TOOL_NAMES = new Set([
  'read',
  'read_file',
  'read_image',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'grep',
  'grep_search',
  'glob',
  'find',
  'find_by_name',
  'ls',
  'list_dir',
  'web_search',
  'web_fetch',
  'search_web',
  'read_url_content',
  'skill',
  'usermessage',
  'reasoning',
  'mcptoolcall',
])

const EXPLICIT_WRITE_TOOL_NAMES = new Set([
  'write',
  'edit',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'delete_file',
  'str_replace_editor',
])

function tryResolveInsideDir(dirPath: string, rawPath: string): string | undefined {
  let cleaned = rawPath.trim().replace(/^["']|["']$/g, '')
  if (!cleaned) return undefined
  // Normalize Antigravity-style "/F:/foo/bar" Windows paths
  if (/^\/[a-zA-Z]:[\\/]/.test(cleaned)) {
    cleaned = cleaned.slice(1)
  }
  try {
    const resolvedRoot = resolve(dirPath)
    const abs = assertInsideRoot(resolvedRoot, resolve(resolvedRoot, cleaned))
    return normalizeRelPath(resolvedRoot, abs)
  } catch {
    return undefined
  }
}

function extractPathFromDigest(digest?: string): string | undefined {
  if (!digest) return undefined
  try {
    const parsed = JSON.parse(digest) as Record<string, unknown>
    for (const key of ['file_path', 'filePath', 'path', 'TargetFile', 'AbsolutePath']) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) {
        return parsed[key]
      }
    }
  } catch {
    // Digest may be truncated JSON; fall back to regex extraction
    const match = /"(?:file_path|filePath|path|TargetFile|AbsolutePath)"\s*:\s*"((?:\\.|[^"\\])+)"/.exec(digest)
    if (match?.[1]) {
      try {
        return JSON.parse(`"${match[1]}"`) as string
      } catch {
        return match[1].replaceAll('\\\\', '\\')
      }
    }
  }
  return undefined
}

function classifyToolCall(dirPath: string, info: SharedRunToolCallInfo): PendingToolCall {
  const rawName = info.name.trim()
  const lowerName = rawName.toLowerCase()
  const lowerDigest = (info.inputDigest ?? '').trim().toLowerCase()

  if (
    lowerName.startsWith('tb_') ||
    lowerName.includes('mcp_team_tb_') ||
    lowerName.includes('mcp__team__tb_') ||
    READONLY_TOOL_NAMES.has(lowerName)
  ) {
    return { kind: 'readonly' }
  }

  // Antigravity file tool events: name = "File <path>", inputDigest = "read" | "edit" | "write" | "create" | "delete"
  if (rawName.startsWith('File ')) {
    if (lowerDigest === 'read' || lowerDigest === 'view' || lowerDigest === 'list') {
      return { kind: 'readonly' }
    }
    const relPath = tryResolveInsideDir(dirPath, rawName.slice('File '.length))
    if (relPath) return { kind: 'explicit_write', relPath }
    return { kind: 'opaque_write' }
  }

  if (EXPLICIT_WRITE_TOOL_NAMES.has(lowerName)) {
    const extracted = extractPathFromDigest(info.inputDigest)
    const relPath = extracted ? tryResolveInsideDir(dirPath, extracted) : undefined
    if (relPath) return { kind: 'explicit_write', relPath }
    return { kind: 'opaque_write' }
  }

  return { kind: 'opaque_write' }
}

interface RecentConcurrentWrite {
  readonly relPath: string
  readonly memberId: string
  readonly handle: string
  readonly runId: string
  readonly startedAtMs: number
  readonly finishedAtMs: number
  readonly statAfter: FileStatEntry
  readonly capturedBytes?: Buffer
}

export interface SharedDirConflictEvent {
  readonly relPath: string
  readonly previousMemberHandle: string
  readonly currentMemberHandle: string
  readonly backupRelPath?: string
}

async function scanDirStats(dirPath: string): Promise<Map<string, FileStatEntry>> {
  const result = new Map<string, FileStatEntry>()
  const resolvedRoot = resolve(dirPath)

  async function walk(current: string): Promise<void> {
    if (result.size >= MAX_SCAN_FILES) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (result.size >= MAX_SCAN_FILES) return
      if (entry.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) continue
        await walk(join(current, entry.name))
      } else if (entry.isFile()) {
        const full = join(current, entry.name)
        try {
          const st = await stat(full)
          const rel = normalizeRelPath(resolvedRoot, full)
          result.set(rel, { mtimeMs: Math.floor(st.mtimeMs), size: st.size })
        } catch {
          // ignore transient/unreadable files
        }
      }
    }
  }

  await walk(resolvedRoot)
  return result
}

export class SharedDirConflictTracker {
  private readonly activeByDir = new Map<string, Map<string, ActiveSharedRun>>()
  private readonly activeByRunId = new Map<string, ActiveSharedRun>()
  private readonly recentWritesByDir = new Map<string, Map<string, RecentConcurrentWrite>>()

  async beginRun(params: {
    readonly dirKey: string
    readonly dirPath: string
    readonly memberId: string
    readonly handle: string
    readonly runId: string
  }): Promise<void> {
    const startSnapshot = await scanDirStats(params.dirPath)
    let activeMap = this.activeByDir.get(params.dirKey)
    if (!activeMap) {
      activeMap = new Map()
      this.activeByDir.set(params.dirKey, activeMap)
    }

    const hadOverlap = activeMap.size > 0
    if (hadOverlap) {
      for (const existing of activeMap.values()) {
        existing.hadConcurrentOverlap = true
      }
    }

    const activeRun: ActiveSharedRun = {
      runId: params.runId,
      dirKey: params.dirKey,
      dirPath: params.dirPath,
      memberId: params.memberId,
      handle: params.handle,
      startedAtMs: Date.now(),
      startSnapshot,
      hadConcurrentOverlap: hadOverlap,
      observedToolCalls: 0,
      pendingTools: new Map(),
      explicitWritePaths: new Set(),
      lockedRelPaths: new Set(),
      opaqueWriteToolCount: 0,
    }
    activeMap.set(params.runId, activeRun)
    this.activeByRunId.set(params.runId, activeRun)
  }

  recordToolCall(runId: string, info: SharedRunToolCallInfo): void {
    const run = this.activeByRunId.get(runId)
    if (!run) return
    run.observedToolCalls += 1
    const classified = classifyToolCall(run.dirPath, info)
    if (info.callId) {
      run.pendingTools.set(info.callId, classified)
    } else if (classified.kind === 'explicit_write' && classified.relPath) {
      run.explicitWritePaths.add(classified.relPath)
    } else if (classified.kind === 'opaque_write') {
      run.opaqueWriteToolCount += 1
    }
  }

  recordToolResult(runId: string, info: SharedRunToolResultInfo): void {
    const run = this.activeByRunId.get(runId)
    if (!run) return
    const pending = info.callId ? run.pendingTools.get(info.callId) : undefined
    if (info.callId) {
      run.pendingTools.delete(info.callId)
    }
    if (!info.ok || !pending) return
    if (pending.kind === 'explicit_write' && pending.relPath) {
      run.explicitWritePaths.add(pending.relPath)
    } else if (pending.kind === 'opaque_write') {
      run.opaqueWriteToolCount += 1
    }
  }

  recordFileLock(runId: string, relPath: string): void {
    const run = this.activeByRunId.get(runId)
    if (!run) return
    const normalized = tryResolveInsideDir(run.dirPath, relPath) ?? relPath.replaceAll('\\', '/')
    run.lockedRelPaths.add(normalized)
    run.explicitWritePaths.add(normalized)
  }

  async endRun(params: {
    readonly dirKey: string
    readonly dirPath: string
    readonly memberId: string
    readonly handle: string
    readonly runId: string
  }): Promise<readonly SharedDirConflictEvent[]> {
    const activeMap = this.activeByDir.get(params.dirKey)
    const run = activeMap?.get(params.runId)
    this.activeByRunId.delete(params.runId)
    if (!run || !activeMap) return []

    activeMap.delete(params.runId)
    const remainingConcurrent = activeMap.size
    if (remainingConcurrent === 0) {
      this.activeByDir.delete(params.dirKey)
    }

    if (!run.hadConcurrentOverlap) {
      if (remainingConcurrent === 0) {
        this.recentWritesByDir.delete(params.dirKey)
      }
      return []
    }

    // Any mutating tool call that never received a failure result is conservatively counted.
    for (const pending of run.pendingTools.values()) {
      if (pending.kind === 'explicit_write' && pending.relPath) {
        run.explicitWritePaths.add(pending.relPath)
      } else if (pending.kind === 'opaque_write') {
        run.opaqueWriteToolCount += 1
      }
    }
    run.pendingTools.clear()

    // Gate A: When the runtime provides tool telemetry and this run performed ZERO successful
    // mutating tool calls or file locks, it is a read-only/failed-write bystander and must never
    // be blamed for concurrent writes or steal file ownership in recentWritesByDir.
    if (
      run.observedToolCalls > 0 &&
      run.explicitWritePaths.size === 0 &&
      run.lockedRelPaths.size === 0 &&
      run.opaqueWriteToolCount === 0
    ) {
      if (remainingConcurrent === 0) {
        this.recentWritesByDir.delete(params.dirKey)
      }
      return []
    }

    const nowMs = Date.now()
    const endSnapshot = await scanDirStats(params.dirPath)
    let recentMap = this.recentWritesByDir.get(params.dirKey)
    if (!recentMap) {
      recentMap = new Map()
      this.recentWritesByDir.set(params.dirKey, recentMap)
    }

    const attributedChangedPaths: string[] = []
    for (const [relPath, endStat] of endSnapshot.entries()) {
      const startStat = run.startSnapshot.get(relPath)
      if (startStat && startStat.mtimeMs === endStat.mtimeMs && startStat.size === endStat.size) {
        continue
      }

      const prev = recentMap.get(relPath)
      const currentExplicit = run.explicitWritePaths.has(relPath) || run.lockedRelPaths.has(relPath)

      // Gate B: If the file on disk is still identical to a previous member's recorded write,
      // this run did not modify it — never blame or steal recentMap ownership.
      if (
        prev !== undefined &&
        prev.memberId !== params.memberId &&
        prev.statAfter.mtimeMs === endStat.mtimeMs &&
        prev.statAfter.size === endStat.size
      ) {
        continue
      }

      // Gate C: If this run only used explicit file write tools (no opaque shell commands),
      // only files explicitly written/locked by this run can be attributed to it.
      if (run.observedToolCalls > 0 && run.opaqueWriteToolCount === 0 && !currentExplicit) {
        continue
      }

      // Gate D: If another currently-active teammate explicitly wrote or locked this exact file
      // while the finishing run did not, attribute the in-flight disk change to that active peer.
      if (!currentExplicit && remainingConcurrent > 0) {
        const ownedByOtherActive = [...activeMap.values()].some(
          other =>
            other.memberId !== params.memberId &&
            (other.explicitWritePaths.has(relPath) || other.lockedRelPaths.has(relPath)),
        )
        if (ownedByOtherActive) {
          continue
        }
      }

      attributedChangedPaths.push(relPath)
    }

    const conflicts: SharedDirConflictEvent[] = []
    const resolvedRoot = resolve(params.dirPath)

    for (const relPath of attributedChangedPaths) {
      const endStat = endSnapshot.get(relPath)!
      const prev = recentMap.get(relPath)
      const overlappedWithPrev =
        prev !== undefined &&
        prev.memberId !== params.memberId &&
        prev.finishedAtMs >= run.startedAtMs &&
        (prev.statAfter.mtimeMs !== endStat.mtimeMs || prev.statAfter.size !== endStat.size)

      if (overlappedWithPrev && prev) {
        let backupRelPath: string | undefined
        if (prev.capturedBytes) {
          try {
            const backupDir = join(resolvedRoot, '.team-buddy', 'conflict-backups')
            await mkdir(backupDir, { recursive: true })
            const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-')
            const safeHandle = sanitizeBackupSegment(prev.handle)
            const safeName = sanitizeBackupSegment(basename(relPath))
            const backupFile = join(backupDir, `${stamp}-${safeHandle}-${safeName}`)
            await writeFile(backupFile, prev.capturedBytes)
            backupRelPath = normalizeRelPath(resolvedRoot, backupFile)
          } catch {
            backupRelPath = undefined
          }
        }
        conflicts.push({
          relPath,
          previousMemberHandle: prev.handle,
          currentMemberHandle: params.handle,
          ...(backupRelPath ? { backupRelPath } : {}),
        })
      }
    }

    // If other runs are still active concurrently on this dir, capture bounded in-memory copies
    // ONLY of files genuinely attributed to this run.
    if (remainingConcurrent > 0 && attributedChangedPaths.length > 0) {
      let capturedCount = 0
      for (const relPath of attributedChangedPaths) {
        const endStat = endSnapshot.get(relPath)!
        let capturedBytes: Buffer | undefined
        if (capturedCount < MAX_CAPTURED_FILES_PER_RUN && endStat.size <= MAX_BACKUP_FILE_BYTES) {
          try {
            capturedBytes = await readFile(join(resolvedRoot, relPath))
            capturedCount++
          } catch {
            capturedBytes = undefined
          }
        }
        recentMap.set(relPath, {
          relPath,
          memberId: params.memberId,
          handle: params.handle,
          runId: params.runId,
          startedAtMs: run.startedAtMs,
          finishedAtMs: nowMs,
          statAfter: endStat,
          ...(capturedBytes ? { capturedBytes } : {}),
        })
      }
    } else if (remainingConcurrent === 0) {
      // No more concurrent runs on this directory: release all in-memory snapshots immediately.
      this.recentWritesByDir.delete(params.dirKey)
    }

    return conflicts
  }

  clear(): void {
    this.activeByDir.clear()
    this.activeByRunId.clear()
    this.recentWritesByDir.clear()
  }
}
