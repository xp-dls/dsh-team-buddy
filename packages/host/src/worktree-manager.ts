/**
 * Git worktree lifecycle manager with Windows-safe path sanitization and
 * managed `.git/info/exclude` anti-pollution protection.
 */

import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  assertInsideRoot,
  MANAGED_EXCLUDE_END,
  MANAGED_EXCLUDE_START,
  memberDirName,
  sanitizeBranchSegment,
  TeamBuddyError,
  teamDirName,
  type WorkspaceMode,
  type WorktreeRecord,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

const execFileAsync = promisify(execFile)

async function runGit(cwd: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync('git', [...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    return { stdout: res.stdout.trim(), stderr: res.stderr.trim() }
  } catch (error) {
    const err = error as Error & { stderr?: string; stdout?: string }
    throw new TeamBuddyError(
      'worktree/git-failed',
      `git ${args.join(' ')} failed: ${err.stderr?.trim() || err.message}`,
    )
  }
}

export class WorktreeManager {
  constructor(private readonly defaultWorktreeBaseDir: string) {}

  async isGitRepo(workspacePath: string): Promise<boolean> {
    try {
      const { stdout } = await runGit(workspacePath, ['rev-parse', '--is-inside-work-tree'])
      return stdout === 'true'
    } catch {
      return false
    }
  }

  async resolveHeadBranch(workspacePath: string): Promise<string> {
    try {
      const { stdout } = await runGit(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD'])
      return stdout || 'HEAD'
    } catch {
      return 'HEAD'
    }
  }

  /**
   * Provision a member workspace according to `mode`:
   * - `shared`: reuses the main workspace path directly.
   * - `worktree` / `readonly`: creates an isolated git worktree under a sanitized path.
   */
  async ensureWorktree(params: {
    teamId: string
    memberId: string
    workspacePath: string
    mode: WorkspaceMode
    branchPrefix: string
    customWorktreeRoot?: string
  }): Promise<WorktreeRecord> {
    const resolvedWs = resolve(params.workspacePath)
    const base = await this.resolveHeadBranch(resolvedWs)

    if (params.mode === 'shared' || !(await this.isGitRepo(resolvedWs))) {
      return {
        teamId: params.teamId,
        memberId: params.memberId,
        mode: params.mode,
        path: resolvedWs,
        branch: base,
        base,
        state: 'ready',
        managedExcludeEntries: [],
      }
    }

    const safeTeam = teamDirName(params.teamId)
    const safeMember = memberDirName(params.memberId)
    const rootBase = params.customWorktreeRoot?.trim() ? resolve(params.customWorktreeRoot) : resolve(this.defaultWorktreeBaseDir)
    const teamRoot = assertInsideRoot(rootBase, join(rootBase, safeTeam))
    const worktreePath = assertInsideRoot(teamRoot, join(teamRoot, safeMember))
    const prefix = params.branchPrefix.endsWith('/') ? params.branchPrefix : `${params.branchPrefix}/`
    const branch = `${prefix}${sanitizeBranchSegment(safeTeam)}/${sanitizeBranchSegment(safeMember)}`

    await mkdir(teamRoot, { recursive: true })

    let alreadyExists = false
    try {
      alreadyExists = (await stat(worktreePath)).isDirectory()
    } catch {
      alreadyExists = false
    }

    if (!alreadyExists) {
      // Check whether the branch already exists (e.g. recreating a deleted worktree).
      let branchExists = false
      try {
        await runGit(resolvedWs, ['rev-parse', '--verify', `refs/heads/${branch}`])
        branchExists = true
      } catch {
        branchExists = false
      }
      if (branchExists) {
        await runGit(resolvedWs, ['worktree', 'add', worktreePath, branch])
      } else {
        await runGit(resolvedWs, ['worktree', 'add', '-b', branch, worktreePath, base])
      }
    }

    return {
      teamId: params.teamId,
      memberId: params.memberId,
      mode: params.mode,
      path: worktreePath,
      branch,
      base,
      state: 'ready',
      managedExcludeEntries: [],
    }
  }

  /**
   * Resolve the worktree-local git exclude file (`git rev-parse --git-path info/exclude`).
   * Never modifies the repository's tracked `.gitignore`.
   */
  async resolveExcludePath(worktreePath: string): Promise<string> {
    const { stdout } = await runGit(worktreePath, ['rev-parse', '--git-path', 'info/exclude'])
    return resolve(worktreePath, stdout)
  }

  /**
   * Idempotently install/update the `# team-buddy managed start/end` block in git info/exclude
   * for a specific member's runtime-materialized entries.
   */
  async syncManagedExclude(worktreePath: string, memberKey: string, entries: readonly string[]): Promise<void> {
    if (!(await this.isGitRepo(worktreePath))) return
    const excludePath = await this.resolveExcludePath(worktreePath)
    await mkdir(dirname(excludePath), { recursive: true })

    let existing = ''
    try {
      existing = await readFile(excludePath, 'utf8')
    } catch {
      existing = ''
    }

    const startMarker = `${MANAGED_EXCLUDE_START} [${memberKey}]`
    const endMarker = `${MANAGED_EXCLUDE_END} [${memberKey}]`
    const stripped = stripManagedBlock(existing, startMarker, endMarker)

    const cleanEntries = [...new Set(entries.map(e => e.replaceAll('\\', '/').trim()).filter(Boolean))]
    const nextContent =
      cleanEntries.length === 0
        ? stripped
        : `${stripped.trimEnd()}${stripped.trimEnd().length > 0 ? '\n\n' : ''}${startMarker}\n${cleanEntries.join('\n')}\n${endMarker}\n`

    await writeFile(excludePath, nextContent, 'utf8')
  }

  /**
   * Remove all managed materialized files inside a worktree and clean its exclude block.
   */
  async dematerializeWorktreeEntries(worktreePath: string, memberKey: string, entries: readonly string[]): Promise<void> {
    for (const relEntry of entries) {
      const target = assertInsideRoot(worktreePath, resolve(worktreePath, relEntry))
      await rm(target, { recursive: true, force: true })
    }
    await this.syncManagedExclude(worktreePath, memberKey, [])
  }

  /**
   * Inspect uncommitted business changes, ignoring managed Team Buddy materialized paths.
   */
  async listBusinessDirtyFiles(worktreePath: string, managedEntries: readonly string[] = []): Promise<string[]> {
    if (!(await this.isGitRepo(worktreePath))) return []
    const { stdout } = await runGit(worktreePath, ['status', '--porcelain'])
    if (!stdout) return []
    const normalizedManaged = managedEntries.map(e => e.replaceAll('\\', '/').replace(/\/$/, ''))
    const dirty: string[] = []
    for (const line of stdout.split(/\r?\n/)) {
      if (line.length < 4) continue
      const filePath = line.slice(3).trim().replaceAll('\\', '/')
      const isManaged = normalizedManaged.some(prefix => filePath === prefix || filePath.startsWith(`${prefix}/`))
      if (!isManaged) dirty.push(filePath)
    }
    return dirty
  }

  /**
   * Guard before task submission / handoff: ensure no managed `tb-*` runtime artifacts were staged or committed.
   */
  async assertNoManagedPollutionInGit(worktreePath: string, managedEntries: readonly string[]): Promise<void> {
    if (managedEntries.length === 0 || !(await this.isGitRepo(worktreePath))) return
    const { stdout: staged } = await runGit(worktreePath, ['diff', '--cached', '--name-only'])
    const { stdout: tracked } = await runGit(worktreePath, ['ls-files'])
    const normalizedManaged = managedEntries.map(e => e.replaceAll('\\', '/').replace(/\/$/, ''))
    const polluted = new Set<string>()
    for (const list of [staged, tracked]) {
      for (const line of list.split(/\r?\n/)) {
        const p = line.trim().replaceAll('\\', '/')
        if (!p) continue
        if (normalizedManaged.some(prefix => p === prefix || p.startsWith(`${prefix}/`))) {
          polluted.add(p)
        }
      }
    }
    if (polluted.size > 0) {
      throw new TeamBuddyError(
        'worktree/managed-files-tracked',
        `Managed Team Buddy runtime files are tracked or staged in git: ${[...polluted].join(', ')}`,
        'Unstage/remove the managed files with `git rm --cached` before submitting this branch.',
      )
    }
  }

  /**
   * Remove a member's worktree safely on archive.
   * Refuses deletion if uncommitted business changes exist.
   */
  async removeWorktree(
    workspacePath: string,
    record: WorktreeRecord,
    memberKey: string,
  ): Promise<{ removed: boolean; dirtyFiles: readonly string[] }> {
    if (record.mode === 'shared') {
      await this.dematerializeWorktreeEntries(record.path, memberKey, record.managedExcludeEntries)
      return { removed: false, dirtyFiles: [] }
    }
    await this.dematerializeWorktreeEntries(record.path, memberKey, record.managedExcludeEntries)
    const dirtyFiles = await this.listBusinessDirtyFiles(record.path, record.managedExcludeEntries)
    if (dirtyFiles.length > 0) {
      return { removed: false, dirtyFiles }
    }
    await runGit(workspacePath, ['worktree', 'remove', record.path])
    return { removed: true, dirtyFiles: [] }
  }
}

function stripManagedBlock(content: string, startMarker: string, endMarker: string): string {
  const lines = content.split(/\r?\n/)
  const out: string[] = []
  let inside = false
  for (const line of lines) {
    if (line.trim() === startMarker) {
      inside = true
      continue
    }
    if (inside && line.trim() === endMarker) {
      inside = false
      continue
    }
    if (!inside) out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}
