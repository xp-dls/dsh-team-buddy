---
name: safe-implementation
description: Disciplined worktree development and handoff procedure for Team Buddy implementers.
---

# Safe Worktree Implementation

1. Confirm your worktree path and branch via `tb_context`.
2. Inspect existing code and project conventions before editing.
3. Keep changes scoped to the task acceptance criteria.
4. Run `git status` to verify no temporary or managed runtime files are staged.
5. Commit your verified work on your worktree branch and call `tb_task_update` with status `review`, `branch`, and `commitSha`.
