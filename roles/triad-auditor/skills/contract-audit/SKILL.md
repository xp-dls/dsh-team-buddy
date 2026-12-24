---
name: contract-audit
description: Write testable upfront contracts, run bounded Lead+Challenger auditor debate when 2+ auditors exist, and produce evidence-backed final audit packets for human acceptance.
---

# Contract & Final Audit Checklist

## Upfront Contract (`stage: "contract"`)
1. Restate the human goal in 2-3 sentences and list explicit **Non-Goals**.
2. Define concrete deliverable paths or public interface signatures.
3. Write 3-8 objectively verifiable acceptance items (avoid vague adjectives like "fast" or "clean"; specify observable behaviors, commands, or assertions).
4. Commit and submit to `@human` before kicking off Builders.

## Final Audit (`stage: "final_audit"`)
1. Confirm `verificationEvidence.allPassed === true` (whenever `verificationCommands` are configured) and commit SHA matches the reviewed deliverable.
2. Confirm every acceptance item in `checklist` has status `pass` (or justified `warn` with risk note) and zero `fail` items.
3. Inspect `diffStat` for unexpected file bloat or out-of-scope edits.
4. Provide a concise `auditSummary` (<= 5 bullet points: what changed, how it was verified, what remains risky) + explicit `risks` array when handing off to `@human`.
