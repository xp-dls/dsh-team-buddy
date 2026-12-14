/**
 * Project-level directory & document placement specification (`.team-buddy/PROJECT.md`).
 *
 * - Read-only workspace scanner that inspects up to 3 levels of existing directories/files
 *   (skipping noise folders like `.git`, `node_modules`, `dist`, `.team-buddy`, etc.),
 *   detects tech stack & build/test commands, and synthesizes a clear `.team-buddy/PROJECT.md`.
 * - Persisted per-project inside `<workspacePath>/.team-buddy/PROJECT.md` (zero pollution of
 *   the repository root) and injected into every member's dynamic delivery prompt & `tb_context`.
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

export const PROJECT_SPEC_REL_PATH = '.team-buddy/PROJECT.md'

const IGNORED_DIRS = new Set([
  '.git',
  '.team-buddy',
  'node_modules',
  'dist',
  'build',
  'lib',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  'target',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.DS_Store',
])

const MAX_SCAN_DEPTH = 3
const MAX_SCAN_ENTRIES = 120
const MAX_ENTRIES_PER_DIR = 24
const MAX_PROJECT_SPEC_PROMPT_CHARS = 1600

export interface ProjectSpecScanSummary {
  readonly dirCount: number
  readonly fileCount: number
  readonly isGitRepo: boolean
  readonly detectedStack: readonly string[]
  readonly detectedCommands: readonly string[]
}

export interface ProjectSpecScanResult {
  readonly content: string
  readonly summary: ProjectSpecScanSummary
}

interface TreeNode {
  readonly name: string
  readonly isDir: boolean
  readonly children?: readonly TreeNode[]
  readonly truncatedCount?: number
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function scanTree(
  dirPath: string,
  depth: number,
  budget: { remaining: number; dirs: number; files: number },
): Promise<{ nodes: TreeNode[]; truncatedCount: number }> {
  if (depth > MAX_SCAN_DEPTH || budget.remaining <= 0) {
    return { nodes: [], truncatedCount: 0 }
  }
  let entries: Array<{ name: string; isDirectory: () => boolean }>
  try {
    entries = (await readdir(dirPath, { withFileTypes: true })) as Array<{
      name: string
      isDirectory: () => boolean
    }>
  } catch {
    return { nodes: [], truncatedCount: 0 }
  }

  const filtered = entries
    .filter(e => !IGNORED_DIRS.has(e.name))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  const nodes: TreeNode[] = []
  let truncatedCount = 0

  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i]!
    if (nodes.length >= MAX_ENTRIES_PER_DIR || budget.remaining <= 0) {
      truncatedCount += filtered.length - i
      break
    }
    budget.remaining--
    if (entry.isDirectory()) {
      budget.dirs++
      const childScan =
        depth < MAX_SCAN_DEPTH
          ? await scanTree(join(dirPath, entry.name), depth + 1, budget)
          : { nodes: [], truncatedCount: 0 }
      nodes.push({
        name: entry.name,
        isDir: true,
        ...(childScan.nodes.length > 0 ? { children: childScan.nodes } : {}),
        ...(childScan.truncatedCount > 0 ? { truncatedCount: childScan.truncatedCount } : {}),
      })
    } else {
      budget.files++
      nodes.push({ name: entry.name, isDir: false })
    }
  }

  return { nodes, truncatedCount }
}

function annotateTopLevelDir(name: string): string {
  const lower = name.toLowerCase()
  if (['src', 'app', 'apps', 'packages', 'lib', 'core', 'backend', 'frontend', 'server', 'client'].includes(lower)) {
    return '  # Source code'
  }
  if (['docs', 'doc', 'documentation', 'wiki'].includes(lower)) {
    return '  # Project documentation'
  }
  if (['tests', 'test', '__tests__', 'spec', 'specs', 'e2e'].includes(lower)) {
    return '  # Automated tests'
  }
  if (['scripts', 'bin', 'tools'].includes(lower)) {
    return '  # Build & helper scripts'
  }
  if (['public', 'static', 'assets'].includes(lower)) {
    return '  # Static assets'
  }
  if (['config', 'configs'].includes(lower)) {
    return '  # Configuration files'
  }
  if (['reports', 'output', 'outputs', 'deliverables'].includes(lower)) {
    return '  # Reports & deliverables'
  }
  return ''
}

function renderTreeLines(
  nodes: readonly TreeNode[],
  prefix: string,
  isRootLevel: boolean,
  out: string[],
  truncatedCount = 0,
): void {
  for (const node of nodes) {
    const suffix = node.isDir ? '/' : ''
    const note = isRootLevel && node.isDir ? annotateTopLevelDir(node.name) : ''
    out.push(`${prefix}${node.name}${suffix}${note}`)
    if (node.children && node.children.length > 0) {
      renderTreeLines(node.children, `${prefix}  `, false, out, node.truncatedCount ?? 0)
    } else if (node.truncatedCount && node.truncatedCount > 0) {
      out.push(`${prefix}  ... (+${node.truncatedCount} more)`)
    }
  }
  if (truncatedCount > 0) {
    out.push(`${prefix}... (+${truncatedCount} more)`)
  }
}

async function detectStackAndCommands(workspacePath: string): Promise<{
  stack: string[]
  commands: string[]
}> {
  const stack: string[] = []
  const commands: string[] = []

  // Node / TypeScript (package.json)
  const pkgPath = join(workspacePath, 'package.json')
  try {
    const raw = await readFile(pkgPath, 'utf8')
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      scripts?: Record<string, string>
      workspaces?: unknown
    }
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
    const hasTs = 'typescript' in allDeps || (await pathExists(join(workspacePath, 'tsconfig.json')))
    stack.push(hasTs ? 'Node.js / TypeScript' : 'Node.js / JavaScript')
    if (pkg.workspaces) stack.push('Monorepo Workspaces')
    if ('react' in allDeps) stack.push('React')
    if ('vue' in allDeps) stack.push('Vue')
    if ('next' in allDeps) stack.push('Next.js')
    if ('vite' in allDeps) stack.push('Vite')
    if ('vitest' in allDeps) stack.push('Vitest')
    if ('jest' in allDeps) stack.push('Jest')

    const pm = (await pathExists(join(workspacePath, 'pnpm-lock.yaml')))
      ? 'pnpm'
      : (await pathExists(join(workspacePath, 'yarn.lock')))
        ? 'yarn'
        : 'npm'
    const runPrefix = pm === 'npm' ? 'npm run' : pm
    const preferredScripts = ['typecheck', 'lint', 'build', 'test', 'dev']
    const scripts = pkg.scripts ?? {}
    for (const key of preferredScripts) {
      if (typeof scripts[key] === 'string' && scripts[key].trim().length > 0) {
        const cmd = key === 'test' && pm === 'npm' ? 'npm test' : `${runPrefix} ${key}`
        commands.push(`\`${cmd}\` — ${scripts[key].trim()}`)
      }
    }
  } catch {
    // No package.json
  }

  // Python
  if ((await pathExists(join(workspacePath, 'pyproject.toml'))) || (await pathExists(join(workspacePath, 'requirements.txt')))) {
    stack.push('Python')
    if (commands.length === 0) {
      commands.push('`pytest` — Run Python test suite')
    }
  }

  // Rust
  if (await pathExists(join(workspacePath, 'Cargo.toml'))) {
    stack.push('Rust')
    commands.push('`cargo test` — Run Rust tests', '`cargo build` — Build Rust workspace')
  }

  // Go
  if (await pathExists(join(workspacePath, 'go.mod'))) {
    stack.push('Go')
    commands.push('`go test ./...` — Run Go tests')
  }

  // Java / Maven / Gradle
  if (await pathExists(join(workspacePath, 'pom.xml'))) {
    stack.push('Java (Maven)')
    commands.push('`mvn test` — Run Maven tests')
  } else if (
    (await pathExists(join(workspacePath, 'build.gradle'))) ||
    (await pathExists(join(workspacePath, 'build.gradle.kts')))
  ) {
    stack.push('JVM (Gradle)')
    commands.push('`./gradlew test` — Run Gradle tests')
  }

  return {
    stack: [...new Set(stack)],
    commands: [...new Set(commands)],
  }
}

export async function scanWorkspaceAndGenerateProjectSpec(
  workspacePath: string,
  projectName?: string,
): Promise<ProjectSpecScanResult> {
  const displayName = projectName?.trim() || basename(workspacePath) || 'Project'
  const isGitRepo = await pathExists(join(workspacePath, '.git'))
  const budget = { remaining: MAX_SCAN_ENTRIES, dirs: 0, files: 0 }
  const { nodes, truncatedCount } = await scanTree(workspacePath, 1, budget)
  const { stack, commands } = await detectStackAndCommands(workspacePath)

  const topDirNames = nodes.filter(n => n.isDir).map(n => n.name)
  const topDirLower = new Map(topDirNames.map(n => [n.toLowerCase(), n]))

  const codeDirs = ['packages', 'apps', 'src', 'app', 'frontend', 'backend', 'server', 'client']
    .map(k => topDirLower.get(k))
    .filter((v): v is string => v !== undefined)
  const docDir = ['docs', 'doc', 'documentation'].map(k => topDirLower.get(k)).find(Boolean)
  const testDir = ['tests', 'test', '__tests__', 'spec', 'e2e'].map(k => topDirLower.get(k)).find(Boolean)
  const scriptsDir = ['scripts', 'tools', 'bin'].map(k => topDirLower.get(k)).find(Boolean)

  const treeLines: string[] = [`${displayName}/`]
  if (nodes.length === 0) {
    treeLines.push('  (empty workspace)')
  } else {
    renderTreeLines(nodes, '  ', true, treeLines, truncatedCount)
  }

  const effectiveCodeTarget = codeDirs.length > 0 ? codeDirs.map(d => `\`${d}/\``).join(', ') : '`src/`'
  const effectiveDocRoot = docDir ?? 'docs'
  const effectiveTestTarget = testDir ? `\`${testDir}/\`` : '`tests/`'

  const placementRules: string[] = [
    `- **Source Code**: Place implementation code under ${effectiveCodeTarget}. Keep modules cohesive and follow existing folder boundaries.`,
    `- **Requirements & PRD Docs**: Place product requirements and feature specs under \`${effectiveDocRoot}/prd/\` (or \`${effectiveDocRoot}/prd.md\`).`,
    `- **Architecture & Technical Design Docs**: Place architecture designs, ADRs, and API contracts under \`${effectiveDocRoot}/architecture/\` (or \`${effectiveDocRoot}/system_design.md\`).`,
    `- **QA, Test Reports & Acceptance Docs**: Place verification plans, QA reports, and acceptance checklists under \`${effectiveDocRoot}/qa/\`.`,
    `- **Research & Reference Notes**: Place research reports, analysis memos, or non-code deliverables under \`${effectiveDocRoot}/research/\` (or \`reports/\` if dedicated).`,
    `- **Automated Tests**: Place unit and integration tests under ${effectiveTestTarget}.`,
  ]
  if (scriptsDir) {
    placementRules.push(`- **Build / Automation Scripts**: Place utility and build scripts under \`${scriptsDir}/\`.`)
  }
  placementRules.push(
    '- **Protected / Unmanaged Areas**: Never commit temporary scratch files, secrets (`.env`), or `.team-buddy/worktrees/` artifacts; do not place loose ad-hoc documents in the repository root unless explicitly requested.',
  )

  const lines: string[] = [
    `# Project Specification: ${displayName}`,
    '',
    '> Shared project-wide rules and conventions applicable to **all** team members (not limited to directory layout, documents, or code). Edit freely to add any constraints your project requires.',
    '',
    '## Overview',
    `- **Workspace Path**: \`${workspacePath}\``,
    `- **Workspace Type**: ${isGitRepo ? 'Git repository (isolated worktree branches per writable member)' : 'Non-Git directory (serialized write lock / concurrent reads)'}`,
    `- **Detected Stack**: ${stack.length > 0 ? stack.join(', ') : 'General / Language-agnostic (update as needed)'}`,
    '',
    '## Directory Structure (Auto-Scanned)',
    '```text',
    ...treeLines,
    '```',
    '',
    '## Directory & Document Placement (Examples)',
    ...placementRules,
    '',
    '## Code, Quality & Verification Standards',
    '- Keep changes minimal, cohesive, and consistent with existing codebase or document style.',
    '- Add or update automated tests / evidence for non-trivial changes before requesting review.',
    ...(commands.length > 0
      ? commands.map(c => `- Verification command: ${c}`)
      : ['- Verification commands: (none detected yet — add your build, lint, test, or check commands here.)']),
    '',
    '## General Member Constraints & Project Redlines',
    '- **Language & Terminology**: (e.g., use consistent language for docs/comments/reports and follow project domain terms.)',
    '- **Dependencies & Architecture**: (e.g., do not introduce new third-party dependencies or breaking schema/API changes without approval.)',
    '- **Security & Compliance**: Never hardcode credentials, tokens, or private user data; follow privacy and safety boundaries.',
    '- **Custom Project Rules**: Add any additional project-wide rules here (communication style, formatting, domain constraints, delivery checklists, etc.) — all members will follow them.',
    '',
  ]

  return {
    content: lines.join('\n'),
    summary: {
      dirCount: budget.dirs,
      fileCount: budget.files,
      isGitRepo,
      detectedStack: stack,
      detectedCommands: commands,
    },
  }
}

export async function readProjectSpecContent(workspacePath: string): Promise<string> {
  const filePath = join(workspacePath, '.team-buddy', 'PROJECT.md')
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return ''
  }
}

export async function writeProjectSpecContent(workspacePath: string, content: string): Promise<string> {
  const dir = join(workspacePath, '.team-buddy')
  await mkdir(dir, { recursive: true })
  const filePath = join(dir, 'PROJECT.md')
  await writeFile(filePath, content, 'utf8')
  return filePath
}

export function formatProjectSpecPromptSection(content: string): string | undefined {
  const trimmed = content.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= MAX_PROJECT_SPEC_PROMPT_CHARS) {
    return trimmed
  }
  return `${trimmed.slice(0, MAX_PROJECT_SPEC_PROMPT_CHARS - 64).trimEnd()}\n...(truncated; call tb_context for full .team-buddy/PROJECT.md)`
}

/**
 * Inspect a workspace directory (read-only) and return suggested executable verification commands
 * (build / typecheck / test) suitable for `triad-contract` Host objective verification.
 * Returns `[]` for non-code or unrecognized workspaces.
 */
