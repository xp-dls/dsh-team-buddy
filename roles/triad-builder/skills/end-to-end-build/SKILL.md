---
name: end-to-end-build
description: Execute contract-scoped implementation, self-verification, clean git commits, and breaking-change blackboard broadcasts.
---

# End-to-End Build Protocol

1. Verify prerequisites: inspect the approved contract, task acceptance criteria, and latest `SharedBlackboardUpdates`.
2. Keep edits minimal and scoped to the contract; do not modify unrelated files.
3. Run project build/test commands locally before committing.
4. Commit all work cleanly on your worktree branch and hand off to the Validator with exact `artifacts` paths.
5. If a public interface, schema, or build requirement changes, call `tc_blackboard_post(..., breaking: true)` immediately.
