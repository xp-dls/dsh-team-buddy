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
import { basename, extname, join } from 'node:path'
import type { WorkMode } from '@dsh-team-buddy/dsh-team-buddy/shared'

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

function annotateTopLevelDir(name: string, workMode: WorkMode): string {
  const lower = name.toLowerCase()
  if (workMode === 'office') {
    if (['docs', 'doc', 'documentation', 'wiki', 'notes', 'research', '资料', '参考', '调研'].includes(lower)) {
      return '  # Reference docs & research notes'
    }
    if (['inputs', 'input', 'references', 'raw', 'source', '素材', '原始资料'].includes(lower)) {
      return '  # Source materials & baseline inputs'
    }
    if (['reports', 'output', 'outputs', 'deliverables', 'final', '产出', '交付', '报告'].includes(lower)) {
      return '  # Deliverables & final reports'
    }
    if (['templates', 'template', 'assets', 'media', '模板', '素材库'].includes(lower)) {
      return '  # Templates & visual assets'
    }
    if (['data', 'tables', 'sheets', 'excel', '数据', '表格'].includes(lower)) {
      return '  # Spreadsheets & datasets'
    }
    if (['slides', 'ppt', 'decks', 'presentations', '演示'].includes(lower)) {
      return '  # Presentations & decks'
    }
    return ''
  }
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
  workMode: WorkMode,
  truncatedCount = 0,
): void {
  for (const node of nodes) {
    const suffix = node.isDir ? '/' : ''
    const note = isRootLevel && node.isDir ? annotateTopLevelDir(node.name, workMode) : ''
    out.push(`${prefix}${node.name}${suffix}${note}`)
    if (node.children && node.children.length > 0) {
      renderTreeLines(node.children, `${prefix}  `, false, out, workMode, node.truncatedCount ?? 0)
    } else if (node.truncatedCount && node.truncatedCount > 0) {
      out.push(`${prefix}  ... (+${node.truncatedCount} more)`)
    }
  }
  if (truncatedCount > 0) {
    out.push(`${prefix}... (+${truncatedCount} more)`)
  }
}