export async function detectDefaultVerificationCommands(workspacePath: string): Promise<string[]> {
  const trimmed = workspacePath.trim()
  if (!trimmed) return []
  if (!(await pathExists(trimmed))) return []

  const cmds: string[] = []
  const pkgPath = join(trimmed, 'package.json')
  try {
    const raw = await readFile(pkgPath, 'utf8')
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> }
    const scripts = pkg.scripts ?? {}
    const pm = (await pathExists(join(trimmed, 'pnpm-lock.yaml')))
      ? 'pnpm'
      : (await pathExists(join(trimmed, 'yarn.lock')))
        ? 'yarn'
        : 'npm'
    const runPrefix = pm === 'npm' ? 'npm run' : pm
    for (const key of ['typecheck', 'build', 'test']) {
      if (typeof scripts[key] === 'string' && scripts[key].trim().length > 0) {
        const cmd = key === 'test' && pm === 'npm' ? 'npm test' : `${runPrefix} ${key}`
        cmds.push(cmd)
      }
    }
  } catch {
    // No package.json
  }

  if ((await pathExists(join(trimmed, 'pyproject.toml'))) || (await pathExists(join(trimmed, 'requirements.txt')))) {
    if (!cmds.includes('pytest')) cmds.push('pytest')
  }
  if (await pathExists(join(trimmed, 'Cargo.toml'))) {
    cmds.push('cargo test')
  }
  if (await pathExists(join(trimmed, 'go.mod'))) {
    cmds.push('go test ./...')
  }
  if (await pathExists(join(trimmed, 'pom.xml'))) {
    cmds.push('mvn test')
  } else if (
    (await pathExists(join(trimmed, 'build.gradle'))) ||
    (await pathExists(join(trimmed, 'build.gradle.kts')))
  ) {
    cmds.push('./gradlew test')
  }

  return [...new Set(cmds)]
}
