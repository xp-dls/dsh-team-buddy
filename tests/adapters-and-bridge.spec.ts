import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DSH_CONFLICTING_TEAM_TOOLS,
  TB_TOOL_NAMES,
  type LoadedRolePack,
  type MemberState,
  type RuntimeEvent,
  type RuntimeProbeResult,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import {
  AsyncEventQueue,
  type DeliveryBatch,
  type DeliveryReceipt,
  type MaterializedRuntime,
  type MaterializeRequest,
  type RuntimeAdapter,
  type RuntimeSession,
  type RuntimeSnapshot,
  type StartRequest,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'
import { buildDshMemberPreset, computeDshAllowedTools } from '@dsh-team-buddy/dsh-team-buddy/adapters/dsh'
import { buildCodexCliOverrides, buildCodexMcpServersMap } from '@dsh-team-buddy/dsh-team-buddy/adapters/codex'
import { AntigravityRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/antigravity'
import { TeamBridgeMcpServer } from '@dsh-team-buddy/dsh-team-buddy/bridge'
import { RolePackStore, TeamBridgeServer, TeamBuddyEngine, extractMentions } from '@dsh-team-buddy/dsh-team-buddy/host'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

class FakeRuntimeAdapter implements RuntimeAdapter {
  readonly kind: 'codex' | 'dsh' | 'antigravity'
  readonly deliveries: DeliveryBatch[] = []
  private readonly queues = new Map<string, AsyncEventQueue<RuntimeEvent>>()
  private readonly onDeliver: (session: RuntimeSession, batch: DeliveryBatch, queue: AsyncEventQueue<RuntimeEvent>) => Promise<void>

  constructor(
    kind: 'codex' | 'dsh' | 'antigravity',
    onDeliver: (session: RuntimeSession, batch: DeliveryBatch, queue: AsyncEventQueue<RuntimeEvent>) => Promise<void>,
  ) {
    this.kind = kind
    this.onDeliver = onDeliver
  }

  async probe(): Promise<RuntimeProbeResult> {
    return { runtime: this.kind, available: true, version: 'fake-1.0.0', authenticated: true, capabilities: ['fake'], checkedAt: new Date().toISOString() }
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    return {
      runtime: this.kind,
      packHash: req.role.packHash,
      runtimeDir: req.runtimeDir,
      configPreview: 'fake',
      managedWorktreePaths: [],
      metadata: {},
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const id = `fake-${this.kind}-${req.member.id}`
    const queue = new AsyncEventQueue<RuntimeEvent>()
    this.queues.set(id, queue)
    return { id, runtime: this.kind, memberId: req.member.id, binding: { runtime: this.kind, threadId: `th-${id}` } }
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    this.deliveries.push(batch)
    const queue = this.queues.get(session.id)!
    void this.onDeliver(session, batch, queue)
    return { deliveryId: batch.deliveryId, accepted: true, mode }
  }

  async cancel(): Promise<void> {}

  async dispose(session: RuntimeSession): Promise<void> {
    this.queues.get(session.id)?.close()
    this.queues.delete(session.id)
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.queues.get(session.id)!
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    return {
      runtime: this.kind,
      sessionId: session.id,
      state: 'idle' as MemberState,
      binding: session.binding,
      startedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
    }
  }
}

describe('Adapter invariants & MCP Bridge session-scoped token lifecycle', () => {
  it('DSH preset excludes team-bridge MCP and blocks DSH built-in conflicting team tools', async () => {
    const store = new RolePackStore(resolve(import.meta.dirname, '..', 'roles'))
    const reviewer = (await store.listEffectiveRoles()).find(r => r.id === 'reviewer') as LoadedRolePack

    const allowed = computeDshAllowedTools(reviewer)
    expect(allowed).toContain('tb_post')
    expect(allowed).toContain('read')
    expect(allowed).not.toContain('edit')
    expect(allowed).not.toContain('write')
    for (const conflict of DSH_CONFLICTING_TEAM_TOOLS) {
      expect(allowed).not.toContain(conflict)
    }

    const preset = buildDshMemberPreset({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: 'F:\\repo', createdAt: '' },
      member: {
        id: 'member:rev',
        teamId: 'team-1',
        roleId: 'reviewer',
        roleScope: 'global',
        runtime: 'dsh',
        handle: 'rev',
        displayName: 'Rev',
        state: 'idle',
        configHash: reviewer.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: reviewer,
      worktreePath: 'F:\\repo',
      memberRootDir: 'F:\\home\\members\\member-rev',
      runtimeDir: 'F:\\home\\members\\member-rev\\runtime',
      stableInstructions: reviewer.charterContent,
      resolveSecret: () => undefined,
    })

    const pluginNames = preset.plugins.map(p => p.name)
    expect(pluginNames).toContain('@dsh-team-buddy/dsh-team-buddy/tools')
    expect(JSON.stringify(preset.plugins)).not.toContain('team-bridge')
  })

  it('Codex config builder produces -c overrides without copying auth.json', () => {
    const servers = buildCodexMcpServersMap(
      { mcpServers: { github: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } } },
      {
        endpoint: 'http://127.0.0.1:44444',
        token: 'secret-session-token',
        memberId: 'member-1',
        bridgeScriptPath: '/bridge/cli.js',
        allowedTools: [...TB_TOOL_NAMES],
      },
    )
    const args = buildCodexCliOverrides(servers)
    expect(args.join(' ')).toContain('mcp_servers.team.command=')
    expect(args.join(' ')).toContain('mcp_servers.team.env.TB_BRIDGE_TOKEN="secret-session-token"')
    expect(args.join(' ')).toContain('mcp_servers.github.command="npx"')
  })

  it('Antigravity adapter materializes zero-pollution external runtime dir by default', async () => {
    const runtimeDir = await makeTempDir('tb-agy-rt-')
    const wsDir = await makeTempDir('tb-agy-ws-')
    const store = new RolePackStore(resolve(import.meta.dirname, '..', 'roles'))
    const researcher = (await store.listEffectiveRoles()).find(r => r.id === 'researcher') as LoadedRolePack

    const adapter = new AntigravityRuntimeAdapter({ writeIntoWorktree: false })
    const mat = await adapter.materialize({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member:res',
        teamId: 'team-1',
        roleId: 'researcher',
        roleScope: 'global',
        runtime: 'antigravity',
        handle: 'res',
        displayName: 'Res',
        state: 'idle',
        configHash: researcher.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: researcher,
      worktreePath: wsDir,
      memberRootDir: runtimeDir,
      runtimeDir,
      stableInstructions: researcher.charterContent,
      resolveSecret: () => undefined,
    })

    expect(mat.managedWorktreePaths).toEqual([])
    expect(mat.configPreview).toContain('name: tb-member-res')
  })

  it('Session-scoped Bridge token survives across multiple runs and fails immediately upon revocation', async () => {
    let activeRun = true
    const server = new TeamBridgeServer({
      dispatch: async ({ toolName, args }) => ({ ok: true, value: { echoed: toolName, args } }),
      canMemberExecute: (_memberId, toolName) =>
        toolName === 'tb_post' && !activeRun ? { allowed: false, reason: 'No active run' } : { allowed: true },
    })
    const endpoint = await server.start()
    try {
      const token = server.issueSessionToken({
        teamId: 'team-1',
        memberId: 'member-1',
        runtimeSessionId: 'rs-1',
        allowedTools: ['tb_context', 'tb_post'],
      })

      const mcp = new TeamBridgeMcpServer({
        endpoint,
        memberId: 'member-1',
        token,
        allowedTools: ['tb_context', 'tb_post'],
      })

      // Run #1 succeeds
      const run1 = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'tb_post', arguments: { requestId: 'req-1', body: 'Hello from run 1' } },
      })) as { result: { isError: boolean } }
      expect(run1.result.isError).toBe(false)

      // Between runs: write blocked, read still allowed, token NOT destroyed
      activeRun = false
      const between = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tb_post', arguments: { requestId: 'req-2', body: 'Should fail' } },
      })) as { result: { isError: boolean } }
      expect(between.result.isError).toBe(true)

      // Run #2 reuses same session token cleanly!
      activeRun = true
      const run2 = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'tb_post', arguments: { requestId: 'req-3', body: 'Hello from run 2' } },
      })) as { result: { isError: boolean } }
      expect(run2.result.isError).toBe(false)

      // After dispose/revocation, token immediately fails with 401
      server.revokeSessionToken(token)
      const afterRevoke = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'tb_context', arguments: {} },
      })) as { result: { isError: boolean } }
      expect(afterRevoke.result.isError).toBe(true)
    } finally {
      await server.stop()
    }
  })

  it('TeamBuddyEngine keeps plain finalOutput in private run logs without auto-broadcasting to Main stream', async () => {
    const dataDir = await makeTempDir('tb-engine-data-')
    const wsDir = await makeTempDir('tb-engine-ws-')
    let engine!: TeamBuddyEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, _batch, queue) => {
      // Agent explicitly posts one message via tb_post, then emits a separate plain finalOutput
      await engine.executeToolCall(session.memberId, 'tb_post', {
        requestId: 'agent-post-1',
        body: 'Implemented the fix cleanly.',
      })
      queue.push({ type: 'usage', inputTokens: 120, outputTokens: 80 })
      queue.push({ type: 'message.final', text: 'Internal summary: I already called tb_post.' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-e2e', name: 'Demo', workspacePath: wsDir })
      const coder = await engine.addMember({ teamId: team.id, roleId: 'implementer', runtime: 'codex', handle: 'coder' })

      await engine.postHumanMessage({ teamId: team.id, body: '@coder please implement X' })

      // Wait briefly for async delivery to complete
      for (let i = 0; i < 40; i++) {
        const runs = engine.store.listRuns(team.id, coder.id)
        if (runs[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      const snap = await engine.getSnapshot(team.id)
      // Exactly 2 messages: Human prompt + explicit tb_post (finalOutput is NOT auto-broadcast!)
      expect(snap.messages.length).toBe(2)
      expect(snap.messages[1]?.body).toBe('Implemented the fix cleanly.')
      expect(snap.runs[0]?.finalOutput).toBe('Internal summary: I already called tb_post.')
      expect(snap.runs[0]?.postedMessageIds.length).toBe(1)
      expect(snap.members[0]?.todayTokens).toBe(200)
    } finally {
      await engine.stop()
    }
  })

  it('rebuilds archived members back to idle, edits role metadata with locked id, and guards role archive/delete', async () => {
    const dataDir = await makeTempDir('tb-lifecycle-data-')
    const wsDir = await makeTempDir('tb-lifecycle-ws-')
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'ok' })
    })

    const engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-life', name: 'Lifecycle', workspacePath: wsDir })

      // 1. Create a project RolePack
      const baseYaml = (name: string) => `apiVersion: team-buddy/v1
kind: Role
id: qa-role
name: ${name}
description: QA specialist
charter: ./AGENTS.md
runtime:
  default: codex
  allowed: [dsh, codex, antigravity]
capabilities:
  fs: read
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./.agents/skills]
  inheritWorkspaceSkills: true
workspace:
  mode: worktree
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 12
  maxTokensPerDay: 200000
`
      const createdRole = await engine.saveRolePack(team.id, {
        roleId: 'qa-role',
        scope: 'project',
        mode: 'create',
        replaceSkills: true,
        roleYamlText: baseYaml('QA V1'),
        charterText: '# QA V1',
        mcpJsonText: '{"mcpServers":{}}',
        skills: [{ name: 'project-guide', content: '---\nname: project-guide\ndescription: v1\n---\nStep 1' }],
      })
      expect(createdRole.config.name).toBe('QA V1')
      expect(createdRole.skills.find(s => s.name === 'project-guide')?.content).toContain('Step 1')

      // 2. Edit metadata (role.yaml, AGENTS.md, mcp.json, project-guide) without changing id
      const updatedRole = await engine.saveRolePack(team.id, {
        roleId: 'qa-role',
        scope: 'project',
        mode: 'edit',
        replaceSkills: true,
        roleYamlText: baseYaml('QA V2'),
        charterText: '# QA V2 Updated',
        mcpJsonText: '{"mcpServers":{"extra":{"transport":"stdio","command":"node","args":["-v"]}}}',
        skills: [{ name: 'project-guide', content: '---\nname: project-guide\ndescription: v2\n---\nStep 2' }],
      })
      expect(updatedRole.config.name).toBe('QA V2')
      expect(updatedRole.charterContent).toBe('# QA V2 Updated')
      expect(updatedRole.skills.find(s => s.name === 'project-guide')?.content).toContain('Step 2')

      // Attempting to change id in edit mode fails
      await expect(
        engine.saveRolePack(team.id, {
          roleId: 'qa-role-renamed',
          scope: 'project',
          mode: 'edit',
          roleYamlText: baseYaml('QA V2').replace('id: qa-role', 'id: qa-role-renamed'),
          charterText: '# QA',
          mcpJsonText: '{"mcpServers":{}}',
        }),
      ).rejects.toThrow(/role id cannot be changed|does not exist/i)

      // 3. Add a member using qa-role -> archiving or deleting qa-role must be refused
      const qaMember = await engine.addMember({
        teamId: team.id,
        roleId: 'qa-role',
        roleScope: 'project',
        runtime: 'codex',
        handle: 'qa1',
      })
      await expect(engine.setRoleArchived(team.id, 'qa-role', 'project', true)).rejects.toThrow(/cannot be archived/i)
      await expect(engine.deleteRolePack(team.id, 'qa-role', 'project')).rejects.toThrow(/cannot be deleted/i)

      // 4. Archive member -> rebuildMemberSession must restore member to idle with cleared binding & ready worktree
      const archivedMember = await engine.setMemberState({ teamId: team.id, memberId: qaMember.id, state: 'archived' })
      expect(archivedMember.state).toBe('archived')
      const rebuiltMember = await engine.rebuildMemberSession(team.id, qaMember.id)
      expect(rebuiltMember.state).toBe('idle')
      expect(rebuiltMember.binding).toBeUndefined()
      expect(rebuiltMember.worktree?.state).toBe('ready')

      // 5. Archive member again so no active member references qa-role -> archive role succeeds & blocks addMember
      await engine.setMemberState({ teamId: team.id, memberId: qaMember.id, state: 'archived' })
      const archivedRole = await engine.setRoleArchived(team.id, 'qa-role', 'project', true)
      expect(archivedRole.archived).toBe(true)
      const snapAfterArchive = await engine.getSnapshot(team.id)
      expect(snapAfterArchive.roles.find(r => r.id === 'qa-role' && r.scope === 'project')?.archived).toBe(true)

      await expect(
        engine.addMember({ teamId: team.id, roleId: 'qa-role', roleScope: 'project', runtime: 'codex', handle: 'qa2' }),
      ).rejects.toThrow(/archived/i)

      // Restore role, then delete unassociated role
      const restoredRole = await engine.setRoleArchived(team.id, 'qa-role', 'project', false)
      expect(restoredRole.archived).toBe(false)
      await engine.deleteRolePack(team.id, 'qa-role', 'project')
      const snapAfterDelete = await engine.getSnapshot(team.id)
      expect(snapAfterDelete.roles.find(r => r.id === 'qa-role' && r.scope === 'project')).toBeUndefined()
    } finally {
      await engine.stop()
    }
  })

  it('supports multiple threads per project, @用户/@human handoff confirmation tasks, and human task participation', async () => {
    expect(extractMentions('Hello @用户 and @coder-1')).toEqual(['human', 'coder-1'])
    expect(extractMentions('@user please check')).toEqual(['human'])

    const dataDir = await makeTempDir('tb-multi-data-')
    const wsDir = await makeTempDir('tb-multi-ws-')
    let engine!: TeamBuddyEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, _batch, queue) => {
      await engine.executeToolCall(session.memberId, 'tb_handoff', {
        requestId: 'handoff-human-1',
        toHandle: '用户',
        summary: 'Confirm database migration plan before rollout',
      })
      queue.push({ type: 'message.final', text: 'handed off to human' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-multi', name: 'Multi Chat Repo', workspacePath: wsDir })
      const coder = await engine.addMember({ teamId: team.id, roleId: 'implementer', runtime: 'codex', handle: 'coder' })

      // Create an additional conversation under the same project
      const subThread = await engine.createThread({ teamId: team.id, title: 'DB Migration Discussion', kind: 'discussion' })
      expect(subThread.kind).toBe('discussion')

      // Post in sub-thread waking @coder, who hands off to @用户 for confirmation
      await engine.postHumanMessage({ teamId: team.id, threadId: subThread.id, body: '@coder draft migration plan' })
      for (let i = 0; i < 40; i++) {
        const runs = engine.store.listRuns(team.id, coder.id)
        if (runs[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      const snap = await engine.getSnapshot(team.id)
      expect(snap.threads.length).toBeGreaterThanOrEqual(2)
      const confirmTask = snap.tasks.find(t => t.reviewerMemberId === 'human' && t.status === 'review')
      expect(confirmTask).toBeDefined()
      expect(snap.messages.some(m => m.mentions.includes('human'))).toBe(true)

      // Human creates a task owned by human and moves it through statuses
      const humanTask = await engine.createTask({
        teamId: team.id,
        title: 'Approve production release window',
        description: 'Human owned task',
        acceptance: 'Window confirmed',
        ownerMemberId: 'human',
        reviewerMemberId: coder.id,
      })
      const started = await engine.updateTask({ teamId: team.id, taskId: humanTask.id, status: 'in_progress' })
      expect(started.status).toBe('in_progress')
      const done = await engine.updateTask({ teamId: team.id, taskId: humanTask.id, status: 'done' })
      expect(done.status).toBe('done')

      // Adding a member auto-creates a dedicated DM thread named after handle and rejects duplicates (case-insensitive)
      expect(coder.dmThreadId).toBeDefined()
      const coderThread = snap.threads.find(th => th.id === coder.dmThreadId)
      expect(coderThread?.kind).toBe('dm')
      expect(coderThread?.title).toBe('coder')
      await expect(
        engine.addMember({ teamId: team.id, roleId: 'implementer', runtime: 'codex', handle: 'CODER' }),
      ).rejects.toThrow(/already exists/i)

      // Global member is provisioned across existing projects and carried into newly initialized projects
      const wsDir2 = await makeTempDir('tb-multi-ws2-')
      const globalMember = await engine.addMember({
        teamId: team.id,
        memberScope: 'global',
        roleId: 'reviewer',
        roleScope: 'global',
        runtime: 'codex',
        handle: 'global-rev',
      })
      expect(globalMember.memberScope).toBe('global')
      expect(globalMember.dmThreadId).toBeDefined()

      const team2 = await engine.initTeam({ workspaceId: 'ws-multi-2', name: 'Second Repo', workspacePath: wsDir2 })
      const snap2 = await engine.getSnapshot(team2.id)
      const carried = snap2.members.find(m => m.handle === 'global-rev')
      expect(carried?.memberScope).toBe('global')
      expect(snap2.threads.some(th => th.kind === 'dm' && th.title === 'global-rev')).toBe(true)

      // Deleting main thread is refused; deleting non-main thread permanently deletes thread & messages and is not recreated
      const mainThread = snap.threads.find(th => th.kind === 'main')!
      await expect(engine.deleteThread({ teamId: team.id, threadId: mainThread.id })).rejects.toThrow(/cannot be deleted/i)
      await engine.deleteThread({ teamId: team.id, threadId: coder.dmThreadId! })
      const snapAfterDel = await engine.getSnapshot(team.id)
      expect(snapAfterDel.threads.some(th => th.id === coder.dmThreadId)).toBe(false)

      // Renaming a member updates its displayName; deleting a member permanently removes the member and its DM thread
      const renamed = await engine.renameMember({
        teamId: team.id,
        memberId: globalMember.id,
        displayName: 'Lead Global Reviewer',
      })
      expect(renamed.displayName).toBe('Lead Global Reviewer')
      await engine.deleteMember({ teamId: team.id, memberId: globalMember.id })
      const snapAfterMemberDel = await engine.getSnapshot(team.id)
      expect(snapAfterMemberDel.members.some(m => m.id === globalMember.id)).toBe(false)
      expect(snapAfterMemberDel.threads.some(th => th.id === globalMember.dmThreadId)).toBe(false)
    } finally {
      await engine.stop()
    }
  })
})
