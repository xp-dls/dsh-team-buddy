/**
 * Built-in & globally saved custom project collaboration workflow templates,
 * `.team-buddy/WORKFLOW.md` persistence, and bounded prompt summary formatting.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  assertInsideRoot,
  sanitizePathSegment,
  TeamBuddyError,
  type BuiltinWorkflowTemplateId,
  type HumanGateMode,
  type TeamSettings,
  type WorkflowTemplateId,
  type WorkflowTemplateRecord,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export const WORKFLOW_FILE_REL_PATH = '.team-buddy/WORKFLOW.md'

const RESERVED_TEMPLATE_IDS = new Set<string>(['freeform', 'software-delivery', 'parallel-research', 'triad-contract', 'custom'])
// Temporarily hidden from user-facing selectors while remaining resolvable for legacy projects.
const HIDDEN_BUILTIN_TEMPLATE_IDS = new Set<string>(['parallel-research', 'software-delivery'])

const FREEFORM_TEMPLATE = `# Team Collaboration Playbook (Freeform — Bounded Mesh)

## Collaboration Topology (Lead Convergence + Direct Peer Collaboration)
- **Direct Peer-to-Peer Collaboration (No Relay Through the Lead)**: Whenever your work depends on a technical fact, domain boundary, terminology alignment, or quick cross-check from another specialist in the \`Teammates\` roster, contact that specialist directly in Project Main Chat via \`@handle\` (or create a focused sub-task via \`tb_task_create\` / \`tb_handoff\` directly to them). Do NOT ask the task initiator/lead to relay questions you can resolve directly with the right peer.
- **Lead Ownership & Convergence**: The member who initiated the overarching goal (or was first addressed by the user) acts as the **Lead** responsible for overall scope decomposition, resolving cross-role tradeoffs, and assembling the final delivery.
- **Fast Disagreement Escalation (1–2 Rounds Max)**: Peer-to-peer debates over scope, priority, or conflicting requirements must converge within 1–2 exchanges. If still unresolved, summarize both positions concisely and escalate to the Lead for a binding decision instead of looping.
- **Single-Writer Discipline on Shared Master Deliverables**: Shared master artifacts (e.g., master spreadsheets, primary PRDs, final slide decks) should be written by their designated owner (using \`tb_file_lock\` in shared directories). Other specialists contribute via separate review/notes files or Main Chat conclusions unless ownership is explicitly handed off.
- **Single Final Closeout to User**: Only the Lead aggregates all verified outputs and initiates the final acceptance handoff (\`tb_handoff(toHandle: "human", ...)\`) once the whole goal is complete — individual specialists close their own sub-tasks back to the assigner instead of submitting separate partial deliverables to the user.

## Task & Git Hygiene
- Check the \`Teammates\` roster in each prompt before delegating or asking for help.
- Break multi-step work into tracked tasks via \`tb_task_create\` when multiple members are involved; avoid creating duplicate tasks for work already tracked on \`tb_task_list\`.
- In Git worktree projects, always \`git commit\` completed deliverables on your branch before calling \`tb_handoff\` or \`tb_task_update(action: "submit")\`.
- Artifact commits and merges require a dedicated review & merge task (\`tb_handoff(createReviewTask: true)\` or \`tb_task_create(kind: "review_merge")\`) assigned to another teammate or \`@human\`. Authors may never self-review.
`

const SOFTWARE_DELIVERY_TEMPLATE = `# Software Delivery Collaboration Playbook

## Stages & Handoff Order
1. **Requirements & Product Design (\`prd\`)** — Product Manager
   - Produce \`docs/prd.md\` with user stories, scope, edge cases, and acceptance criteria.
   - Commit deliverables on your worktree branch and create a review/handoff to \`@human\` (if milestone gate applies) or Architect.
2. **Architecture & Task Decomposition (\`architecture\`)** — Architect
   - Read upstream PRD from the handed-off commit (\`git show <commitSha>:docs/prd.md\` or merge the approved commit).
   - Produce \`docs/system_design.md\` and decompose implementation into ordered tasks via \`tb_task_create\` with \`dependsOn\`, \`stage: "dev"\`, and clear \`acceptance\`.
   - Commit design artifacts and request review/handoff to \`@human\` (if milestone gate applies) or Engineers.
3. **Implementation (\`dev\`)** — Software Engineer(s)
   - Claim unblocked tasks via \`tb_task_claim\`, implement code + unit tests in your own worktree branch, and \`git commit\` all changes.
   - Hand off to QA / Reviewer with \`tb_handoff(createReviewTask: true, artifacts: [...])\` so commit review & merge is tracked.
4. **Verification & QA (\`qa\`)** — QA / Reviewer
   - Inspect the handed-off commit (\`git diff\` / test execution in your worktree).
   - If defects exist: call \`tb_task_update(action: "request_changes")\` and hand back to the Engineer with reproducible findings.
   - If verification passes: approve the review task and hand off to Product Manager for functional acceptance (\`stage: "acceptance"\`).
5. **Functional Acceptance & Release (\`acceptance\`)** — Product Manager
   - Verify delivered behavior against \`docs/prd.md\` acceptance criteria.
   - If gaps exist: reject back to Engineer/Architect with concrete gaps.
   - If accepted: submit final delivery and merge review to \`@human\` via \`tb_handoff(toHandle: "human", createReviewTask: true)\`.

## Git Sync & Review Rules
- Every stage deliverable MUST be saved via \`git commit\` before handoff (no uncommitted files left behind).
- Commits and merges MUST go through a dedicated \`review_merge\` task reviewed by \`@human\` or another non-author member.
- Downstream teammates read/sync upstream commits locally using the \`sourceBranch\` / \`sourceCommitSha\` recorded in the handoff/task.
`

const PARALLEL_RESEARCH_TEMPLATE = `# Parallel Research & Synthesis Playbook

## Stages & Handoff Order
1. **Scoping & Decomposition (\`scoping\`)** — Lead Coordinator
   - Split the topic into independent research tracks using \`tb_task_create\` (one task per specialist).
   - Mention each specialist via \`tb_handoff\` or \`tb_post\` with clear output paths (e.g., \`reports/<topic>.md\`).
2. **Parallel Specialist Analysis (\`research\`)** — Domain Specialists
   - Work in parallel on assigned tracks; write concise evidence-backed findings to your assigned artifact path and \`git commit\` (when in a Git worktree).
   - Hand off committed artifacts back to the Lead Coordinator with \`tb_handoff(createReviewTask: true, artifacts: [...])\`.
3. **Synthesis & Quality Review (\`synthesis\`)** — Lead Coordinator / Reviewer
   - Cross-check specialist commits, resolve contradictions, synthesize the unified final report, and commit it.
   - Submit the final deliverable for \`@human\` confirmation via \`tb_handoff(toHandle: "human", createReviewTask: true)\`.
`

const TRIAD_CONTRACT_TEMPLATE = `# Triad Contract Collaboration Playbook (Auditor / Builder / Validator)

## Core Principle
Shield \`@human\` from noisy intermediate chatter. Human review occurs ONLY at two crisp gates:
1. **Upfront Contract Sign-Off (\`contract\`)** — Auditor defines scope, non-goals, and objectively testable acceptance criteria and gets \`@human\` approval.
2. **Evidence-Backed Final Acceptance (\`final_audit\`)** — Auditor submits Host-verified command results, real \`git diff --stat\`, structured acceptance checklist, concise \`auditSummary\`, and explicit \`risks\` to \`@human\`.

## Stages & Handoff Order
1. **Contract Definition (\`contract\`)** — Auditor (\`triad-auditor\`)
   - Intake \`@human\` requirements, clarify ambiguities, write a concrete contract & acceptance checklist (e.g. \`docs/contract.md\`), \`git commit\`, and hand off to \`@human\` (\`tb_handoff(toHandle: "human", nextStage: "contract", createReviewTask: true)\`).
   - After \`@human\` approves the contract, create \`build\` task(s) via \`tb_task_create(stage: "build")\` and assign to Builder(s).
2. **Implementation (\`build\`)** — Builder (\`triad-builder\`)
   - Implement strictly against the approved contract in your own worktree branch, run local self-checks, \`git commit\`, and hand off to Validator (\`tb_handoff(toHandle: "<validator>", nextStage: "validate", createReviewTask: true, artifacts: [...])\`).
   - **No Builder-to-Builder Debate**: Builders never engage in intra-role adversarial debate; each Builder owns distinct subtasks and escalates design questions via an Auditor review task.
3. **Adversarial Validation (\`validate\`)** — Validator (\`triad-validator\`)
   - Independently inspect the Builder's commit against every acceptance criterion, probing edge cases and regressions.
   - When \`requireValidatorTests\` is enabled (or appropriate), author independent test file(s) and commit them.
   - Run mandatory Host objective verification via \`tb_verify_run(requestId, taskId, validatorTestFiles: [...])\`.
   - If any command fails or any checklist item is \`fail\`: reject (\`tb_task_update(action: "request_changes", checklist: [...])\`) back to Builder.
   - Only when all configured verification commands pass and zero checklist items fail: approve and hand off to Auditor (\`nextStage: "final_audit"\`, with \`checklist\` and \`validatorTestFiles\`).
4. **Final Audit & Human Acceptance (\`final_audit\`)** — Auditor (\`triad-auditor\`)
   - Verify Host-recorded \`verificationEvidence\` (\`allPassed: true\`, \`diffStat\`, \`checklist\`, \`validatorTestFiles\`) and contract alignment.
   - Submit to \`@human\` via \`tb_handoff(toHandle: "human", nextStage: "final_audit", createReviewTask: true, checklist: [...], auditSummary: "...", risks: [...])\`.

## Elastic Intra-Role Adversarial Debate (Auditor & Validator Tracks Only)
- If a track has **1 active member**, execute directly with zero debate overhead.
- If **Auditor** or **Validator** has **2+ active members**, use Lead + Challenger review (\`debateRound: 1..maxDebateRounds\`) to challenge blind spots and converge into ONE unified deliverable.
- **Builder track**: Intra-role debate is strictly forbidden.

## Shared Blackboard Discipline
- Broadcast interface/schema changes or critical pitfalls via \`tb_blackboard_post(topic, summary, breaking: true)\` so teammates receive active alerts.
`

export const BUILTIN_WORKFLOW_TEMPLATES: Readonly<Record<Exclude<BuiltinWorkflowTemplateId, 'custom'>, string>> =
  Object.freeze({
    freeform: FREEFORM_TEMPLATE,
    'software-delivery': SOFTWARE_DELIVERY_TEMPLATE,
    'parallel-research': PARALLEL_RESEARCH_TEMPLATE,
    'triad-contract': TRIAD_CONTRACT_TEMPLATE,
  })

export const BUILTIN_WORKFLOW_TEMPLATE_RECORDS: readonly WorkflowTemplateRecord[] = Object.freeze([
  {
    id: 'freeform',
    name: 'Freeform Collaboration',
    description:
      'Bounded-mesh peer-to-peer collaboration: specialists collaborate directly across roles while the lead converges tradeoffs and final delivery.',
    builtin: true,
    content: FREEFORM_TEMPLATE,
    defaultHumanGateMode: 'exceptions_only',
    defaultHumanGateDescription: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'software-delivery',
    name: 'Software Delivery (PRD → Arch → Dev → QA → Acceptance)',
    description: 'End-to-end 5-stage software engineering pipeline with dependencies and review_merge tasks.',
    builtin: true,
    content: SOFTWARE_DELIVERY_TEMPLATE,
    defaultHumanGateMode: 'milestones',
    defaultHumanGateDescription: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'parallel-research',
    name: 'Parallel Research & Synthesis',
    description: 'Coordinator splits independent research tracks across specialists and synthesizes verified reports.',
    builtin: true,
    content: PARALLEL_RESEARCH_TEMPLATE,
    defaultHumanGateMode: 'exceptions_only',
    defaultHumanGateDescription: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'triad-contract',
    name: 'Triad Contract (Auditor → Builder → Validator → Final Audit)',
    description:
      'High-trust 3-role workflow with upfront contract sign-off, Host objective verification (tb_verify_run), independent validator tests, elastic Auditor/Validator debate, and evidence-backed human acceptance.',
    builtin: true,
    content: TRIAD_CONTRACT_TEMPLATE,
    defaultHumanGateMode: 'milestones',
    defaultHumanGateDescription:
      'Only require @human confirmation at two crisp gates: (1) upfront Contract sign-off (stage: contract) and (2) evidence-backed Final Audit acceptance (stage: final_audit).',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
])

export function getBuiltinWorkflowTemplate(template: WorkflowTemplateId): string {
  if (
    template === 'freeform' ||
    template === 'software-delivery' ||
    template === 'parallel-research' ||
    template === 'triad-contract'
  ) {
    return BUILTIN_WORKFLOW_TEMPLATES[template]
  }
  return FREEFORM_TEMPLATE
}

function slugifyTemplateId(rawId: string | undefined, name: string): string {
  const candidate = (rawId ?? '').trim()
  if (candidate) {
    const normalized = candidate.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
    if (!normalized) {
      throw new TeamBuddyError(
        'workflow/invalid-template-id',
        'Template ID must contain lowercase letters, digits, "-" or "_".',
      )
    }
    return sanitizePathSegment(normalized)
  }
  const fromName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return sanitizePathSegment(fromName ? `tpl-${fromName}` : `tpl-${randomUUID().slice(0, 8)}`)
}

export async function listWorkflowTemplates(templatesDir: string): Promise<WorkflowTemplateRecord[]> {
  const custom: WorkflowTemplateRecord[] = []
  try {
    const entries = await readdir(templatesDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const raw = await readFile(join(templatesDir, entry.name), 'utf8')
        const parsed = JSON.parse(raw) as Partial<WorkflowTemplateRecord>
        if (!parsed.id || !parsed.name || typeof parsed.content !== 'string') continue
        if (RESERVED_TEMPLATE_IDS.has(parsed.id)) continue
        custom.push({
          id: String(parsed.id),
          name: String(parsed.name),
          description: String(parsed.description ?? ''),
          builtin: false,
          content: parsed.content,
          ...(parsed.defaultHumanGateMode ? { defaultHumanGateMode: parsed.defaultHumanGateMode } : {}),
          ...(parsed.defaultHumanGateDescription !== undefined
            ? { defaultHumanGateDescription: String(parsed.defaultHumanGateDescription) }
            : {}),
          updatedAt: String(parsed.updatedAt ?? new Date().toISOString()),
        })
      } catch {
        // Ignore malformed custom template file
      }
    }
  } catch {
    // Directory does not exist yet -> built-ins only
  }
  custom.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const visibleBuiltins = BUILTIN_WORKFLOW_TEMPLATE_RECORDS.filter(t => !HIDDEN_BUILTIN_TEMPLATE_IDS.has(t.id))
  return [...visibleBuiltins, ...custom]
}

export async function getWorkflowTemplate(
  templatesDir: string,
  templateId: string,
): Promise<WorkflowTemplateRecord | undefined> {
  const builtin = BUILTIN_WORKFLOW_TEMPLATE_RECORDS.find(t => t.id === templateId)
  if (builtin) return builtin
  const all = await listWorkflowTemplates(templatesDir)
  return all.find(t => t.id === templateId)
}

export interface SaveWorkflowTemplateInput {
  readonly id?: string
  readonly name: string
  readonly description?: string
  readonly content: string
  readonly defaultHumanGateMode?: HumanGateMode
  readonly defaultHumanGateDescription?: string
}

export async function saveCustomWorkflowTemplate(
  templatesDir: string,
  input: SaveWorkflowTemplateInput,
): Promise<WorkflowTemplateRecord> {
  const name = input.name.trim()
  const content = input.content.trim()
  if (!name) {
    throw new TeamBuddyError('workflow/invalid-template', 'Workflow template name must not be empty.')
  }
  if (!content) {
    throw new TeamBuddyError('workflow/invalid-template', 'Workflow template content must not be empty.')
  }
  const id = slugifyTemplateId(input.id, name)
  if (RESERVED_TEMPLATE_IDS.has(id)) {
    throw new TeamBuddyError(
      'workflow/reserved-template-id',
      `Template ID "${id}" is reserved for a built-in template; choose another ID.`,
    )
  }

  await mkdir(templatesDir, { recursive: true })
  const record: WorkflowTemplateRecord = {
    id,
    name,
    description: (input.description ?? '').trim(),
    builtin: false,
    content: input.content,
    ...(input.defaultHumanGateMode ? { defaultHumanGateMode: input.defaultHumanGateMode } : {}),
    ...(input.defaultHumanGateDescription !== undefined
      ? { defaultHumanGateDescription: input.defaultHumanGateDescription.trim() }
      : {}),
    updatedAt: new Date().toISOString(),
  }
  const targetFile = assertInsideRoot(templatesDir, join(templatesDir, `${id}.json`))
  await writeFile(targetFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return record
}

export async function deleteCustomWorkflowTemplate(templatesDir: string, id: string): Promise<void> {
  const cleaned = id.trim()
  if (!cleaned || RESERVED_TEMPLATE_IDS.has(cleaned)) {
    throw new TeamBuddyError('workflow/cannot-delete-builtin', `Built-in template "${cleaned}" cannot be deleted.`)
  }
  const safeId = sanitizePathSegment(cleaned)
  const targetFile = assertInsideRoot(templatesDir, join(templatesDir, `${safeId}.json`))
  await rm(targetFile, { force: true })
}

export function describeHumanGatePolicy(mode: HumanGateMode, customDescription?: string): string {
  const note = (customDescription ?? '').trim()
  if (mode === 'custom' && !note) {
    return 'Exceptions-Only Gate (auto-fallback because custom criteria are empty): Advance automatically across stages end-to-end; do NOT mention `@human` or request human confirmation for routine intermediate work. Request `@human` confirmation (`tb_handoff` to `human`) ONLY when blocked, facing unresolvable ambiguity, performing high-risk destructive actions, or hitting guardrail limits.'
  }
  const base =
    mode === 'milestones'
      ? 'Milestones Gate: Pause and request `@human` confirmation (`tb_handoff` to `human`) ONLY at major milestones (e.g. PRD approval, architecture sign-off, final delivery/merge acceptance) before advancing; do NOT mention `@human` for routine peer-to-peer handoffs.'
      : mode === 'exceptions_only'
        ? 'Exceptions-Only Gate: Advance automatically across stages end-to-end; do NOT mention `@human` for routine peer-to-peer work. Request `@human` confirmation (`tb_handoff` to `human`) ONLY when blocked, ambiguous, high-risk, or exceeding rejection/hop limits.'
        : 'Custom Natural-Language Gate: Evaluate the user-defined criteria below strictly and initiate a `@human` confirmation task (`tb_handoff` to `human`) ONLY when those criteria are met; do NOT mention `@human` casually outside those criteria.'

  return note ? `${base}\nUser Human-Gate Criteria: ${note}` : base
}

export async function readTeamWorkflowContent(
  workspacePath: string,
  settings: TeamSettings,
  templatesDir?: string,
): Promise<string> {
  const filePath = join(workspacePath, '.team-buddy', 'WORKFLOW.md')
  try {
    const raw = await readFile(filePath, 'utf8')
    if (raw.trim().length > 0) return raw
  } catch {
    // Fall back to settings or template
  }
  if (settings.workflowContent && settings.workflowContent.trim().length > 0) {
    return settings.workflowContent
  }
  if (templatesDir && settings.workflowTemplate && settings.workflowTemplate !== 'custom') {
    const tpl = await getWorkflowTemplate(templatesDir, settings.workflowTemplate)
    if (tpl) return tpl.content
  }
  return getBuiltinWorkflowTemplate(settings.workflowTemplate)
}

export async function writeTeamWorkflowContent(workspacePath: string, content: string): Promise<string> {
  const dir = join(workspacePath, '.team-buddy')
  await mkdir(dir, { recursive: true })
  const filePath = join(dir, 'WORKFLOW.md')
  await writeFile(filePath, content, 'utf8')
  return filePath
}

const MAX_WORKFLOW_PROMPT_CHARS = 1400

export function formatWorkflowPromptSection(settings: TeamSettings, workflowContent: string): string {
  const trimmed = workflowContent.trim()
  const bounded =
    trimmed.length <= MAX_WORKFLOW_PROMPT_CHARS
      ? trimmed
      : `${trimmed.slice(0, MAX_WORKFLOW_PROMPT_CHARS - 60).trimEnd()}\n...(truncated; call tb_context for full WORKFLOW.md)`

  const lines = [
    `Template: ${settings.workflowTemplate}`,
    `HumanGate: ${describeHumanGatePolicy(settings.humanGateMode, settings.humanGateDescription)}`,
    `Guardrails: maxAutoHandoffHops=${settings.maxAutoHandoffHops}, maxTaskRejections=${settings.maxTaskRejections}`,
  ]
  if (settings.workflowTemplate === 'triad-contract') {
    const cmdText =
      settings.verificationCommands && settings.verificationCommands.length > 0
        ? settings.verificationCommands.join(' ; ')
        : '(none — non-code/custom verification mode)'
    lines.push(
      `TriadGates: verificationCommands=[${cmdText}], requireValidatorTests=${Boolean(settings.requireValidatorTests)}, maxDebateRounds=${settings.maxDebateRounds ?? 2}`,
    )
  }
  lines.push(bounded)
  return lines.join('\n')
}
