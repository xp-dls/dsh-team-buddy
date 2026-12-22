import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertInsideRoot, memberDirName, validateRolePackConfig } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { RolePackStore, WorktreeManager } from '@dsh-team-buddy/dsh-team-buddy/host'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('RolePack validation, project override, and Windows path safety', () => {
  it('sanitizes Windows NTFS colons and blocks path traversal', () => {
    expect(memberDirName('member:1234-abcd')).toBe('member-1234-abcd')
    expect(() => assertInsideRoot('F:\\root', 'F:\\root\\..\\outside')).toThrow(/Path traversal refused/)
  })

  it('rejects reserved "team" in mcp.json, missing mcp refs, and readonly + fs:write', () => {
    const badTeamMcp = validateRolePackConfig(
      {
        apiVersion: 'team-buddy/v1',
        kind: 'Role',
        id: 'rev',
        name: 'Rev',
        description: 'Desc',
        charter: './AGENTS.md',
        runtime: { default: 'dsh', allowed: ['dsh'] },
        capabilities: { fs: 'write', shell: 'none', network: false, mcp: ['team', 'missing_srv'] },
        workspace: { mode: 'readonly', branchPrefix: 'tb/', cleanup: 'keep' },
      },
      {
        mcpServers: {
          team: { transport: 'stdio', command: 'node' },
        },
      },
    )
    expect(badTeamMcp.result.valid).toBe(false)
    expect(badTeamMcp.result.errors.some(e => e.includes('readonly'))).toBe(true)
    expect(badTeamMcp.result.errors.some(e => e.includes('reserved server "team"'))).toBe(true)
    expect(badTeamMcp.result.errors.some(e => e.includes('missing_srv'))).toBe(true)
  })

  it('supports global + project-level RolePacks where project overrides global and loads .agents/skills', async () => {
    const globalRoot = await makeTempDir('tb-global-roles-')
    const workspace = await makeTempDir('tb-project-ws-')
    const bundledRoles = resolve(import.meta.dirname, '..', 'roles')

    const store = new RolePackStore(globalRoot, bundledRoles)
    await store.ensureSeeded()

    const initial = await store.listEffectiveRoles(workspace, 'team-1')
    expect(initial.length).toBeGreaterThanOrEqual(1)
    expect(initial.every(r => r.scope === 'global')).toBe(true)
    const targetRoleId = initial[0]!.id

    // Save project-specific override for an existing bundled role with a project-specific skill
    await store.saveRolePack({
      roleId: targetRoleId,
      scope: 'project',
      workspacePath: workspace,
      roleYamlText: `apiVersion: team-buddy/v1
kind: Role
id: ${targetRoleId}
name: Project Custom Role
description: Strict custom role for this specific repository
charter: ./AGENTS.md
runtime:
  default: antigravity
  allowed: [dsh, codex, antigravity]
capabilities:
  fs: read
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./skills]
  inheritWorkspaceSkills: true
workspace:
  mode: readonly
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 10
  maxTokensPerDay: 100000
`,
      charterText: '# Project Custom Role\nCheck project invariants.',
      mcpJsonText: '{"mcpServers":{}}',
      skills: [
        {
          name: 'repo-audit',
          content: '---\nname: repo-audit\ndescription: Project specific audit skill\n---\nCheck everything.',
        },
      ],
    })

    const effective = await store.listEffectiveRoles(workspace, 'team-1')
    const overridden = effective.find(r => r.id === targetRoleId)!
    expect(overridden.scope).toBe('project')
    expect(overridden.config.name).toBe('Project Custom Role')
    const savedSkill = overridden.skills.find(s => s.name === 'repo-audit')
    expect(savedSkill).toBeDefined()
    expect(savedSkill?.skillFile).toBe(join(resolve(workspace), '.team-buddy', 'roles', targetRoleId, 'skills', 'repo-audit', 'SKILL.md'))

    const preview = store.buildMaterializationPreview(overridden, 'member:abc')
    expect(preview.dshPresetYaml).not.toContain('team-bridge')
    expect(preview.antigravityExcludeEntries).toContain('.agents/agents/tb-member-abc/')
  })

  it('ensureSeeded overwrites unmodified default roles on update while preserving user-modified default roles', async () => {
    const globalRoot = await makeTempDir('tb-seed-global-')
    const bundledRoot = await makeTempDir('tb-seed-bundled-')

    const writeTemplate = async (root: string, id: string, charter: string) => {
      const dir = join(root, id)
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'role.yaml'),
        `apiVersion: team-buddy/v1\nkind: Role\nid: ${id}\nname: ${id}\ndescription: desc\ncharter: ./AGENTS.md\nruntime:\n  default: dsh\n  allowed: [dsh]\ncapabilities:\n  fs: read\n  shell: none\n  network: false\n  mcp: [team]\n`,
        'utf8',
      )
      await writeFile(join(dir, 'AGENTS.md'), charter, 'utf8')
      await writeFile(join(dir, 'mcp.json'), '{"mcpServers":{}}\n', 'utf8')
    }

    await writeTemplate(bundledRoot, 'role-a', '# Role A v1')
    await writeTemplate(bundledRoot, 'role-b', '# Role B v1')

    const store = new RolePackStore(globalRoot, bundledRoot)
    await store.ensureSeeded()
    expect(await readFile(join(globalRoot, 'role-a', 'AGENTS.md'), 'utf8')).toBe('# Role A v1')
    expect(await readFile(join(globalRoot, 'role-b', 'AGENTS.md'), 'utf8')).toBe('# Role B v1')

    // User customizes role-a; role-b remains untouched
    await writeFile(join(globalRoot, 'role-a', 'AGENTS.md'), '# Role A USER CUSTOMIZED', 'utf8')

    // Plugin updates bundled role-a & role-b to v2, and adds role-c
    await writeTemplate(bundledRoot, 'role-a', '# Role A v2')
    await writeTemplate(bundledRoot, 'role-b', '# Role B v2')
    await writeTemplate(bundledRoot, 'role-c', '# Role C v1')

    await store.ensureSeeded()

    // User-modified role-a is preserved; unmodified role-b is overwritten; new role-c is added
    expect(await readFile(join(globalRoot, 'role-a', 'AGENTS.md'), 'utf8')).toBe('# Role A USER CUSTOMIZED')
    expect(await readFile(join(globalRoot, 'role-b', 'AGENTS.md'), 'utf8')).toBe('# Role B v2')
    expect(await readFile(join(globalRoot, 'role-c', 'AGENTS.md'), 'utf8')).toBe('# Role C v1')
  })
})

