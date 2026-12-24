/**
 * Layered RolePack store (Global + Project-scoped) with strict validation,
 * `skills/<skill>/SKILL.md` discovery, `mcp.json` single source of truth,
 * and runtime materialization preview.
 */

import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import YAML from 'yaml'
import {
  assertInsideRoot,
  memberDirName,
  RESERVED_MCP_TEAM_NAME,
  sanitizePathSegment,
  TB_TOOL_NAMES,
  TeamBuddyError,
  validateRolePackConfig,
  type DiscoveredSkill,
  type LoadedRolePack,
  type MaterializationPreview,
  type McpJsonConfig,
  type RoleScope,
  type RoleYamlConfig,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export interface RolePackSaveInput {
  readonly roleId: string
  readonly scope: RoleScope
  readonly workspacePath?: string
  readonly roleYamlText: string
  readonly charterText: string
  readonly mcpJsonText: string
  readonly skills?: readonly { readonly name: string; readonly content: string }[]
  readonly replaceSkills?: boolean
  readonly mode?: 'create' | 'edit'
}

export interface RoleHydrationResult {
  /** Role IDs initialized into `~/.dsh/team-buddy/roles/` because target machine did not have them. */
  readonly hydratedGlobal: readonly string[]
  /** Role IDs materialized into `<workspace>/.team-buddy/roles/` as project overrides (different hash on target machine). */
  readonly hydratedProjectOverride: readonly string[]
  /** Role IDs synthesized as minimal read-only project fallbacks when neither global nor snapshot existed. */
  readonly fallbackPlaceholders: readonly string[]
}

function parseSkillFrontmatter(markdown: string, fallbackName: string): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)
  if (!match?.[1]) {
    return { name: fallbackName, description: '' }
  }
  try {
    const parsed = YAML.parse(match[1]) as { name?: unknown; description?: unknown } | null
    return {
      name: typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim() : fallbackName,
      description: typeof parsed?.description === 'string' ? parsed.description.trim() : '',
    }
  } catch {
    return { name: fallbackName, description: '' }
  }
}

async function existsDir(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory()
  } catch {
    return false
  }
}

async function existsFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

export async function discoverSkillsInRoot(
  rootDir: string,
  source: DiscoveredSkill['source'],
): Promise<DiscoveredSkill[]> {
  if (!(await existsDir(rootDir))) return []
  const entries = await readdir(rootDir, { withFileTypes: true })
  const found: DiscoveredSkill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const skillDir = join(rootDir, entry.name)
    const skillFile = join(skillDir, 'SKILL.md')
    if (!(await existsFile(skillFile))) continue
    const raw = await readFile(skillFile, 'utf8')
    const meta = parseSkillFrontmatter(raw, entry.name)
    found.push({
      name: meta.name,
      description: meta.description,
      skillDir,
      skillFile,
      source,
      content: raw,
    })
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

async function computeDirectoryTreeHash(rootDir: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (relPrefix === '' && (entry.name === '.seeded-manifest.json' || entry.name === '.snapshot.json')) continue
      const fullPath = join(dir, entry.name)
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        hash.update(`D:${relPath}\0`)
        await walk(fullPath, relPath)
      } else if (entry.isFile()) {
        hash.update(`F:${relPath}\0`)
        hash.update(await readFile(fullPath))
        hash.update('\0')
      }
    }
  }
  await walk(rootDir, '')
  return hash.digest('hex').slice(0, 24)
}

function safeSkillDirSlug(skill: DiscoveredSkill): string {
  const dirBase = basename(skill.skillDir)
  try {
    return sanitizePathSegment(dirBase)
  } catch {
    try {
      return sanitizePathSegment(skill.name)
    } catch {
      return `skill-${createHash('sha256').update(skill.skillDir).digest('hex').slice(0, 10)}`
    }
  }
}

interface SeededManifest {
  version: 1
  roles: Record<string, { seededHash: string; updatedAt: string }>
}

