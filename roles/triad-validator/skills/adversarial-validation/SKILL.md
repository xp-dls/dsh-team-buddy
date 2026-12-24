---
name: adversarial-validation
description: Perform independent adversarial verification, author independent validator test files, execute Host tc_verify_run, and produce structured acceptance checklists.
---

# Adversarial Validation Protocol

1. Compare the Builder's committed diff against EVERY item in the Auditor's contract and acceptance criteria.
2. Try to break the implementation: empty/null/extreme inputs, error paths, concurrency/ordering, permissions, and regressions.
3. Author independent test file(s) covering critical acceptance paths and edge cases (mandatory when `requireValidatorTests` is enabled).
4. Run `tc_verify_run(requestId, taskId, validatorTestFiles: [...])` so the Host binds real command results and `git diff --stat` to the task.
5. Submit a structured `checklist` (`pass` / `warn` / `fail` + concrete evidence) on every `approve`, `request_changes`, or `tc_handoff` call.