describe('WorktreeManager anti-pollution via .git/info/exclude', () => {
  it('creates an isolated worktree under <project>/.team-buddy/worktrees, hides managed files via info/exclude without editing .gitignore, and blocks dirty removal', async () => {
    const repo = await makeTempDir('tb-git-repo-')

    execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), '# Repo\n', 'utf8')
    await writeFile(join(repo, '.gitignore'), 'node_modules/\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })

    const manager = new WorktreeManager()
    const wt = await manager.ensureWorktree({
      teamId: 'team:1',
      memberId: 'member:alpha',
      workspacePath: repo,
      mode: 'worktree',
      branchPrefix: 'tb/',
    })

    expect(wt.path).toBe(join(resolve(repo), '.team-buddy', 'worktrees', 'member-alpha'))
    expect(wt.branch).toBe('tb/team-1/member-alpha')
    // Main repo stays clean because .team-buddy/worktrees/ is excluded via .git/info/exclude without modifying .gitignore
    expect((await readFile(join(repo, '.gitignore'), 'utf8')).replaceAll('\r\n', '\n')).toBe('node_modules/\n')
    expect(await manager.listBusinessDirtyFiles(repo)).toEqual([])

    const managedEntry = '.agents/agents/tb-member-alpha/'
    await manager.syncManagedExclude(wt.path, 'member-alpha', [managedEntry])

    // Write managed materialized file inside worktree
    await mkdir(join(wt.path, '.agents', 'agents', 'tb-member-alpha'), { recursive: true })
    await writeFile(join(wt.path, '.agents', 'agents', 'tb-member-alpha', 'agent.md'), '# agent', 'utf8')

    // .gitignore stays untouched AND git status stays completely clean!
    expect((await readFile(join(wt.path, '.gitignore'), 'utf8')).replaceAll('\r\n', '\n')).toBe('node_modules/\n')
    expect(await manager.listBusinessDirtyFiles(wt.path, [managedEntry])).toEqual([])
    await expect(manager.assertNoManagedPollutionInGit(wt.path, [managedEntry])).resolves.toBeUndefined()

    // Real uncommitted business edit prevents accidental worktree deletion
    await writeFile(join(wt.path, 'feature.ts'), 'export const x = 1\n', 'utf8')
    const removal = await manager.removeWorktree(repo, { ...wt, managedExcludeEntries: [managedEntry] }, 'member-alpha')
    expect(removal.removed).toBe(false)
    expect(removal.dirtyFiles).toContain('feature.ts')
  })

  it('only creates worktrees for independent Git repo roots in worktree/readonly mode, and migrates legacy external worktrees into project dir', async () => {
    const repo = await makeTempDir('tb-git-boundary-')
    const legacyRoot = await makeTempDir('tb-git-legacy-')
    const nonGitDir = await makeTempDir('tb-non-git-')

    execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), '# Root Repo\n', 'utf8')
    const nestedSubdir = join(repo, 'nested-app')
    await mkdir(nestedSubdir, { recursive: true })
    await writeFile(join(nestedSubdir, 'index.txt'), 'sub', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })

    const manager = new WorktreeManager()

    // 1. Nested subdirectory of a parent git repo must NOT create a worktree of the parent repo
    const nestedWt = await manager.ensureWorktree({
      teamId: 'team-nested',
      memberId: 'member-1',
      workspacePath: nestedSubdir,
      mode: 'worktree',
      branchPrefix: 'tb/',
    })
    expect(nestedWt.path).toBe(resolve(nestedSubdir))
    expect(nestedWt.branch).toBe('')
    expect(nestedWt.base).toBe('')

    // 2. Plain non-git directory stays at its own path and must NOT stamp fake 'HEAD' branch
    const nonGitWt = await manager.ensureWorktree({
      teamId: 'team-plain',
      memberId: 'member-1',
      workspacePath: nonGitDir,
      mode: 'worktree',
      branchPrefix: 'tb/',
    })
    expect(nonGitWt.path).toBe(resolve(nonGitDir))
    expect(nonGitWt.branch).toBe('')
    expect(nonGitWt.base).toBe('')

    // 3. Shared mode on a git repo root stays at repo root
    const sharedWt = await manager.ensureWorktree({
      teamId: 'team-root',
      memberId: 'member-shared',
      workspacePath: repo,
      mode: 'shared',
      branchPrefix: 'tb/',
    })
    expect(sharedWt.path).toBe(resolve(repo))

    // 4. Readonly mode on a git repo root creates worktree under <repo>/.team-buddy/worktrees/<memberDir>
    const readonlyWt = await manager.ensureWorktree({
      teamId: 'team-root',
      memberId: 'member-ro',
      workspacePath: repo,
      mode: 'readonly',
      branchPrefix: 'tb/',
    })
    expect(readonlyWt.path).toBe(join(resolve(repo), '.team-buddy', 'worktrees', 'member-ro'))

    // 5. Legacy external worktree (simulating old $DSH_HOME/team-buddy/worktrees) migrates cleanly into project dir on rebuild
    const legacyWt = await manager.ensureWorktree({
      teamId: 'team-root',
      memberId: 'member-mig',
      workspacePath: repo,
      mode: 'worktree',
      branchPrefix: 'tb/',
      customWorktreeRoot: legacyRoot,
    })
    expect(legacyWt.path).toBe(join(resolve(legacyRoot), 'team-root', 'member-mig'))

    const migratedWt = await manager.ensureWorktree({
      teamId: 'team-root',
      memberId: 'member-mig',
      workspacePath: repo,
      mode: 'worktree',
      branchPrefix: 'tb/',
    })
    expect(migratedWt.path).toBe(join(resolve(repo), '.team-buddy', 'worktrees', 'member-mig'))
    expect(migratedWt.branch).toBe(legacyWt.branch)
    expect(await manager.listBusinessDirtyFiles(repo)).toEqual([])
  })
})
