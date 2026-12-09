---
name: code-review
description: Structured read-only code review checklist for verifying diffs, invariants, security boundaries, and tests before accepting a Team Buddy task.
---

# Code Review Procedure

1. Read task description and acceptance criteria using `tb_task_list` / `tb_context`.
2. Inspect the submitted branch diff and modified files.
3. Verify:
   - Correctness and edge cases
   - No unintended files (such as temporary `.agents/` artifacts or secrets) committed
   - Tests and typechecks cover the changes
4. Post a concise summary in the task thread via `tb_post`, then call `tb_task_update` with the review outcome (`done` or `in_progress` with required fixes).