export class RolePackStore {
  constructor(
    private readonly globalRolesRoot: string,
    private readonly bundledTemplatesRoot?: string,
  ) {}

  projectRolesRoot(workspacePath: string): string {
    return join(resolve(workspacePath), '.team-buddy', 'roles')
  }

  projectRoleSnapshotsRoot(workspacePath: string): string {
    return join(resolve(workspacePath), '.team-buddy', 'role-snapshots')
  }

  /**
   * Snapshot a global RolePack referenced by a project member into
   * `<workspacePath>/.team-buddy/role-snapshots/<roleId>/` so migrating the
   * project folder to another machine can auto-hydrate missing or customized roles.
   */
  async snapshotGlobalRoleForProject(workspacePath: string, roleId: string): Promise<boolean> {
    const safeId = sanitizePathSegment(roleId)
    const srcDir = assertInsideRoot(this.globalRolesRoot, join(this.globalRolesRoot, safeId))
    if (!(await existsFile(join(srcDir, 'role.yaml')))) {
      return false
    }

    const packHash = await computeDirectoryTreeHash(srcDir)
    const snapshotsRoot = this.projectRoleSnapshotsRoot(workspacePath)
    const dstDir = assertInsideRoot(snapshotsRoot, join(snapshotsRoot, safeId))
    const metaPath = join(dstDir, '.snapshot.json')

    if (await existsFile(metaPath)) {
      try {
        const existing = JSON.parse(await readFile(metaPath, 'utf8')) as { packHash?: string }
        if (existing.packHash === packHash && (await existsFile(join(dstDir, 'role.yaml')))) {
          return false
        }
      } catch {
        // rewrite snapshot
      }
    }

    await mkdir(snapshotsRoot, { recursive: true })
    await rm(dstDir, { recursive: true, force: true })
    await cp(srcDir, dstDir, {
      recursive: true,
      force: true,
      filter: src => basename(src) !== '.seeded-manifest.json',
    })
    await writeFile(
      metaPath,
      `${JSON.stringify({ version: 1, roleId: safeId, packHash, exportedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    )
    return true
  }

  /**
   * Auto-hydrate global roles referenced by migrated/restored project members:
   * - Missing on target machine + snapshot present -> initialize into `~/.dsh/team-buddy/roles/<roleId>/`.
   * - Exists on target machine with different hash + snapshot present -> NEVER overwrite global;
   *   materialize into `<workspacePath>/.team-buddy/roles/<roleId>/` as a project-level override.
   * - Missing on target machine + no snapshot -> create a minimal safe read-only fallback project role
   *   so historical tasks/threads still open cleanly.
   */
  async hydrateGlobalRolesForProject(
    workspacePath: string,
    referencedGlobalRoleIds: readonly string[],
  ): Promise<RoleHydrationResult> {
    const hydratedGlobal: string[] = []
    const hydratedProjectOverride: string[] = []
    const fallbackPlaceholders: string[] = []
    const uniqueIds = [...new Set(referencedGlobalRoleIds.filter(Boolean))]

    for (const rawId of uniqueIds) {
      let safeId: string
      try {
        safeId = sanitizePathSegment(rawId)
      } catch {
        continue
      }

      const projRolesRoot = this.projectRolesRoot(workspacePath)
      const projRoleDir = assertInsideRoot(projRolesRoot, join(projRolesRoot, safeId))
      if (await existsFile(join(projRoleDir, 'role.yaml'))) {
        // Project already has a project-level override for this role.
        continue
      }

      const snapshotsRoot = this.projectRoleSnapshotsRoot(workspacePath)
      const snapDir = assertInsideRoot(snapshotsRoot, join(snapshotsRoot, safeId))
      const hasSnapshot = await existsFile(join(snapDir, 'role.yaml'))

      const globalDir = assertInsideRoot(this.globalRolesRoot, join(this.globalRolesRoot, safeId))
      const hasGlobal = await existsFile(join(globalDir, 'role.yaml'))

      if (!hasGlobal) {
        if (hasSnapshot) {
          await mkdir(this.globalRolesRoot, { recursive: true })
          await cp(snapDir, globalDir, {
            recursive: true,
            force: true,
            filter: src => basename(src) !== '.snapshot.json',
          })
          hydratedGlobal.push(safeId)
        } else {
          // Extreme fallback when neither global nor snapshot exists: safe read-only placeholder in project scope.
          await mkdir(projRoleDir, { recursive: true })
          await writeFile(
            join(projRoleDir, 'role.yaml'),
            [
              'apiVersion: team-buddy/v1',
              'kind: Role',
              `id: ${safeId}`,
              `name: "${safeId} (Recovered Placeholder)"`,
              'description: Auto-generated read-only placeholder for a migrated global role whose RolePack was missing.',
              'charter: ./AGENTS.md',
              'runtime:',
              '  default: dsh',
              '  allowed: [dsh, codex, antigravity, claude, qoder]',
              'capabilities:',
              '  fs: read',
              '  shell: none',
              '  network: false',
              '  mcp: [team]',
              'skills:',
              '  roots: [./skills]',
              '  inheritWorkspaceSkills: true',
              'workspace:',
              '  mode: readonly',
              '  branchPrefix: tb/',
              '  cleanup: keep',
              'budget:',
              '  maxTurnsPerRun: 12',
              '  maxTokensPerDay: 10000000',
              '',
            ].join('\n'),
            'utf8',
          )
          await writeFile(
            join(projRoleDir, 'AGENTS.md'),
            `# ${safeId} (Recovered Placeholder)\n\nThis role was auto-recovered as a read-only placeholder after project migration because neither a global RolePack nor a snapshot was found. Please update its configuration in Roles & Members.\n`,
            'utf8',
          )
          await writeFile(join(projRoleDir, 'mcp.json'), '{\n  "mcpServers": {}\n}\n', 'utf8')
          fallbackPlaceholders.push(safeId)
        }
        continue
      }

      // Target machine ALREADY has a global role with the same ID.
      if (hasSnapshot) {
        const [globalHash, snapHash] = await Promise.all([
          computeDirectoryTreeHash(globalDir),
          computeDirectoryTreeHash(snapDir),
        ])
        if (globalHash !== snapHash) {
          // Never overwrite target machine's existing global role -> drop snapshot as project-level override!
          await mkdir(projRolesRoot, { recursive: true })
          await cp(snapDir, projRoleDir, {
            recursive: true,
            force: true,
            filter: src => basename(src) !== '.snapshot.json',
          })
          hydratedProjectOverride.push(safeId)
        }
      }
    }

    return { hydratedGlobal, hydratedProjectOverride, fallbackPlaceholders }
  }

  /**
   * Synchronize bundled default RolePacks into the global roles directory:
   * - Newly added bundled roles are copied in full.
   * - Existing unmodified default roles are overwritten whenever the bundled version changes.
   * - Default roles modified by the user (current tree hash != last seeded hash) are preserved untouched.
   */
  async ensureSeeded(): Promise<void> {
    await mkdir(this.globalRolesRoot, { recursive: true })
    if (!this.bundledTemplatesRoot || !(await existsDir(this.bundledTemplatesRoot))) return

    const manifestPath = join(this.globalRolesRoot, '.seeded-manifest.json')
    let manifest: SeededManifest = { version: 1, roles: {} }
    if (await existsFile(manifestPath)) {
      try {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<SeededManifest>
        if (parsed && typeof parsed === 'object' && parsed.roles && typeof parsed.roles === 'object') {
          manifest = { version: 1, roles: { ...parsed.roles } }
        }
      } catch {
        manifest = { version: 1, roles: {} }
      }
    }

    const templates = await readdir(this.bundledTemplatesRoot, { withFileTypes: true })
    const now = new Date().toISOString()

    for (const entry of templates) {
      if (!entry.isDirectory()) continue
      const roleId = entry.name
      const srcDir = join(this.bundledTemplatesRoot, roleId)
      if (!(await existsFile(join(srcDir, 'role.yaml')))) continue

      const dstDir = join(this.globalRolesRoot, roleId)
      const bundledHash = await computeDirectoryTreeHash(srcDir)
      const prevSeededHash = manifest.roles[roleId]?.seededHash

      if (!(await existsDir(dstDir))) {
        await cp(srcDir, dstDir, { recursive: true, force: true })
        manifest.roles[roleId] = { seededHash: bundledHash, updatedAt: now }
        continue
      }

      const currentHash = await computeDirectoryTreeHash(dstDir)
      const userModified = prevSeededHash !== undefined && currentHash !== prevSeededHash
      if (userModified) {
        // Preserve user-customized default role without overwriting.
        continue
      }

      if (currentHash !== bundledHash) {
        await rm(dstDir, { recursive: true, force: true })
        await cp(srcDir, dstDir, { recursive: true, force: true })
      }
      manifest.roles[roleId] = { seededHash: bundledHash, updatedAt: now }
    }

    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }

  /**
   * Load all valid RolePacks visible to a Team: global roles overlaid by project-level roles
   * under `<workspace>/.team-buddy/roles/`. Project roles override same-id global roles.
   */
  async listEffectiveRoles(workspacePath?: string, teamId?: string): Promise<LoadedRolePack[]> {
    const merged = new Map<string, LoadedRolePack>()

    const globalPacks = await this.scanRolesDir(this.globalRolesRoot, 'global', undefined, workspacePath)
    for (const pack of globalPacks) {
      merged.set(pack.id, pack)
    }

    if (workspacePath) {
      const projectPacks = await this.scanRolesDir(this.projectRolesRoot(workspacePath), 'project', teamId, workspacePath)
      for (const pack of projectPacks) {
        merged.set(pack.id, pack)
      }
    }

    return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id))
  }

  /**
   * List roles keeping global and project scopes separate (for the Roles UI tab).
   */
  async listAllScopedRoles(workspacePath?: string, teamId?: string): Promise<LoadedRolePack[]> {
    const globalPacks = await this.scanRolesDir(this.globalRolesRoot, 'global', undefined, workspacePath)
    const projectPacks = workspacePath
      ? await this.scanRolesDir(this.projectRolesRoot(workspacePath), 'project', teamId, workspacePath)
      : []
    return [...projectPacks, ...globalPacks]
  }

  async loadRolePack(
    roleId: string,
    scope: RoleScope,
    workspacePath?: string,
    teamId?: string,
  ): Promise<LoadedRolePack> {
    const root = scope === 'project'
      ? (() => {
          if (!workspacePath) throw new TeamBuddyError('role/missing-workspace', 'Project scope requires workspacePath')
          return this.projectRolesRoot(workspacePath)
        })()
      : this.globalRolesRoot
    const dir = assertInsideRoot(root, join(root, sanitizePathSegment(roleId)))
    return this.loadRolePackFromDir(dir, scope, teamId, workspacePath)
  }

  async saveRolePack(input: RolePackSaveInput): Promise<LoadedRolePack> {
    const safeId = sanitizePathSegment(input.roleId)
    const parsedRoleYaml = YAML.parse(input.roleYamlText) as unknown
    const parsedMcpJson = input.mcpJsonText.trim() ? (JSON.parse(input.mcpJsonText) as unknown) : { mcpServers: {} }
    const { role, result } = validateRolePackConfig(parsedRoleYaml, parsedMcpJson)
    if (!result.valid || !role) {
      throw new TeamBuddyError('role/invalid', `RolePack validation failed:\n${result.errors.join('\n')}`)
    }
    if (role.id !== safeId) {
      throw new TeamBuddyError('role/id-mismatch', `role.yaml id "${role.id}" must match target directory "${safeId}"`)
    }
    if (!input.charterText.trim()) {
      throw new TeamBuddyError('role/empty-charter', 'AGENTS.md charter content must not be empty')
    }

    const baseRoot = input.scope === 'project'
      ? (() => {
          if (!input.workspacePath) throw new TeamBuddyError('role/missing-workspace', 'Project scope requires workspacePath')
          return this.projectRolesRoot(input.workspacePath)
        })()
      : this.globalRolesRoot

    await mkdir(baseRoot, { recursive: true })
    const packDir = assertInsideRoot(baseRoot, join(baseRoot, safeId))
    const exists = await existsFile(join(packDir, 'role.yaml'))
    if (input.mode === 'create' && exists) {
      throw new TeamBuddyError('role/already-exists', `RolePack "${safeId}" (${input.scope}) already exists`)
    }
    if (input.mode === 'edit' && !exists) {
      throw new TeamBuddyError('role/not-found', `RolePack "${safeId}" (${input.scope}) does not exist; role id cannot be changed`)
    }
    await mkdir(packDir, { recursive: true })

    const charterPath = assertInsideRoot(packDir, resolve(packDir, role.charter))
    await mkdir(resolve(charterPath, '..'), { recursive: true })
    await writeFile(join(packDir, 'role.yaml'), input.roleYamlText, 'utf8')
    await writeFile(charterPath, input.charterText, 'utf8')
    await writeFile(join(packDir, 'mcp.json'), input.mcpJsonText.trim() || '{\n  "mcpServers": {}\n}\n', 'utf8')

    if (input.skills !== undefined) {
      const skillsRoot = join(packDir, 'skills')
      await mkdir(skillsRoot, { recursive: true })
      const keptDirs = new Set<string>()
      for (const skill of input.skills) {
        const safeSkill = sanitizePathSegment(skill.name)
        keptDirs.add(safeSkill)
        const skillDir = assertInsideRoot(skillsRoot, join(skillsRoot, safeSkill))
        await mkdir(skillDir, { recursive: true })
        await writeFile(join(skillDir, 'SKILL.md'), skill.content, 'utf8')
      }
      if (input.replaceSkills) {
        const entries = await readdir(skillsRoot, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isDirectory() && !keptDirs.has(entry.name)) {
            const obsolete = assertInsideRoot(skillsRoot, join(skillsRoot, entry.name))
            await rm(obsolete, { recursive: true, force: true })
          }
        }
        // Clean up legacy `.agents/skills` copy if migrating an existing role pack on save.
        const legacySkillsRoot = assertInsideRoot(packDir, join(packDir, '.agents', 'skills'))
        if (await existsDir(legacySkillsRoot)) {
          await rm(legacySkillsRoot, { recursive: true, force: true })
        }
      }
    }

    return this.loadRolePackFromDir(packDir, input.scope, undefined, input.workspacePath)
  }

  async deleteRolePack(roleId: string, scope: RoleScope, workspacePath?: string): Promise<void> {
    const safeId = sanitizePathSegment(roleId)
    const baseRoot = scope === 'project'
      ? (() => {
          if (!workspacePath) throw new TeamBuddyError('role/missing-workspace', 'Project scope requires workspacePath')
          return this.projectRolesRoot(workspacePath)
        })()
      : this.globalRolesRoot
    const packDir = assertInsideRoot(baseRoot, join(baseRoot, safeId))
    if (!(await existsDir(packDir))) {
      throw new TeamBuddyError('role/not-found', `RolePack "${safeId}" (${scope}) was not found`)
    }
    await rm(packDir, { recursive: true, force: true })
  }

  private async scanRolesDir(
    rolesDir: string,
    scope: RoleScope,
    teamId?: string,
    workspacePath?: string,
  ): Promise<LoadedRolePack[]> {
    if (!(await existsDir(rolesDir))) return []
    const entries = await readdir(rolesDir, { withFileTypes: true })
    const packs: LoadedRolePack[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const packDir = join(rolesDir, entry.name)
      if (!(await existsFile(join(packDir, 'role.yaml')))) continue
      packs.push(await this.loadRolePackFromDir(packDir, scope, teamId, workspacePath))
    }
    return packs
  }

  async loadRolePackFromDir(
    packDir: string,
    scope: RoleScope,
    teamId?: string,
    workspacePath?: string,
  ): Promise<LoadedRolePack> {
    const resolvedPackDir = resolve(packDir)
    const roleYamlRaw = await readFile(join(resolvedPackDir, 'role.yaml'), 'utf8')
    const mcpFile = join(resolvedPackDir, 'mcp.json')
    const mcpJsonRaw = (await existsFile(mcpFile)) ? await readFile(mcpFile, 'utf8') : '{"mcpServers":{}}'

    const { role, mcp, result } = validateRolePackConfig(YAML.parse(roleYamlRaw), JSON.parse(mcpJsonRaw))
    if (!result.valid || !role || !mcp) {
      throw new TeamBuddyError('role/invalid', `Invalid RolePack at ${resolvedPackDir}: ${result.errors.join('; ')}`)
    }

    const charterPath = assertInsideRoot(resolvedPackDir, resolve(resolvedPackDir, role.charter))
    if (!(await existsFile(charterPath))) {
      throw new TeamBuddyError('role/missing-charter', `Charter file "${role.charter}" not found in ${resolvedPackDir}`)
    }
    const charterContent = await readFile(charterPath, 'utf8')

    // Discover role skills + optional project workspace skills (deduped by skill name, role overrides workspace).
    const skillMap = new Map<string, DiscoveredSkill>()
    if (role.skills.inheritWorkspaceSkills && workspacePath) {
      const wsSkillsDir = join(resolve(workspacePath), '.agents', 'skills')
      for (const skill of await discoverSkillsInRoot(wsSkillsDir, 'workspace')) {
        skillMap.set(skill.name, skill)
      }
    }
    const seenRoleSkillRoots = new Set<string>()
    const orderedRoleSkillRoots: string[] = []
    for (const relRoot of role.skills.roots) {
      const absRoot = assertInsideRoot(resolvedPackDir, resolve(resolvedPackDir, relRoot), true)
      if (!seenRoleSkillRoots.has(absRoot)) {
        seenRoleSkillRoots.add(absRoot)
        orderedRoleSkillRoots.push(absRoot)
      }
    }
    // Always include canonical `<rolePack>/skills` last so newly saved skills take precedence
    // even if an older role.yaml still lists `./.agents/skills`.
    const canonicalRoleSkillsRoot = assertInsideRoot(resolvedPackDir, resolve(resolvedPackDir, './skills'), true)
    if (!seenRoleSkillRoots.has(canonicalRoleSkillsRoot)) {
      orderedRoleSkillRoots.push(canonicalRoleSkillsRoot)
    }
    for (const absRoot of orderedRoleSkillRoots) {
      for (const skill of await discoverSkillsInRoot(absRoot, 'role')) {
        skillMap.set(skill.name, skill)
      }
    }

    const skills = [...skillMap.values()].sort((a, b) => a.name.localeCompare(b.name))
    const hash = createHash('sha256')
    hash.update(roleYamlRaw)
    hash.update('\0')
    hash.update(charterContent)
    hash.update('\0')
    hash.update(mcpJsonRaw)
    for (const s of skills) {
      hash.update('\0')
      hash.update(s.name)
      hash.update(await readFile(s.skillFile, 'utf8'))
    }

    return {
      id: role.id,
      scope,
      ...(teamId === undefined ? {} : { teamId }),
      packPath: resolvedPackDir,
      packHash: hash.digest('hex').slice(0, 16),
      config: role,
      roleYamlText: roleYamlRaw,
      charterContent,
      mcp,
      mcpJsonText: mcpJsonRaw,
      skills,
      highRiskFlags: result.highRiskFlags,
    }
  }

  /**
   * Build the 3-runtime materialization preview shown in the Roles UI tab.
   */
  buildMaterializationPreview(pack: LoadedRolePack, sampleMemberId = 'member-preview'): MaterializationPreview {
    const safeMember = memberDirName(sampleMemberId)
    const externalMcpNames = pack.config.capabilities.mcp.filter(n => n !== RESERVED_MCP_TEAM_NAME)
    const warnings: string[] = []

    const dshPreset = {
      id: `tb-${safeMember}`,
      name: `${pack.config.name} (${pack.scope})`,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: '<AGENTS.md + Team Buddy protocol>' } },
        { id: 'tool-presentation', name: '@deepseek-ai/dsh-agent-tool-presentation', config: { mode: 'native' } },
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { applyPatch: false } },
        { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search' },
        ...(pack.config.capabilities.shell !== 'none' ? [{ id: 'tool-shell', name: '@deepseek-ai/dsh-tool-pwsh|bash' }] : []),
        ...(pack.config.capabilities.network ? [{ id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { fetch: true } }] : []),
        {
          id: 'skills',
          name: 'cordis:group',
          group: true,
          isolate: { skills: true },
          config: [
            { id: 'skill-registry', name: '@deepseek-ai/dsh-skill' },
            { id: 'member-skills', name: '@dsh-team-buddy/dsh-team-buddy/member-skills', config: { roots: pack.skills.map(s => basename(s.skillDir)) } },
            { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
          ],
        },
        { id: 'member-context', name: '@dsh-team-buddy/dsh-team-buddy/member-context' },
        { id: 'team-tools', name: '@dsh-team-buddy/dsh-team-buddy/tools', config: { only: [...TB_TOOL_NAMES] } },
        ...externalMcpNames.map(server => ({
          id: `mcp-${server}`,
          name: '@deepseek-ai/dsh-mcp-client',
          config: { serverName: `tb-${safeMember}-${server}`, failOnStartupError: false },
        })),
      ],
    }

    const codexSandbox =
      pack.config.runtime.options?.codex?.sandbox ??
      (pack.config.capabilities.fs === 'write' ? 'workspace-write' : 'read-only')

    const codexRoleSkillPaths = pack.skills
      .filter(s => s.source !== 'workspace')
      .map(s => `.agents/skills/tb-${safeMember}-${safeSkillDirSlug(s)}/`)

    const codexPreview = [
      `# Codex runtime preview (app-server / OAR)`,
      `approvalPolicy = "${pack.config.runtime.options?.codex?.approvalPolicy ?? 'never'}"`,
      `sandbox = "${codexSandbox}"`,
      `model = "${pack.config.runtime.model?.codex || '<inherit default>'}"`,
      `# Role skills materialized into worktree (hidden via .git/info/exclude):`,
      ...(codexRoleSkillPaths.length > 0
        ? codexRoleSkillPaths.map(p => `#   ${p}SKILL.md`)
        : ['#   (none)']),
      `# MCP injected via thread/start.config or -c (no auth.json copy):`,
      `#   mcp_servers.team = team-bridge stdio (session-scoped Bearer token)`,
      ...externalMcpNames.map(s => `#   mcp_servers.${s} = ${pack.mcp.mcpServers[s]?.command ?? pack.mcp.mcpServers[s]?.url ?? ''}`),
    ].join('\n')

    const agyTools: string[] = []
    if (pack.config.capabilities.fs === 'read' || pack.config.capabilities.fs === 'write') {
      agyTools.push('read_file', 'list_dir', 'grep_search')
    }
    if (pack.config.capabilities.fs === 'write') {
      agyTools.push('edit_file', 'write_file')
    }
    if (pack.config.capabilities.shell !== 'none') {
      agyTools.push('run_command')
    }
    const agyExcludeEntries = [
      `.agents/agents/tb-${safeMember}/`,
      ...pack.skills.filter(s => s.source !== 'workspace').map(s => `.agents/skills/tb-${safeMember}-${safeSkillDirSlug(s)}/`),
    ]

    const agyAgentMd = [
      '---',
      `name: tb-${safeMember}`,
      `description: ${JSON.stringify(pack.config.description)}`,
      `tools: [${agyTools.join(', ')}]`,
      `mainAgent: true`,
      `subagent: false`,
      `model: ${pack.config.runtime.model?.antigravity || 'inherit'}`,
      `commandExecutionPolicy: ${pack.config.runtime.options?.antigravity?.commandExecutionPolicy ?? 'sandbox'}`,
      '---',
      '',
      pack.charterContent.trim(),
    ].join('\n')

    const claudePermissionMode =
      pack.config.runtime.options?.claude?.permissionMode ??
      (pack.config.capabilities.fs === 'write' ? 'acceptEdits' : 'auto')

    const claudePreview = [
      `# Claude Code CLI runtime preview (2.1.356 stream-json)`,
      `permissionMode = "${claudePermissionMode}"`,
      `model = "${pack.config.runtime.model?.claude || '<inherit default>'}"`,
      `# Skills materialized into external runtime dir (--add-dir, zero worktree pollution):`,
      ...(pack.skills.length > 0
        ? pack.skills.map(s => `#   ${s.name} (${s.source})`)
        : ['#   (none)']),
      `# MCP injected via --mcp-config --strict-mcp-config:`,
      `#   mcpServers.team = team-bridge stdio (session-scoped Bearer token)`,
      ...externalMcpNames.map(s => `#   mcpServers.${s} = ${pack.mcp.mcpServers[s]?.command ?? pack.mcp.mcpServers[s]?.url ?? ''}`),
    ].join('\n')

    const qoderPermissionMode =
      pack.config.runtime.options?.qoder?.permissionMode ??
      (pack.config.capabilities.fs === 'write' ? 'accept_edits' : 'default')

    const qoderPreview = [
      `# Qoder CN CLI runtime preview (1.1.108 ACP)`,
      `permissionMode = "${qoderPermissionMode}"`,
      `model = "${pack.config.runtime.model?.qoder || '<inherit default>'}"`,
      `# Skills materialized into external runtime dir (--add-dir, zero worktree pollution):`,
      ...(pack.skills.length > 0
        ? pack.skills.map(s => `#   ${s.name} (${s.source})`)
        : ['#   (none)']),
      `# MCP injected via ACP session/new:`,
      `#   mcpServers.team = team-bridge stdio (session-scoped Bearer token)`,
      ...externalMcpNames.map(s => `#   mcpServers.${s} = ${pack.mcp.mcpServers[s]?.command ?? pack.mcp.mcpServers[s]?.url ?? ''}`),
    ].join('\n')

    if (pack.highRiskFlags.length > 0) {
      warnings.push(`High-risk capabilities declared: ${pack.highRiskFlags.join(', ')}`)
    }

    return {
      roleId: pack.id,
      scope: pack.scope,
      dshPresetYaml: YAML.stringify(dshPreset),
      codexConfigPreview: codexPreview,
      antigravityAgentMd: agyAgentMd,
      antigravityExcludeEntries: agyExcludeEntries,
      claudeConfigPreview: claudePreview,
      qoderConfigPreview: qoderPreview,
      warnings,
    }
  }
}

export function resolveMcpSecrets(
  mcp: McpJsonConfig,
  resolveSecret: (key: string) => string | undefined,
): McpJsonConfig {
  const out: Record<string, McpJsonConfig['mcpServers'][string]> = {}
  for (const [name, server] of Object.entries(mcp.mcpServers)) {
    const resolvedEnv: Record<string, string> = {}
    if (server.env) {
      for (const [k, v] of Object.entries(server.env)) {
        resolvedEnv[k] = v.replace(/\$\{secret:([^}]+)\}/g, (_m, key: string) => resolveSecret(key) ?? '')
      }
    }
    out[name] = {
      ...server,
      ...(server.env ? { env: resolvedEnv } : {}),
    }
  }
  return { mcpServers: out }
}