function detectOfficeDocumentTypes(nodes: readonly TreeNode[]): string[] {
  const found = new Set<string>()
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (node.isDir) {
        if (node.children) walk(node.children)
        continue
      }
      const ext = extname(node.name).toLowerCase()
      if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') found.add('Spreadsheets (Excel / CSV)')
      else if (ext === '.docx' || ext === '.doc') found.add('Word Documents (.docx)')
      else if (ext === '.pptx' || ext === '.ppt') found.add('Presentations (PowerPoint)')
      else if (ext === '.pdf') found.add('PDF Documents (.pdf)')
      else if (ext === '.md' || ext === '.txt') found.add('Markdown / Text Notes (.md)')
      else if (['.png', '.jpg', '.jpeg', '.svg', '.webp'].includes(ext)) found.add('Visual Assets (Images)')
    }
  }
  walk(nodes)
  return [...found]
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
  workMode: WorkMode = 'code',
): Promise<ProjectSpecScanResult> {
  const displayName = projectName?.trim() || basename(workspacePath) || 'Project'
  const isGitRepo = await pathExists(join(workspacePath, '.git'))
  const budget = { remaining: MAX_SCAN_ENTRIES, dirs: 0, files: 0 }
  const { nodes, truncatedCount } = await scanTree(workspacePath, 1, budget)
  const treeLines: string[] = [`${displayName}/`]
  if (nodes.length === 0) {
    treeLines.push('  (empty workspace)')
  } else {
    renderTreeLines(nodes, '  ', true, treeLines, workMode, truncatedCount)
  }

  const topDirNames = nodes.filter(n => n.isDir).map(n => n.name)
  const topDirLower = new Map(topDirNames.map(n => [n.toLowerCase(), n]))

  if (workMode === 'office') {
    const docTypes = detectOfficeDocumentTypes(nodes)
    const refDir = ['inputs', 'references', 'raw', 'docs', 'doc', '资料', '参考']
      .map(k => topDirLower.get(k))
      .find(Boolean)
    const deliverableDir = ['deliverables', 'reports', 'outputs', 'output', '交付', '产出', '报告']
      .map(k => topDirLower.get(k))
      .find(Boolean)
    const templateDir = ['templates', 'template', 'assets', '模板'].map(k => topDirLower.get(k)).find(Boolean)

    const effectiveDocRoot = ['docs', 'doc'].map(k => topDirLower.get(k)).find(Boolean) ?? 'docs'
    const effectiveDeliverableRoot = deliverableDir ?? 'deliverables'
    const effectiveInputRoot = refDir ?? 'inputs'

    const officePlacementRules: string[] = [
      `- **Source Materials & Reference Files**: Treat original materials under \`${effectiveInputRoot}/\` (or existing root reference documents) as read-only baselines; never overwrite source files unless explicitly requested.`,
      `- **Analysis, Research & Review Notes**: Place working analysis, meeting notes, architecture/product review checklists, and intermediate drafts under \`${effectiveDocRoot}/research/\` (or \`${effectiveDocRoot}/notes/\`).`,
      `- **Final Deliverables (Docs / Spreadsheets / Slides)**: Place finalized reports, plans, Excel workbooks, Word docs, and PPT decks under \`${effectiveDeliverableRoot}/\` (or update the explicitly designated deliverable file in place with a clear change log).`,
      ...(templateDir
        ? [`- **Templates & Visual Assets**: Reuse existing templates and visual assets under \`${templateDir}/\` to keep formatting and branding consistent.`]
        : ['- **Templates & Visual Assets**: Keep reusable document/slide templates and charts organized under `templates/` or `assets/`.']),
      '- **Protected / Clean Workspace**: Never leave temporary scratch files, broken exports, or duplicate unversioned copies scattered across the workspace root.',
    ]

    const officeLines: string[] = [
      `# Project Specification: ${displayName}`,
      '',
      '> Shared office & knowledge-work rules applicable to **all** team members. Edit freely to add domain conventions, formatting standards, or review requirements.',
      '',
      '## Overview',
      `- **Work Mode**: Office / Knowledge Work (办公模式)`,
      `- **Workspace Path**: \`${workspacePath}\``,
      `- **Collaboration Safety**: ${isGitRepo ? 'Git repository (isolated worktree branches per writable member)' : 'Shared folder with serialized write locking (concurrent reads allowed, writes serialized to prevent file conflicts)'}`,
      `- **Detected Document Types**: ${docTypes.length > 0 ? docTypes.join(', ') : 'General office deliverables (Markdown / Word / Excel / PPT / PDF)'}`,
      '',
      '## Directory Structure (Auto-Scanned)',
      '```text',
      ...treeLines,
      '```',
      '',
      '## Document & Deliverable Organization',
      ...officePlacementRules,
      '',
      '## Content Quality, Formatting & Verification Standards',
      '- **Data & Fact Consistency**: Cross-check all numbers, totals, row counts, priorities, and quotes against the original source documents; explicitly flag any conflicts or gaps instead of guessing.',
      '- **Preserve Existing Templates & Formulas**: When editing Excel workbooks, Word documents, or PPT decks, preserve existing formulas, styles, sheet structures, and layouts unless a structural change is explicitly requested.',
      '- **Structured Delivery & Traceability**: For every major deliverable update, attach a concise executive summary, key change log (e.g. row/section deltas), and source citations before handing off or requesting `@human` confirmation.',
      '- **Readable & Executive-Ready Writing**: Keep headings, tables, terminology, and formatting consistent across all sections and teammate contributions.',
      '',
      '## General Member Constraints & Confidentiality Redlines',
      '- **Language & Business Terminology**: Follow consistent language and official domain/product terminology across all deliverables.',
      '- **Confidentiality & Data Hygiene**: Never leak sensitive internal data, credentials, or personal information outside the workspace.',
      '- **Custom Project Rules**: Add any project-specific audience, tone, approval, or formatting constraints here — all team members will follow them.',
      '',
    ]

    return {
      content: officeLines.join('\n'),
      summary: {
        dirCount: budget.dirs,
        fileCount: budget.files,
        isGitRepo,
        detectedStack: docTypes,
        detectedCommands: [],
      },
    }
  }

  const { stack, commands } = await detectStackAndCommands(workspacePath)

  const codeDirs = ['packages', 'apps', 'src', 'app', 'frontend', 'backend', 'server', 'client']
    .map(k => topDirLower.get(k))
    .filter((v): v is string => v !== undefined)
  const docDir = ['docs', 'doc', 'documentation'].map(k => topDirLower.get(k)).find(Boolean)
  const testDir = ['tests', 'test', '__tests__', 'spec', 'e2e'].map(k => topDirLower.get(k)).find(Boolean)
  const scriptsDir = ['scripts', 'tools', 'bin'].map(k => topDirLower.get(k)).find(Boolean)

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
    '> Shared software engineering rules and conventions applicable to **all** team members. Edit freely to add any constraints your codebase requires.',
    '',
    '## Overview',
    `- **Work Mode**: Code / Software Development (代码模式)`,
    `- **Workspace Path**: \`${workspacePath}\``,
    `- **Workspace Type**: ${isGitRepo ? 'Git repository (isolated worktree branches per writable member)' : 'Non-Git directory (serialized write lock / concurrent reads)'}`,
    `- **Detected Stack**: ${stack.length > 0 ? stack.join(', ') : 'General / Language-agnostic (update as needed)'}`,
    '',
    '## Directory Structure (Auto-Scanned)',
    '```text',
    ...treeLines,
    '```',
    '',
    '## Directory & Document Placement (Code Mode)',
    ...placementRules,
    '',
    '## Code, Quality & Verification Standards',
    '- Keep changes minimal, cohesive, and consistent with existing codebase architecture and coding style.',
    '- Add or update automated unit/integration tests and pass build/typecheck before requesting review.',
    ...(commands.length > 0
      ? commands.map(c => `- Verification command: ${c}`)
      : ['- Verification commands: (none detected yet — add your build, lint, test, or typecheck commands here.)']),
    '',
    '## General Member Constraints & Project Redlines',
    '- **Language & Terminology**: Keep code identifiers, comments, docs, and API schemas consistent with project conventions.',
    '- **Dependencies & Compatibility**: Do not introduce new third-party dependencies or breaking schema/API changes without explicit approval.',
    '- **Security & Compliance**: Never hardcode credentials, tokens, or private user data; follow security and sandbox boundaries.',
    '- **Custom Project Rules**: Add any additional engineering rules here (branching, performance budgets, release checklists, etc.) — all members will follow them.',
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
