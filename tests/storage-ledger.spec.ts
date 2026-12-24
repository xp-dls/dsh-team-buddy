import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { memberDirName, teamDirName } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { TeamBuddyEngine, TeamBuddyStore } from '@dsh-team-buddy/dsh-team-buddy/host'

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

describe('Project-Autonomous Storage (Sinking, Global Uniqueness Re-key, Role Hydration, Legacy Migration)', () => {
  const temps: string[] = []
  const makeTemp = async (prefix: string) => {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    temps.push(dir)
    return dir
  }

  afterEach(async () => {
    while (temps.length > 0) {
      const dir = temps.pop()!
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  const makeCustomRoleYaml = (id: string, name: string) => `apiVersion: team-buddy/v1
kind: Role
id: ${id}
name: ${name}
description: Custom migrated specialist
charter: ./AGENTS.md
runtime:
  default: dsh
  allowed: [dsh, codex, antigravity, claude, qoder]
capabilities:
  fs: write
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./skills]
  inheritWorkspaceSkills: true
workspace:
  mode: shared
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 12
  maxTokensPerDay: 10000000
`

  it('sinks DB, memory, and role snapshots into .team-buddy/, restores across machines with global role hydration & conflict-safe project overrides, and atomically re-keys cloned folders', async () => {
    const dataDirA = await makeTemp('tb-sink-data-a-')
    const dataDirB = await makeTemp('tb-sink-data-b-')
    const dataDirC = await makeTemp('tb-sink-data-c-')
    const wsA = await makeTemp('tb-sink-ws-a-')
    const wsMigratedB = await makeTemp('tb-sink-ws-b-')
    const wsMigratedC = await makeTemp('tb-sink-ws-c-')
    const wsCloneA = await makeTemp('tb-sink-ws-clone-a-')

    const bundledRolesDir = resolve(import.meta.dirname, '..', 'roles')
    const bridgeScriptPath = resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts')

    // ---- 1. Machine A: create project, custom global role + skill, member, memory, task, run, run_event, approval ----
    const engineA = new TeamBuddyEngine({ dataDir: dataDirA, bundledRolesDir, bridgeScriptPath, adapters: {} })
    await engineA.start()
    let originalTeamId = ''
    let originalMemberId = ''
    let originalTaskId = ''
    let originalRunId = ''
    try {
      const teamA = await engineA.initTeam({
        workspaceId: 'ws-a',
        name: '自由协作自治项目',
        workspacePath: wsA,
        workMode: 'office',
      })
      originalTeamId = teamA.id
      expect(existsSync(join(wsA, '.team-buddy', 'team-buddy.sqlite'))).toBe(true)

      await engineA.saveRolePack(teamA.id, {
        roleId: 'custom-finance-global',
        scope: 'global',
        mode: 'create',
        replaceSkills: true,
        roleYamlText: makeCustomRoleYaml('custom-finance-global', '金融风控专家'),
        charterText: '# 金融风控专家\n\n来自机器 A 的定制全局角色规范。',
        mcpJsonText: '{"mcpServers":{}}',
        skills: [{ name: 'risk-check', content: '---\nname: risk-check\ndescription: Risk checklist\n---\nCheck VaR.' }],
      })

      const memA = await engineA.addMember({
        teamId: teamA.id,
        roleId: 'custom-finance-global',
        roleScope: 'global',
        runtime: 'qoder',
        handle: 'fin',
        displayName: '风控官',
        avatar: 'alpaca',
        modelOverride: 'Qwen4-Max',
        reasoningEffort: 'xhigh',
      })
      originalMemberId = memA.id

      // Global role snapshot & member private memory must be sunk into `<wsA>/.team-buddy/`
      expect(existsSync(join(wsA, '.team-buddy', 'role-snapshots', 'custom-finance-global', 'role.yaml'))).toBe(true)
      expect(existsSync(join(wsA, '.team-buddy', 'role-snapshots', 'custom-finance-global', 'skills', 'risk-check', 'SKILL.md'))).toBe(true)
      const memFileA = join(wsA, '.team-buddy', 'members', memberDirName(memA.id), 'memory.md')
      expect(existsSync(memFileA)).toBe(true)
      await writeFile(memFileA, '# Member Memory\n\n- Key finding from Machine A\n', 'utf8')

      // Add a machine-specific binding, a task, a completed run + run_event, and a pending approval
      engineA.store.commitOp({
        teamId: teamA.id,
        actor: 'system',
        idempotencyKey: 'bind-a',
        opType: 'member/bound',
        payload: { memberId: memA.id, binding: { runtime: 'qoder', sessionId: 'machine-a-sess-1' } },
      })
      const taskA = await engineA.createTask({
        teamId: teamA.id,
        title: '完成季度风控报告',
        description: '输出风险评估矩阵',
        acceptance: '覆盖所有核心指标',
        ownerMemberId: memA.id,
      })
      originalTaskId = taskA.id
      originalRunId = 'run-a-001'
      engineA.store.commitOp({
        teamId: teamA.id,
        actor: 'system',
        idempotencyKey: 'run-a-start',
        opType: 'run/started',
        payload: { runId: originalRunId, memberId: memA.id, trigger: 'human' },
      })
      engineA.store.appendRunEvent({
        runId: originalRunId,
        teamId: teamA.id,
        memberId: memA.id,
        kind: 'tool.call',
        payload: { name: 'read_file' },
      })
      engineA.store.commitOp({
        teamId: teamA.id,
        actor: 'system',
        idempotencyKey: 'run-a-end',
        opType: 'run/ended',
        payload: { runId: originalRunId, memberId: memA.id, status: 'completed', finalOutput: 'Done on A' },
      })
      engineA.store.commitOp({
        teamId: teamA.id,
        actor: 'system',
        idempotencyKey: 'apr-a-pending',
        opType: 'approval/requested',
        payload: {
          approvalId: 'apr-a-1',
          runId: originalRunId,
          memberId: memA.id,
          kind: 'shell_exec',
          action: 'echo hi',
          summary: 'Run echo',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      })

      // Flush WAL to single file before cloning
      engineA.store.checkpointAll()

      // ---- 2. Same-machine Clone Collision: duplicate active wsA -> wsCloneA while wsA is still mounted! ----
      await cp(wsA, wsCloneA, { recursive: true, force: true })
      const clonedTeam = await engineA.initTeam({
        workspaceId: 'ws-clone-a',
        name: '自由协作副本',
        workspacePath: wsCloneA,
      })
      // Must be re-keyed with brand-new globally unique IDs!
      expect(clonedTeam.id).not.toBe(originalTeamId)
      const clonedMembers = engineA.store.listMembers(clonedTeam.id)
      expect(clonedMembers).toHaveLength(1)
      expect(clonedMembers[0]!.id).not.toBe(originalMemberId)
      expect(clonedMembers[0]!.handle).toBe('fin')
      expect(clonedMembers[0]!.avatar).toBe('alpaca')
      expect(clonedMembers[0]!.binding).toBeUndefined()
      // Cloned member memory directory was renamed to follow the new memberId
      const clonedMemFile = join(wsCloneA, '.team-buddy', 'members', memberDirName(clonedMembers[0]!.id), 'memory.md')
      expect(await readFile(clonedMemFile, 'utf8')).toContain('Key finding from Machine A')
      // Cloned tasks/runs are preserved under brand-new unique IDs and do not collide with wsA
      const clonedTasks = engineA.store.listTasks(clonedTeam.id)
      expect(clonedTasks).toHaveLength(1)
      expect(clonedTasks[0]!.id).not.toBe(originalTaskId)
      expect(clonedTasks[0]!.title).toBe('完成季度风控报告')
      expect(clonedTasks[0]!.ownerMemberId).toBe(clonedMembers[0]!.id)
      // Original wsA remains completely intact
      expect(engineA.store.listTeams()).toHaveLength(2)
      expect(engineA.store.getMember(originalMemberId)?.teamId).toBe(originalTeamId)

      // ---- 3. Remove wsA cleanly (expires pending approvals, checkpoints WAL, closes DB handle) ----
      await engineA.removeTeam({ teamId: originalTeamId })
      expect(engineA.store.listTeams().map(t => t.id)).toEqual([clonedTeam.id])

      // Copy removed wsA folder to simulate cross-machine migration to Machine B and Machine C
      await cp(wsA, wsMigratedB, { recursive: true, force: true })
      await cp(wsA, wsMigratedC, { recursive: true, force: true })
    } finally {
      await engineA.stop()
    }

    // ---- 4. Machine B (does NOT have `custom-finance-global`): auto-hydrates global role + restores everything ----
    const engineB = new TeamBuddyEngine({ dataDir: dataDirB, bundledRolesDir, bridgeScriptPath, adapters: {} })
    await engineB.start()
    try {
      expect(existsSync(join(dataDirB, 'roles', 'custom-finance-global', 'role.yaml'))).toBe(false)

      const restoredB = await engineB.initTeam({
        workspaceId: 'ws-b-new',
        name: 'Ignored Default Folder Name',
        workspacePath: wsMigratedB,
      })
      // Preserves original teamId & original project name
      expect(restoredB.id).toBe(originalTeamId)
      expect(restoredB.name).toBe('自由协作自治项目')
      // Missing global role was automatically initialized into Machine B's global roles directory!
      expect(existsSync(join(dataDirB, 'roles', 'custom-finance-global', 'role.yaml'))).toBe(true)
      expect(existsSync(join(dataDirB, 'roles', 'custom-finance-global', 'skills', 'risk-check', 'SKILL.md'))).toBe(true)

      const snapB = await engineB.getSnapshot(restoredB.id)
      expect(snapB.settings.workMode).toBe('office')
      expect(snapB.members).toHaveLength(1)
      expect(snapB.members[0]!.roleScope).toBe('global')
      expect(snapB.members[0]!.runtime).toBe('qoder')
      expect(snapB.members[0]!.avatar).toBe('alpaca')
      expect(snapB.members[0]!.binding).toBeUndefined() // stale Machine A session binding cleared
      expect(snapB.tasks.map(t => t.title)).toEqual(['完成季度风控报告'])
      expect(snapB.runs).toHaveLength(1)
      expect(engineB.listRunEvents(originalRunId)).toHaveLength(1)
      // Pending approval from before removal was cleanly expired (no zombie approval)
      expect(snapB.approvals[0]?.state).toBe('timed_out')
    } finally {
      await engineB.stop()
    }

    // ---- 5. Machine C (ALREADY has `custom-finance-global` with DIFFERENT content): NEVER overwrites global -> project override! ----
    const engineC = new TeamBuddyEngine({ dataDir: dataDirC, bundledRolesDir, bridgeScriptPath, adapters: {} })
    await engineC.start()
    try {
      const preGlobalDir = join(dataDirC, 'roles', 'custom-finance-global')
      await mkdir(preGlobalDir, { recursive: true })
      await writeFile(join(preGlobalDir, 'role.yaml'), makeCustomRoleYaml('custom-finance-global', '机器C本地风控角色'), 'utf8')
      await writeFile(join(preGlobalDir, 'AGENTS.md'), '# Host C Original Global Role\n\nMUST NOT BE OVERWRITTEN.', 'utf8')
      await writeFile(join(preGlobalDir, 'mcp.json'), '{"mcpServers":{}}', 'utf8')

      const restoredC = await engineC.initTeam({
        workspaceId: 'ws-c-new',
        name: 'ws-c-new',
        workspacePath: wsMigratedC,
      })
      expect(restoredC.id).toBe(originalTeamId)

      // Machine C's global role MUST remain untouched!
      const globalCharterAfter = await readFile(join(preGlobalDir, 'AGENTS.md'), 'utf8')
      expect(globalCharterAfter).toContain('MUST NOT BE OVERWRITTEN')

      // Migrated snapshot MUST be materialized as a project-level override and member updated to roleScope='project'!
      const projOverrideCharter = await readFile(
        join(wsMigratedC, '.team-buddy', 'roles', 'custom-finance-global', 'AGENTS.md'),
        'utf8',
      )
      expect(projOverrideCharter).toContain('来自机器 A 的定制全局角色规范')
      const memC = engineC.store.getMember(originalMemberId)!
      expect(memC.roleScope).toBe('project')
    } finally {
      await engineC.stop()
    }
  })

  it('migrates legacy global team-buddy.sqlite into per-project .team-buddy/ stores losslessly and preserves .v1.bak backup', async () => {
    const dataDir = await makeTemp('tb-legacy-mig-data-')
    const wsDir = await makeTemp('tb-legacy-mig-ws-')
    const legacyDbPath = join(dataDir, 'team-buddy.sqlite')
    const bundledRolesDir = resolve(import.meta.dirname, '..', 'roles')
    const bridgeScriptPath = resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts')

    // 1. Create a legacy global database + legacy member memory directory
    const legacyStore = new TeamBuddyStore(legacyDbPath)
    const legacyTeamId = 'team-legacy-1'
    const legacyMemberId = 'member-legacy-1'
    try {
      legacyStore.commitOp({
        teamId: legacyTeamId,
        actor: 'human',
        idempotencyKey: 'leg-init',
        opType: 'team/initialized',
        payload: { workspaceId: 'ws-leg', name: '遗留旧项目', workspacePath: wsDir, mainThreadId: 'th-main-leg' },
      })
      legacyStore.commitOp({
        teamId: legacyTeamId,
        actor: 'human',
        idempotencyKey: 'leg-m1',
        opType: 'member/added',
        payload: {
          memberId: legacyMemberId,
          roleId: 'senior-developer',
          roleScope: 'global',
          runtime: 'dsh',
          handle: 'dev',
          displayName: '老开发',
          state: 'idle',
          configHash: 'h-leg',
        },
      })
      legacyStore.commitOp({
        teamId: legacyTeamId,
        actor: 'human',
        idempotencyKey: 'leg-t1',
        opType: 'task/created',
        payload: {
          taskId: 'task-leg-1',
          title: '老库迁移验证任务',
          description: '验证所有数据无损迁移',
          acceptance: '通过',
          ownerMemberId: legacyMemberId,
          workspaceMode: 'shared',
          threadId: 'th-main-leg',
        },
      })
      legacyStore.commitOp({
        teamId: legacyTeamId,
        actor: 'system',
        idempotencyKey: 'leg-r1',
        opType: 'run/started',
        payload: { runId: 'run-leg-1', memberId: legacyMemberId, trigger: 'human' },
      })
      legacyStore.appendRunEvent({
        runId: 'run-leg-1',
        teamId: legacyTeamId,
        memberId: legacyMemberId,
        kind: 'tool.call',
        payload: { name: 'grep' },
      })
      legacyStore.commitOp({
        teamId: legacyTeamId,
        actor: 'system',
        idempotencyKey: 'leg-r1-end',
        opType: 'run/ended',
        payload: { runId: 'run-leg-1', memberId: legacyMemberId, status: 'completed', finalOutput: 'Legacy ok' },
      })
    } finally {
      legacyStore.close()
    }

    const legacyMemDir = join(dataDir, 'teams', teamDirName(legacyTeamId), 'members', memberDirName(legacyMemberId))
    await mkdir(join(legacyMemDir, 'notes'), { recursive: true })
    await writeFile(join(legacyMemDir, 'memory.md'), '# Legacy Memory\n\n- Preserved across v1->v2 migration', 'utf8')

    // 2. Boot new TeamBuddyEngine -> auto-migrates to per-project `.team-buddy/team-buddy.sqlite`
    const engine = new TeamBuddyEngine({ dataDir, bundledRolesDir, bridgeScriptPath, adapters: {} })
    await engine.start()
    try {
      expect(existsSync(legacyDbPath)).toBe(false)
      expect(existsSync(`${legacyDbPath}.v1.bak`)).toBe(true)
      expect(existsSync(join(wsDir, '.team-buddy', 'team-buddy.sqlite'))).toBe(true)
      expect(existsSync(join(wsDir, '.team-buddy', 'role-snapshots', 'senior-developer', 'role.yaml'))).toBe(true)

      const migratedMemFile = join(wsDir, '.team-buddy', 'members', memberDirName(legacyMemberId), 'memory.md')
      expect(await readFile(migratedMemFile, 'utf8')).toContain('Preserved across v1->v2 migration')

      const snap = await engine.getSnapshot(legacyTeamId)
      expect(snap.team.name).toBe('遗留旧项目')
      expect(snap.members.map(m => m.handle)).toEqual(['dev'])
      expect(snap.tasks.map(t => t.title)).toEqual(['老库迁移验证任务'])
      expect(snap.runs.map(r => r.id)).toEqual(['run-leg-1'])
      expect(engine.listRunEvents('run-leg-1')).toHaveLength(1)
    } finally {
      await engine.stop()
    }
  })
})
