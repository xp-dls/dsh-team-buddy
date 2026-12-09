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
    expect(initial.map(r => r.id)).toEqual(['implementer', 'researcher', 'reviewer'])
    expect(initial.every(r => r.scope === 'global')).toBe(true)

    // Save project-specific override for reviewer with a project-specific skill
    await store.saveRolePack({
      roleId: 'reviewer',
      scope: 'project',
      workspacePath: workspace,
      roleYamlText: `apiVersion: team-buddy/v1
kind: Role
id: reviewer
name: Project Custom Reviewer
description: Strict reviewer for this specific repository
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
  roots: [./.agents/skills]
  inheritWorkspaceSkills: true
workspace:
  mode: readonly
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 10
  maxTokensPerDay: 100000
`,
      charterText: '# Project Reviewer\nCheck project invariants.',
      mcpJsonText: '{"mcpServers":{}}',
      skills: [
        {
          name: 'repo-audit',
          content: '---\nname: repo-audit\ndescription: Project specific audit skill\n---\nCheck everything.',
        },
      ],
    })

    const effective = await store.listEffectiveRoles(workspace, 'team-1')
    const rev = effective.find(r => r.id === 'reviewer')!
    expect(rev.scope).toBe('project')
    expect(rev.config.name).toBe('Project Custom Reviewer')
    expect(rev.skills.some(s => s.name === 'repo-audit')).toBe(true)

    const preview = store.buildMaterializationPreview(rev, 'member:abc')
    expect(preview.dshPresetYaml).not.toContain('team-bridge')
    expect(preview.antigravityExcludeEntries).toContain('.agents/agents/tb-member-abc/')
  })
})

describe('WorktreeManager anti-pollution via .git/info/exclude', () => {
  it('creates an isolated worktree, hides managed files via info/exclude without editing .gitignore, and blocks dirty removal', async () => {
    const repo = await makeTempDir('tb-git-repo-')
    const wtBase = await makeTempDir('tb-git-wt-')

    execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), '# Repo\n', 'utf8')
    await writeFile(join(repo, '.gitignore'), 'node_modules/\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })

    const manager = new WorktreeManager(wtBase)
    const wt = await manager.ensureWorktree({
      teamId: 'team:1',
      memberId: 'member:alpha',
      workspacePath: repo,
      mode: 'worktree',
      branchPrefix: 'tb/',
    })

    expect(wt.branch).toBe('tb/team-1/member-alpha')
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
})
