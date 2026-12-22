/**
 * Client-side preset previews for built-in Team Buddy workflow templates.
 * Kept self-contained in the client package so browser bundles never import Host/Shared runtime modules.
 */

import type {
  BuiltinWorkflowTemplateId,
  TeamSettings,
  WorkMode,
  WorkflowTemplateRecord,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export const WORK_MODE_BUILTIN_TEMPLATES: Readonly<Record<WorkMode, readonly Exclude<BuiltinWorkflowTemplateId, 'custom'>[]>> = {
  code: ['freeform', 'software-delivery', 'triad-contract'],
  office: ['freeform', 'parallel-research', 'triad-contract'],
}

export function resolveProjectWorkMode(settings?: Pick<TeamSettings, 'workMode' | 'workflowTemplate'>): WorkMode {
  if (settings?.workMode === 'office' || settings?.workMode === 'code') {
    return settings.workMode
  }
  return settings?.workflowTemplate === 'parallel-research' ? 'office' : 'code'
}

export function filterTemplatesForWorkMode(
  templates: readonly WorkflowTemplateRecord[],
  workMode: WorkMode,
): WorkflowTemplateRecord[] {
  const allowedBuiltins = new Set<string>(WORK_MODE_BUILTIN_TEMPLATES[workMode])
  return templates.filter(tpl => !tpl.builtin || allowedBuiltins.has(tpl.id))
}

export const CLIENT_WORKFLOW_PRESETS: Readonly<Record<Exclude<BuiltinWorkflowTemplateId, 'custom'>, string>> = {
  freeform: `# Team Collaboration Playbook (Freeform — Bounded Mesh)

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
`,
  'software-delivery': `# Software Delivery Collaboration Playbook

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
`,
  'parallel-research': `# Parallel Research & Synthesis Playbook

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
`,
  'triad-contract': `# Triad Contract Collaboration Playbook (Auditor / Builder / Validator)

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
`,
}

export const CLIENT_BUILTIN_WORKFLOW_RECORDS: readonly WorkflowTemplateRecord[] = [
  {
    id: 'freeform',
    name: 'Freeform Collaboration',
    description: 'Flexible peer-to-peer collaboration with Git commit handoff & review discipline.',
    builtin: true,
    content: CLIENT_WORKFLOW_PRESETS.freeform,
    defaultHumanGateMode: 'exceptions_only',
    defaultHumanGateDescription: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'software-delivery',
    name: 'Software Delivery (PRD → Arch → Dev → QA → Acceptance)',
    description: 'End-to-end 5-stage software engineering pipeline with dependencies and review_merge tasks.',
    builtin: true,
    content: CLIENT_WORKFLOW_PRESETS['software-delivery'],
    defaultHumanGateMode: 'milestones',
    defaultHumanGateDescription: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'parallel-research',
    name: 'Parallel Research & Synthesis',
    description: 'Coordinator splits independent research tracks across specialists and synthesizes verified reports.',
    builtin: true,
    content: CLIENT_WORKFLOW_PRESETS['parallel-research'],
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
    content: CLIENT_WORKFLOW_PRESETS['triad-contract'],
    defaultHumanGateMode: 'milestones',
    defaultHumanGateDescription:
      'Only require @human confirmation at two crisp gates: (1) upfront Contract sign-off (stage: contract) and (2) evidence-backed Final Audit acceptance (stage: final_audit).',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
]

