/**
 * Git worktree lifecycle manager with Windows-safe path sanitization and
 * managed `.git/info/exclude` anti-pollution protection.
 */

import { execFile } from 'node:child_process'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  assertInsideRoot,
  MANAGED_EXCLUDE_END,
  MANAGED_EXCLUDE_START,
  memberDirName,
  sanitizeBranchSegment,
  TeamBuddyError,
  teamDirName,
  type GitDiffStatFile,
  type GitDiffStatSummary,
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

async function canonicalPath(targetPath: string): Promise<string> {
  const abs = resolve(targetPath)
  try {
    const real = await realpath(abs)
    return process.platform === 'win32' ? real.toLowerCase() : real
  } catch {
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

export interface WorktreeCommitState {
  readonly isGitRepo: boolean
  readonly clean: boolean
  readonly dirtyFiles: readonly string[]
  readonly branch?: string
  readonly commitSha?: string
}

export interface MainWorkspaceMergeResult {
  readonly targetBranch: string
  readonly sourceRef: string
  readonly mergeCommitSha: string
}

export class WorktreeManager {
  constructor(_legacyWorktreeBaseDir?: string) {}

  async isGitRepo(workspacePath: string): Promise<boolean> {
    try {
      const { stdout } = await runGit(workspacePath, ['rev-parse', '--is-inside-work-tree'])
      return stdout === 'true'
    } catch {
      return false
    }
  }

  /**
   * Returns true ONLY when `workspacePath` itself is the top-level root of a Git repository
   * (or standalone Git worktree root), preventing nested non-repo subdirectories inside a
   * parent repository from accidentally checking out the parent repository as a worktree.
   */
  async isGitRepoRoot(workspacePath: string): Promise<boolean> {
    try {
      const { stdout } = await runGit(workspacePath, ['rev-parse', '--show-toplevel'])
      if (!stdout) return false
      return (await canonicalPath(stdout)) === (await canonicalPath(workspacePath))
    } catch {
      return false
    }
  }

  async hasHeadCommit(workspacePath: string): Promise<boolean> {
    try {
      await runGit(workspacePath, ['rev-parse', '--verify', 'HEAD'])
      return true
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

  async resolveHeadCommitSha(workspacePath: string): Promise<string | undefined> {
    try {
      const { stdout } = await runGit(workspacePath, ['rev-parse', 'HEAD'])
      return stdout || undefined
    } catch {
      return undefined
    }
  }

  async inspectWorktreeCommitState(
    worktreePath: string,
    managedEntries: readonly string[] = [],
  ): Promise<WorktreeCommitState> {
    if (!(await this.isGitRepo(worktreePath))) {
      return { isGitRepo: false, clean: true, dirtyFiles: [] }
    }
    const dirtyFiles = await this.listBusinessDirtyFiles(worktreePath, managedEntries)
    const branch = await this.resolveHeadBranch(worktreePath)
    const commitSha = await this.resolveHeadCommitSha(worktreePath)
    return {
      isGitRepo: true,
      clean: dirtyFiles.length === 0,
      dirtyFiles,
      branch,
      ...(commitSha ? { commitSha } : {}),
    }
  }

  /**
   * Safely merge a reviewed commit/branch into the project's main working directory.
   * Refuses to run when the main working tree has uncommitted business changes, and
   * automatically runs `git merge --abort` on conflicts so the main workspace is never left dirty.
   */
  async mergeCommitIntoMainWorkspace(params: {
    workspacePath: string
    sourceCommitSha?: string
    sourceBranch?: string
    taskTitle: string
  }): Promise<MainWorkspaceMergeResult> {
    const resolvedWs = resolve(params.workspacePath)
    if (!(await this.isGitRepoRoot(resolvedWs))) {
      throw new TeamBuddyError(
        'worktree/not-git-repo',
        `Workspace "${resolvedWs}" is not a Git repository root; cannot merge into main branch.`,
      )
    }

    const dirtyFiles = await this.listBusinessDirtyFiles(resolvedWs, ['.team-buddy/'])
    if (dirtyFiles.length > 0) {
      const sample = dirtyFiles.slice(0, 6).join(', ')
      const extra = dirtyFiles.length > 6 ? ` (+${dirtyFiles.length - 6} more)` : ''
      throw new TeamBuddyError(
        'worktree/main-dirty',
        `Main workspace "${resolvedWs}" has uncommitted changes (${sample}${extra}); refusing to merge.`,
        'Commit or stash your uncommitted changes in the project root directory before merging.',
      )
    }

    const sourceRef = params.sourceCommitSha?.trim() || params.sourceBranch?.trim()
    if (!sourceRef) {
      throw new TeamBuddyError(
        'worktree/missing-merge-ref',
        'Task has no recorded sourceCommitSha or sourceBranch to merge.',
      )
    }

    try {
      await runGit(resolvedWs, ['rev-parse', '--verify', `${sourceRef}^{commit}`])
    } catch {
      throw new TeamBuddyError(
        'worktree/unknown-commit',
        `Git commit or branch "${sourceRef}" does not exist in "${resolvedWs}".`,
      )
    }

    const targetBranch = await this.resolveHeadBranch(resolvedWs)
    const label = params.sourceBranch
      ? `${params.sourceBranch} (${params.taskTitle})`
      : `${sourceRef.slice(0, 10)} (${params.taskTitle})`

    try {
      await runGit(resolvedWs, ['merge', '--no-ff', '-m', `Merge ${label}`, sourceRef])
    } catch (error) {
      let conflictFiles: string[] = []
      try {
        const { stdout } = await runGit(resolvedWs, ['diff', '--name-only', '--diff-filter=U'])
        conflictFiles = stdout
          .split(/\r?\n/)
          .map(s => s.trim())
          .filter(Boolean)
      } catch {
        // ignore
      }
      try {
        await runGit(resolvedWs, ['merge', '--abort'])
      } catch {
        // ignore if merge did not enter conflicted state
      }
      if (conflictFiles.length > 0) {
        throw new TeamBuddyError(
          'worktree/merge-conflict',
          `Merge conflict while merging "${sourceRef}" into "${targetBranch}" (${conflictFiles.join(', ')}). Merge was safely aborted.`,
          'Resolve conflicts on the member branch by merging the main branch into it, re-commit, and retry.',
        )
      }
      throw error
    }

    const mergeCommitSha = await this.resolveHeadCommitSha(resolvedWs)
    if (!mergeCommitSha) {
      throw new TeamBuddyError('worktree/git-failed', 'Merge succeeded but failed to resolve HEAD commit SHA.')
    }
    return {
      targetBranch,
      sourceRef,
      mergeCommitSha,
    }
  }

  private parseNumstat(stdout: string): GitDiffStatSummary {
    const files: GitDiffStatFile[] = []
    let insertions = 0
    let deletions = 0
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const ins = parts[0] === '-' ? 0 : Number.parseInt(parts[0] ?? '0', 10) || 0
      const del = parts[1] === '-' ? 0 : Number.parseInt(parts[1] ?? '0', 10) || 0
      const filePath = parts.slice(2).join('\t').trim()
      if (!filePath) continue
      insertions += ins
      deletions += del
      files.push({ path: filePath, insertions: ins, deletions: del })
    }
    return {
      filesChanged: files.length,
      insertions,
      deletions,
      files,
    }
  }

  /**
   * Compute structured `git diff --numstat` for a commit/branch relative to `baseRef` (or its parent commit).
   * Never throws if directory is not a Git repository; returns undefined instead.
   */
  async getCommitDiffStat(
    workspacePath: string,
    targetRef: string,
    baseRef?: string,
  ): Promise<GitDiffStatSummary | undefined> {
    const resolvedWs = resolve(workspacePath)
    if (!(await this.isGitRepo(resolvedWs))) return undefined
    const target = targetRef.trim() || 'HEAD'
    const base = baseRef?.trim()

    if (base && base !== target) {
      try {
        const { stdout } = await runGit(resolvedWs, ['diff', '--numstat', `${base}...${target}`])
        const parsed = this.parseNumstat(stdout)
        if (parsed.filesChanged > 0) return parsed
      } catch {
        // Fall through to single-commit show
      }
    }

    try {
      const { stdout } = await runGit(resolvedWs, ['show', '--numstat', '--format=', target])
      return this.parseNumstat(stdout)
    } catch {
      return undefined
    }
  }

  /**
   * Retrieve a bounded unified git diff for human review in the Evidence Review panel.
   */
  async getCommitDiff(
    workspacePath: string,
    targetRef: string,
    baseRef?: string,
    maxChars = 60_000,
  ): Promise<{
    readonly baseRef?: string
    readonly targetRef: string
    readonly diffStat?: GitDiffStatSummary
    readonly diffText: string
    readonly truncated: boolean
  }> {
    const resolvedWs = resolve(workspacePath)
    const target = targetRef.trim() || 'HEAD'
    const base = baseRef?.trim()
    if (!(await this.isGitRepo(resolvedWs))) {
      return { targetRef: target, diffText: '', truncated: false }
    }

    const diffStat = await this.getCommitDiffStat(resolvedWs, target, base)
    let rawDiff = ''
    let usedBase: string | undefined

    if (base && base !== target) {
      try {
        const { stdout } = await runGit(resolvedWs, ['diff', '--no-color', `${base}...${target}`])
        if (stdout.trim().length > 0) {
          rawDiff = stdout
          usedBase = base
        }
      } catch {
        // Fall through to git show
      }
    }

    if (!rawDiff) {
      try {
        const { stdout } = await runGit(resolvedWs, ['show', '--no-color', '--format=', target])
        rawDiff = stdout
      } catch {
        rawDiff = ''
      }
    }

    const truncated = rawDiff.length > maxChars
    const diffText = truncated ? `${rawDiff.slice(0, maxChars)}\n... (diff truncated at ${maxChars} chars)` : rawDiff
    return {
      ...(usedBase ? { baseRef: usedBase } : {}),
      targetRef: target,
      ...(diffStat ? { diffStat } : {}),
      diffText,
      truncated,
    }
  }

  private async findWorktreeByBranch(workspacePath: string, branch: string): Promise<string | undefined> {
    try {
      const { stdout } = await runGit(workspacePath, ['worktree', 'list', '--porcelain'])
      const targetRef = `refs/heads/${branch}`
      let currentPath: string | undefined
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) {
          currentPath = undefined
          continue
        }
        if (line.startsWith('worktree ')) {
          currentPath = line.slice('worktree '.length).trim()
        } else if (line === `branch ${targetRef}` && currentPath) {
          return resolve(currentPath)
        }
      }
    } catch {
      // ignore listing errors
    }
    return undefined
  }

  /**
   * Provision a member workspace according to `mode`:
   * - `shared`, non-git directories, nested subdirectories of a parent repo, or empty repos without commits:
   *   reuses the workspace path directly without creating a worktree.
   * - `worktree` / `readonly` on an independent Git repository root:
   *   creates an isolated git worktree under `<workspacePath>/.team-buddy/worktrees/<memberDir>`
   *   (or `<customWorktreeRoot>/<teamDir>/<memberDir>` when explicitly configured in settings)
   *   and registers the worktree root in `.git/info/exclude` without touching `.gitignore`.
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
    const isGitRoot = await this.isGitRepoRoot(resolvedWs)
    const hasHead = isGitRoot ? await this.hasHeadCommit(resolvedWs) : false

    if (!isGitRoot || !hasHead) {
      return {
        teamId: params.teamId,
        memberId: params.memberId,
        mode: params.mode,
        path: resolvedWs,
        branch: '',
        base: '',
        state: 'ready',
        managedExcludeEntries: [],
      }
    }

    const base = await this.resolveHeadBranch(resolvedWs)

    if (params.mode === 'shared') {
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
    const customRoot = params.customWorktreeRoot?.trim()

    let worktreeParent: string
    let worktreePath: string
    if (customRoot) {
      const rootBase = resolve(customRoot)
      worktreeParent = assertInsideRoot(rootBase, join(rootBase, safeTeam))
      worktreePath = assertInsideRoot(worktreeParent, join(worktreeParent, safeMember))
    } else {
      worktreeParent = assertInsideRoot(resolvedWs, join(resolvedWs, '.team-buddy', 'worktrees'))
      worktreePath = assertInsideRoot(worktreeParent, join(worktreeParent, safeMember))
    }

    const prefix = params.branchPrefix.endsWith('/') ? params.branchPrefix : `${params.branchPrefix}/`
    let branch = `${prefix}${sanitizeBranchSegment(safeTeam)}/${sanitizeBranchSegment(safeMember)}`

    await mkdir(worktreeParent, { recursive: true })

    // Protect the main repository from untracked pollution whenever worktrees live inside it.
    const relParent = relative(resolvedWs, worktreeParent).replaceAll('\\', '/')
    if (relParent && !relParent.startsWith('..') && !isAbsolute(relParent)) {
      const excludeEntry = relParent.endsWith('/') ? relParent : `${relParent}/`
      await this.syncManagedExclude(resolvedWs, 'worktrees-root', [excludeEntry])
    }

    // Prune stale worktree administrative records (e.g. if a user deleted a worktree directory manually).
    try {
      await runGit(resolvedWs, ['worktree', 'prune'])
    } catch {
      // non-fatal
    }

    const alreadyValidWorktree = (await isDirectory(worktreePath)) && (await this.isGitRepoRoot(worktreePath))

    if (!alreadyValidWorktree) {
      // Remove any leftover empty/broken directory at target path before `git worktree add`.
      if (await isDirectory(worktreePath)) {
        await rm(worktreePath, { recursive: true, force: true })
      }

      // If this member's branch is currently checked out at a DIFFERENT worktree (e.g., migrating from
      // legacy `$DSH_HOME/team-buddy/worktrees/...` into `<workspacePath>/.team-buddy/worktrees/...`),
      // cleanly detach the old worktree when clean, or mint a fresh branch to preserve dirty work.
      const attachedAt = await this.findWorktreeByBranch(resolvedWs, branch)
      if (attachedAt && (await canonicalPath(attachedAt)) !== (await canonicalPath(worktreePath))) {
        const oldDirty = (await isDirectory(attachedAt)) ? await this.listBusinessDirtyFiles(attachedAt) : []
        if (oldDirty.length === 0) {
          try {
            await runGit(resolvedWs, ['worktree', 'remove', '--force', attachedAt])
          } catch {
            // If removal fails (e.g. locked by another process), fall back to a fresh branch below.
            branch = `${branch}-${Date.now().toString(36)}`
          }
        } else {
          // Never discard uncommitted business changes in an old worktree; allocate a fresh branch.
          branch = `${branch}-${Date.now().toString(36)}`
        }
      }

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
    } else {
      // Reuse existing valid worktree and read its actual checked-out branch.
      branch = await this.resolveHeadBranch(worktreePath)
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
    if (record.mode === 'shared' || (await canonicalPath(record.path)) === (await canonicalPath(workspacePath))) {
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
