import { describe, expect, it } from 'vitest'
import { TeamBuddyStore } from '@dsh-team-buddy/dsh-team-buddy/host'

describe('TeamBuddyStore (Single SQLite WAL ledger + projections)', () => {
  it('commits atomically, enforces idempotency, and rebuilds identical projections from ledger_ops', () => {
    const store = new TeamBuddyStore(':memory:')
    try {
      const r1 = store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'init-1',
        opType: 'team/initialized',
        payload: { workspaceId: 'ws-1', name: 'Alpha', workspacePath: 'F:\\repo', mainThreadId: 'thread-main' },
      })
      expect(r1.committed).toBe(true)

      // Idempotent replay does not duplicate
      const r2 = store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'init-1',
        opType: 'team/initialized',
        payload: { workspaceId: 'ws-1', name: 'Alpha', workspacePath: 'F:\\repo', mainThreadId: 'thread-main' },
      })
      expect(r2.committed).toBe(false)
      expect(r2.seq).toBe(r1.seq)

      // Conflicting opType on same idempotencyKey fails
      expect(() =>
        store.commitOp({
          teamId: 'team-1',
          actor: 'human',
          idempotencyKey: 'init-1',
          opType: 'settings/updated',
          payload: { settings: { maxConcurrentRuns: 2 } },
        }),
      ).toThrow(/idempotency-conflict|already used/)

      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'm-1',
        opType: 'member/added',
        payload: { memberId: 'member-1', roleId: 'implementer', roleScope: 'global', runtime: 'codex', handle: 'coder', state: 'idle', configHash: 'h1' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'm-2',
        opType: 'member/added',
        payload: { memberId: 'member-2', roleId: 'reviewer', roleScope: 'global', runtime: 'dsh', handle: 'rev', state: 'idle', configHash: 'h2' },
      })

      // Self-review invariant: owner === reviewer rejected
      expect(() =>
        store.commitOp({
          teamId: 'team-1',
          actor: 'human',
          idempotencyKey: 't-bad',
          opType: 'task/created',
          payload: { taskId: 'task-bad', threadId: 'th-bad', title: 'Bad', ownerMemberId: 'member-1', reviewerMemberId: 'member-1' },
        }),
      ).toThrow(/reviewer cannot be the same/)

      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 't-ok',
        opType: 'task/created',
        payload: { taskId: 'task-1', threadId: 'th-1', title: 'Ship feature', ownerMemberId: 'member-1', reviewerMemberId: 'member-2' },
      })

      // Owner cannot review own task
      expect(() =>
        store.commitOp({
          teamId: 'team-1',
          actor: 'member-1',
          idempotencyKey: 'rev-self',
          opType: 'task/reviewed',
          payload: { taskId: 'task-1', approved: true, reviewerMemberId: 'member-1' },
        }),
      ).toThrow(/cannot review or accept its own task/)

      // High-frequency run_events stay outside ledger_ops
      const beforeOps = store.listLedgerOps('team-1').length
      store.appendRunEvent({ runId: 'run-1', teamId: 'team-1', memberId: 'member-1', kind: 'tool.call', payload: { name: 'read' } })
      expect(store.listLedgerOps('team-1').length).toBe(beforeOps)
      expect(store.listRunEvents('run-1').length).toBe(1)

      // Rebuild projections deterministically
      const beforeMembers = store.listMembers('team-1')
      const beforeTasks = store.listTasks('team-1')
      const replayed = store.rebuildProjections()
      expect(replayed).toBe(beforeOps)
      expect(store.listMembers('team-1')).toEqual(beforeMembers)
      expect(store.listTasks('team-1')).toEqual(beforeTasks)
    } finally {
      store.close()
    }
  })

  it('recovers unfinished runs cleanly on restart and enforces single active run per member', () => {
    const store = new TeamBuddyStore(':memory:')
    try {
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'init',
        opType: 'team/initialized',
        payload: { workspaceId: 'ws-1', name: 'Beta', workspacePath: 'F:\\repo' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'm1',
        opType: 'member/added',
        payload: { memberId: 'member-1', roleId: 'implementer', roleScope: 'global', runtime: 'codex', handle: 'coder', state: 'idle', configHash: 'h1' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r1',
        opType: 'run/started',
        payload: { runId: 'run-1', memberId: 'member-1', trigger: 'delivery:d1' },
      })

      // Second concurrent run for same member is rejected
      expect(() =>
        store.commitOp({
          teamId: 'team-1',
          actor: 'system',
          idempotencyKey: 'r2',
          opType: 'run/started',
          payload: { runId: 'run-2', memberId: 'member-1', trigger: 'delivery:d2' },
        }),
      ).toThrow(/already has active run/)

      const recovered = store.recoverInterruptedRuns()
      expect(recovered).toBe(1)
      expect(store.getRun('run-1')?.status).toBe('failed')
      expect(store.getMember('member-1')?.state).toBe('idle')
      expect(store.getMember('member-1')?.activeRunId).toBeUndefined()
    } finally {
      store.close()
    }
  })

  it('tracks both todayTokens and cumulative totalTokens per member and per project across days', () => {
    const store = new TeamBuddyStore(':memory:')
    try {
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'init',
        opType: 'team/initialized',
        payload: { workspaceId: 'ws-1', name: 'Token Team', workspacePath: 'F:\\repo' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'm1',
        opType: 'member/added',
        payload: { memberId: 'member-1', roleId: 'implementer', roleScope: 'global', runtime: 'codex', handle: 'coder', state: 'idle', configHash: 'h1' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'm2',
        opType: 'member/added',
        payload: { memberId: 'member-2', roleId: 'reviewer', roleScope: 'global', runtime: 'dsh', handle: 'rev', state: 'idle', configHash: 'h2' },
      })

      // Historical run from an earlier day
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-old-start',
        opType: 'run/started',
        at: '2026-01-01T10:00:00.000Z',
        payload: { runId: 'run-old', memberId: 'member-1', trigger: 'delivery:d0' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-old-end',
        opType: 'run/ended',
        at: '2026-01-01T10:01:00.000Z',
        payload: { runId: 'run-old', memberId: 'member-1', status: 'completed', usage: { inputTokens: 600, outputTokens: 400 } },
      })

      // Today's run for member-1 and member-2
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-now1-start',
        opType: 'run/started',
        payload: { runId: 'run-now1', memberId: 'member-1', trigger: 'delivery:d1' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-now1-end',
        opType: 'run/ended',
        payload: { runId: 'run-now1', memberId: 'member-1', status: 'completed', usage: { inputTokens: 150, outputTokens: 50 } },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-now2-start',
        opType: 'run/started',
        payload: { runId: 'run-now2', memberId: 'member-2', trigger: 'delivery:d2' },
      })
      store.commitOp({
        teamId: 'team-1',
        actor: 'system',
        idempotencyKey: 'r-now2-end',
        opType: 'run/ended',
        payload: { runId: 'run-now2', memberId: 'member-2', status: 'completed', usage: { inputTokens: 200, outputTokens: 100 } },
      })

      const m1 = store.getMember('member-1')!
      expect(m1.todayTokens).toBe(200)
      expect(m1.totalTokens).toBe(1200)

      const m2 = store.getMember('member-2')!
      expect(m2.todayTokens).toBe(300)
      expect(m2.totalTokens).toBe(300)

      expect(store.getTeamTokenUsage('team-1')).toEqual({ todayTokens: 500, totalTokens: 1500 })

      // Project token totals remain preserved even if a member is later deleted
      store.commitOp({
        teamId: 'team-1',
        actor: 'human',
        idempotencyKey: 'del-m2',
        opType: 'member/deleted',
        payload: { memberId: 'member-2', handle: 'rev' },
      })
      expect(store.getTeamTokenUsage('team-1')).toEqual({ todayTokens: 500, totalTokens: 1500 })
    } finally {
      store.close()
    }
  })
})
