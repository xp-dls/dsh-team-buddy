import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
import {
  buildCodexCliOverrides,
  buildCodexMcpServersMap,
  CodexRuntimeAdapter,
  formatCodexProbeError,
  resolveCodexExecutable,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/codex'
import { AntigravityRuntimeAdapter } from '@dsh-team-buddy/dsh-team-buddy/adapters/antigravity'
import { TeamBridgeMcpServer } from '@dsh-team-buddy/dsh-team-buddy/bridge'
import {
  RolePackStore,
  TeamBridgeServer,
  TeamBuddyEngine,
  buildDynamicDeliveryPrompt,
  extractMentions,
  type TeammateRosterEntry,
} from '@dsh-team-buddy/dsh-team-buddy/host'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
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
    const queue = this.queues.get(session.id)
    if (!queue) {
      return { deliveryId: batch.deliveryId, accepted: false, mode }
    }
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
    const baseRole = (await store.listEffectiveRoles())[0] as LoadedRolePack
    const readOnlyRole: LoadedRolePack = {
      ...baseRole,
      config: {
        ...baseRole.config,
        capabilities: { ...baseRole.config.capabilities, fs: 'read' },
      },
    }

    const allowed = computeDshAllowedTools(readOnlyRole)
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
        roleId: readOnlyRole.id,
        roleScope: 'global',
        runtime: 'dsh',
        handle: 'rev',
        displayName: 'Rev',
        state: 'idle',
        configHash: readOnlyRole.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: readOnlyRole,
      worktreePath: 'F:\\repo',
      memberRootDir: 'F:\\home\\members\\member-rev',
      runtimeDir: 'F:\\home\\members\\member-rev\\runtime',
      stableInstructions: readOnlyRole.charterContent,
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

  it('Codex adapter materializes role-specific skills into managed worktree .agents/skills and indexes them in developerInstructions', async () => {
    const runtimeDir = await makeTempDir('tb-codex-rt-')
    const wsDir = await makeTempDir('tb-codex-ws-')
    const store = new RolePackStore(resolve(import.meta.dirname, '..', 'roles'))
    const architect = (await store.listEffectiveRoles()).find(r => r.id === 'agent-harness-architect') as LoadedRolePack

    const adapter = new CodexRuntimeAdapter()
    const mat = await adapter.materialize({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member:codex1',
        teamId: 'team-1',
        roleId: 'agent-harness-architect',
        roleScope: 'global',
        runtime: 'codex',
        handle: 'coder',
        displayName: 'Coder',
        state: 'idle',
        configHash: architect.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: architect,
      worktreePath: wsDir,
      memberRootDir: runtimeDir,
      runtimeDir,
      stableInstructions: architect.charterContent,
      resolveSecret: () => undefined,
    })

    expect(mat.managedWorktreePaths).toEqual(['.agents/skills/tb-member-codex1-agent-harness-architect/'])
    const materializedSkillFile = join(wsDir, '.agents', 'skills', 'tb-member-codex1-agent-harness-architect', 'SKILL.md')
    expect((await readFile(materializedSkillFile, 'utf8')).length).toBeGreaterThan(0)
    expect(String(mat.metadata.stableInstructions)).toContain('# Role-Specific Skills')
    expect(String(mat.metadata.stableInstructions)).toContain('agent-harness-architect')
    expect(String(mat.metadata.stableInstructions)).toContain(materializedSkillFile)
  })

  it('Antigravity adapter materializes zero-pollution external runtime dir by default', async () => {
    const runtimeDir = await makeTempDir('tb-agy-rt-')
    const wsDir = await makeTempDir('tb-agy-ws-')
    const store = new RolePackStore(resolve(import.meta.dirname, '..', 'roles'))
    const pm = (await store.listEffectiveRoles()).find(r => r.id === 'product-management') as LoadedRolePack

    const adapter = new AntigravityRuntimeAdapter({ writeIntoWorktree: false })
    const mat = await adapter.materialize({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member:res',
        teamId: 'team-1',
        roleId: 'product-management',
        roleScope: 'global',
        runtime: 'antigravity',
        handle: 'res',
        displayName: 'Res',
        state: 'idle',
        configHash: pm.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: pm,
      worktreePath: wsDir,
      memberRootDir: runtimeDir,
      runtimeDir,
      stableInstructions: pm.charterContent,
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
      const coder = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'coder' })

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
      expect(snap.members[0]?.totalTokens).toBe(200)
      expect(snap.tokenUsage).toEqual({ todayTokens: 200, totalTokens: 200 })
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

      // 4. Archive member -> rebuildMemberSession restores member to idle with ready worktree (preserving any existing binding)
      const archivedMember = await engine.setMemberState({ teamId: team.id, memberId: qaMember.id, state: 'archived' })
      expect(archivedMember.state).toBe('archived')
      const rebuiltMember = await engine.rebuildMemberSession(team.id, qaMember.id)
      expect(rebuiltMember.state).toBe('idle')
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
      const coder = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'coder' })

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
        engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'CODER' }),
      ).rejects.toThrow(/already exists/i)

      // Global member is provisioned across existing projects and carried into newly initialized projects
      const wsDir2 = await makeTempDir('tb-multi-ws2-')
      const globalMember = await engine.addMember({
        teamId: team.id,
        memberScope: 'global',
        roleId: 'backend-architect',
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

      // Removing a project unlinks metadata only: preserves workspace files, members, tasks, threads, and restores cleanly on re-add
      const markerPath = join(wsDir2, 'keep-me.txt')
      await writeFile(markerPath, 'preserve-project-data', 'utf8')
      const preservedTask = await engine.createTask({
        teamId: team2.id,
        title: 'Preserved Task Across Project Removal',
        description: 'Should survive removeTeam',
        acceptance: 'Still present after re-adding workspace',
      })
      await engine.removeTeam({ teamId: team2.id })
      expect(engine.store.listTeams().some(t => t.id === team2.id)).toBe(false)
      expect(await readFile(markerPath, 'utf8')).toBe('preserve-project-data')
      expect(engine.store.listTasks(team2.id).some(t => t.id === preservedTask.id)).toBe(true)
      expect(engine.store.listMembers(team2.id).some(m => m.handle === 'global-rev')).toBe(true)

      const restoredTeam2 = await engine.initTeam({
        workspaceId: 'ws-multi-2-reattached',
        name: 'Second Repo Restored',
        workspacePath: wsDir2,
      })
      expect(restoredTeam2.id).toBe(team2.id)
      expect(engine.store.listTeams().some(t => t.id === team2.id)).toBe(true)
      const restoredSnap2 = await engine.getSnapshot(restoredTeam2.id)
      expect(restoredSnap2.tasks.some(t => t.id === preservedTask.id)).toBe(true)
      expect(restoredSnap2.members.some(m => m.handle === 'global-rev')).toBe(true)
      expect(restoredSnap2.threads.some(th => th.kind === 'dm' && th.title === 'global-rev')).toBe(true)
    } finally {
      await engine.stop()
    }
  })

  it('creates project-local worktrees eagerly on addMember/rebuild and auto-recovers deleted worktrees on real conversation', async () => {
    const dataDir = await makeTempDir('tb-wt-rec-data-')
    const repoDir = await makeTempDir('tb-wt-rec-repo-')
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir })
    await writeFile(join(repoDir, 'README.md'), '# Repo\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repoDir })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir })

    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'done' })
    })
    const engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-wt-rec', name: 'Git Repo', workspacePath: repoDir })
      const coder = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'coder' })

      expect(coder.worktree?.path).toBe(join(resolve(repoDir), '.team-buddy', 'worktrees', coder.id))
      expect((await stat(coder.worktree!.path)).isDirectory()).toBe(true)

      // Simulate user manually deleting the member's worktree folder; next real message auto-recovers it
      await rm(coder.worktree!.path, { recursive: true, force: true })
      await engine.postHumanMessage({ teamId: team.id, body: '@coder check repo' })
      for (let i = 0; i < 200; i++) {
        const runs = engine.store.listRuns(team.id, coder.id)
        if (runs[0]?.status === 'completed' || runs[0]?.status === 'failed') break
        await new Promise(r => setTimeout(r, 50))
      }
      expect(engine.store.listRuns(team.id, coder.id)[0]?.status).toBe('completed')
      expect((await stat(coder.worktree!.path)).isDirectory()).toBe(true)
    } finally {
      await engine.stop()
    }
  })

  it('Route A fair directory RWLock serializes writers on the same non-git dir while allowing concurrent readers and parallel git worktree writers', async () => {
    const dataDir = await makeTempDir('tb-rwlock-data-')
    const nonGitDir = await makeTempDir('tb-rwlock-nongit-')
    const gitRepoDir = await makeTempDir('tb-rwlock-git-')
    execFileSync('git', ['init', '-b', 'main'], { cwd: gitRepoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitRepoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: gitRepoDir })
    await writeFile(join(gitRepoDir, 'README.md'), '# Repo\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir })

    const activeMembers = new Set<string>()
    let maxConcurrent = 0
    const releases = new Map<string, () => void>()
    const started = new Map<string, () => void>()

    const waitStarted = (memberId: string) =>
      new Promise<void>(resolveWait => {
        if (activeMembers.has(memberId)) {
          resolveWait()
          return
        }
        started.set(memberId, resolveWait)
      })

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, _batch, queue) => {
      activeMembers.add(session.memberId)
      if (activeMembers.size > maxConcurrent) maxConcurrent = activeMembers.size
      started.get(session.memberId)?.()
      started.delete(session.memberId)
      await new Promise<void>(resolveRelease => {
        releases.set(session.memberId, resolveRelease)
      })
      activeMembers.delete(session.memberId)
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
      // 1. Non-git directory: two writable members must run serially (no concurrent writes to same dir)
      const nonGitTeam = await engine.initTeam({ workspaceId: 'ws-ng', name: 'NonGit Docs', workspacePath: nonGitDir })
      const w1 = await engine.addMember({ teamId: nonGitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'writer-a' })
      const w2 = await engine.addMember({ teamId: nonGitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'writer-b' })

      await engine.postHumanMessage({ teamId: nonGitTeam.id, body: '@writer-a @writer-b update docs' })
      await waitStarted(w1.id)
      // Give scheduler a tick to confirm w2 is queued and NOT running concurrently
      await new Promise(r => setTimeout(r, 80))
      expect(activeMembers.has(w1.id)).toBe(true)
      expect(activeMembers.has(w2.id)).toBe(false)
      expect(maxConcurrent).toBe(1)

      const snapMid = await engine.getSnapshot(nonGitTeam.id)
      expect(snapMid.members.find(m => m.id === w2.id)?.waitingDirLockBy).toBe('@writer-a')

      // Release w1 -> w2 wakes up automatically without any extra message
      releases.get(w1.id)?.()
      await waitStarted(w2.id)
      expect(activeMembers.has(w2.id)).toBe(true)
      releases.get(w2.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(nonGitTeam.id, w2.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(engine.store.listRuns(nonGitTeam.id, w2.id)[0]?.status).toBe('completed')

      // 2. Non-git directory: two read-only members run concurrently (multiple readers allowed)
      await engine.saveRolePack(nonGitTeam.id, {
        roleId: 'doc-reader',
        scope: 'project',
        mode: 'create',
        roleYamlText: `apiVersion: team-buddy/v1
kind: Role
id: doc-reader
name: Doc Reader
description: Read-only inspector
charter: ./AGENTS.md
runtime:
  default: codex
  allowed: [codex]
capabilities:
  fs: read
  shell: none
  network: false
  mcp: [team]
workspace:
  mode: shared
  branchPrefix: tb/
  cleanup: keep
`,
        charterText: '# Doc Reader',
        mcpJsonText: '{"mcpServers":{}}',
      })
      const r1 = await engine.addMember({ teamId: nonGitTeam.id, roleId: 'doc-reader', roleScope: 'project', runtime: 'codex', handle: 'reader-1' })
      const r2 = await engine.addMember({ teamId: nonGitTeam.id, roleId: 'doc-reader', roleScope: 'project', runtime: 'codex', handle: 'reader-2' })

      maxConcurrent = 0
      await engine.postHumanMessage({ teamId: nonGitTeam.id, body: '@reader-1 @reader-2 inspect docs' })
      await Promise.all([waitStarted(r1.id), waitStarted(r2.id)])
      expect(maxConcurrent).toBe(2)
      releases.get(r1.id)?.()
      releases.get(r2.id)?.()
      for (let i = 0; i < 60; i++) {
        if (
          engine.store.listRuns(nonGitTeam.id, r1.id)[0]?.status === 'completed' &&
          engine.store.listRuns(nonGitTeam.id, r2.id)[0]?.status === 'completed'
        ) {
          break
        }
        await new Promise(r => setTimeout(r, 25))
      }

      // 3. Independent Git worktrees: two writable members have distinct dirs -> run in full parallel
      const gitTeam = await engine.initTeam({ workspaceId: 'ws-git', name: 'Git Repo', workspacePath: gitRepoDir })
      const gw1 = await engine.addMember({ teamId: gitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'gw-a' })
      const gw2 = await engine.addMember({ teamId: gitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'gw-b' })
      expect(gw1.worktree?.path).not.toBe(gw2.worktree?.path)

      maxConcurrent = 0
      await engine.postHumanMessage({ teamId: gitTeam.id, body: '@gw-a @gw-b implement features' })
      await Promise.all([waitStarted(gw1.id), waitStarted(gw2.id)])
      expect(maxConcurrent).toBe(2)
      releases.get(gw1.id)?.()
      releases.get(gw2.id)?.()
      for (let i = 0; i < 60; i++) {
        if (
          engine.store.listRuns(gitTeam.id, gw1.id)[0]?.status === 'completed' &&
          engine.store.listRuns(gitTeam.id, gw2.id)[0]?.status === 'completed'
        ) {
          break
        }
        await new Promise(r => setTimeout(r, 25))
      }
      expect(engine.store.listRuns(gitTeam.id, gw1.id)[0]?.status).toBe('completed')
      expect(engine.store.listRuns(gitTeam.id, gw2.id)[0]?.status).toBe('completed')
    } finally {
      await engine.stop()
    }
  })

  it('injects concise teammate capability roster into delivery prompts and tb_context, marks paused as cannot be woken, and hides archived members', async () => {
    const dataDir = await makeTempDir('tb-roster-data-')
    const wsDir = await makeTempDir('tb-roster-ws-')
    let capturedPrompt = ''
    let capturedContext: Record<string, unknown> | undefined
    let engine!: TeamBuddyEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      capturedPrompt = batch.prompt
      const ctxRes = await engine.executeToolCall(session.memberId, 'tb_context', {})
      if (ctxRes.ok) {
        capturedContext = ctxRes.value as Record<string, unknown>
      }
      queue.push({ type: 'message.final', text: 'Reviewed roster.' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-roster', name: 'Roster Team', workspacePath: wsDir })

      await engine.saveRolePack(team.id, {
        roleId: 'analyst-specialist',
        scope: 'project',
        mode: 'create',
        roleYamlText: `apiVersion: team-buddy/v1
kind: Role
id: analyst-specialist
name: Market Analyst
description: Deep fundamental analysis and equity screening across listed companies with structured memos
charter: ./AGENTS.md
runtime:
  default: codex
  allowed: [codex]
capabilities:
  fs: read
  shell: readonly
  network: true
  mcp: [team, a-stock-mcp]
skills:
  roots: [./skills]
  inheritWorkspaceSkills: true
workspace:
  mode: readonly
  branchPrefix: tb/
  cleanup: keep
`,
        charterText: '# Market Analyst Charter\nPRIVATE CHARTER SENTINEL DO NOT LEAK',
        mcpJsonText: JSON.stringify({
          mcpServers: {
            'a-stock-mcp': {
              command: 'uvx',
              args: ['a-stock-mcp'],
              env: { API_SECRET: 'SUPER_SECRET_SHOULD_NOT_LEAK' },
            },
          },
        }),
        skills: [
          {
            name: 'equity-screening',
            content: '---\nname: equity-screening\ndescription: VERY LONG SKILL DESCRIPTION SENTINEL DO NOT INCLUDE\n---\n\n# Steps\n',
          },
          {
            name: 'valuation-model',
            content: '---\nname: valuation-model\ndescription: ANOTHER SKILL DESCRIPTION SENTINEL\n---\n\n# Steps\n',
          },
        ],
      })

      const lead = await engine.addMember({
        teamId: team.id,
        roleId: 'senior-developer',
        runtime: 'codex',
        handle: 'lead-1',
        displayName: 'Tech Lead',
      })
      const analyst = await engine.addMember({
        teamId: team.id,
        roleId: 'analyst-specialist',
        roleScope: 'project',
        runtime: 'codex',
        handle: 'analyst-1',
        displayName: 'Alpha Analyst',
      })
      const pausedMember = await engine.addMember({
        teamId: team.id,
        roleId: 'senior-developer',
        runtime: 'codex',
        handle: 'paused-dev',
        displayName: 'Sleeping Dev',
      })
      const archivedMember = await engine.addMember({
        teamId: team.id,
        roleId: 'senior-developer',
        runtime: 'codex',
        handle: 'archived-dev',
        displayName: 'Retired Dev',
      })

      await engine.setMemberState({ teamId: team.id, memberId: pausedMember.id, state: 'paused' })
      await engine.setMemberState({ teamId: team.id, memberId: archivedMember.id, state: 'archived' })

      await engine.postHumanMessage({ teamId: team.id, body: '@lead-1 check who is on the team and what they can do' })
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, lead.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      // 1. Dynamic delivery prompt checks
      expect(capturedPrompt).toContain('Teammates:')
      expect(capturedPrompt).toContain('@human (Human Collaborator, idle)')
      expect(capturedPrompt).toContain('@analyst-1 "Alpha Analyst" [Market Analyst / analyst-specialist] (codex, idle)')
      expect(capturedPrompt).toContain('caps: fs=read, shell=readonly, net=on, ws=readonly, mcp=[a-stock-mcp]')
      expect(capturedPrompt).toContain('skills: equity-screening, valuation-model')
      expect(capturedPrompt).toContain('@paused-dev "Sleeping Dev"')
      expect(capturedPrompt).toContain('paused - cannot be woken')
      // Archived member, self, full skill descriptions, charters, and MCP secrets must never appear
      expect(capturedPrompt).not.toContain('@archived-dev')
      expect(capturedPrompt).not.toContain('Retired Dev')
      expect(capturedPrompt).not.toContain('VERY LONG SKILL DESCRIPTION SENTINEL')
      expect(capturedPrompt).not.toContain('PRIVATE CHARTER SENTINEL')
      expect(capturedPrompt).not.toContain('SUPER_SECRET_SHOULD_NOT_LEAK')
      // Teammates section omits self (@lead-1 still appears in "You: @lead-1", not under Teammates)
      const teammatesSection = capturedPrompt.split('Teammates:\n')[1]?.split('\nUnread:')[0] ?? ''
      expect(teammatesSection).not.toContain('@lead-1')

      // 2. tb_context structured checks
      expect(capturedContext).toBeTruthy()
      const teammates = (capturedContext?.teammates ?? []) as TeammateRosterEntry[]
      expect(teammates.some(t => t.handle === 'human' && t.runtime === 'human')).toBe(true)
      expect(teammates.some(t => t.handle === 'archived-dev')).toBe(false)
      expect(teammates.some(t => t.id === lead.id)).toBe(false)

      const analystCard = teammates.find(t => t.id === analyst.id)
      expect(analystCard).toBeDefined()
      expect(analystCard?.roleName).toBe('Market Analyst')
      expect(analystCard?.wakeable).toBe(true)
      expect(analystCard?.capabilities).toEqual({
        fs: 'read',
        shell: 'readonly',
        network: true,
        mcp: ['a-stock-mcp'],
        workspaceMode: 'readonly',
      })
      expect(analystCard?.skills).toEqual(['equity-screening', 'valuation-model'])
      expect(JSON.stringify(analystCard)).not.toContain('VERY LONG SKILL DESCRIPTION SENTINEL')
      expect(JSON.stringify(analystCard)).not.toContain('SUPER_SECRET_SHOULD_NOT_LEAK')

      const pausedCard = teammates.find(t => t.id === pausedMember.id)
      expect(pausedCard?.state).toBe('paused')
      expect(pausedCard?.wakeable).toBe(false)
      expect(pausedCard?.stateNote).toBe('paused - cannot be woken')

      // 3. Token-control truncation for large rosters / long descriptions / many skills
      const selfRole = (await engine.rolePacks.listEffectiveRoles(wsDir, team.id))[0]!
      const manyTeammates: TeammateRosterEntry[] = Array.from({ length: 30 }, (_, idx) => ({
        id: `m-${idx}`,
        handle: `helper-${idx}`,
        roleId: `role-${idx}`,
        roleName: `Role ${idx}`,
        roleDescription: 'X'.repeat(180),
        runtime: 'codex',
        state: idx % 5 === 0 ? 'paused' : 'idle',
        wakeable: idx % 5 !== 0,
        skills: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'],
      }))
      const compactPrompt = buildDynamicDeliveryPrompt({
        team,
        member: lead,
        role: selfRole,
        privateSpacePath: wsDir,
        teammates: manyTeammates,
        unreadMessages: [],
        activeTasks: [],
        authorNames: new Map(),
      })
      expect(compactPrompt).toContain('(...and 6 more teammates; call tb_context for the full roster)')
      expect(compactPrompt).toContain('skills: s1, s2, s3, s4, s5 (+2)')
      expect(compactPrompt).not.toContain('X'.repeat(120))
    } finally {
      await engine.stop()
    }
  })

  it('supports Option C workflow playbook, Human Gate criteria, tb_task_create dependencies, Git commit handoff gate, review_merge tasks, and loop guardrails', async () => {
    const dataDir = await makeTempDir('tb-wf-data-')
    const gitRepoDir = await makeTempDir('tb-wf-repo-')
    await writeFile(join(gitRepoDir, 'README.md'), '# Software Repo\n', 'utf8')
    execFileSync('git', ['init'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'team@example.com'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Team Buddy'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir, windowsHide: true })

    let capturedPrompt = ''
    let engine!: TeamBuddyEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, batch, queue) => {
      capturedPrompt = batch.prompt
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-wf', name: 'Software Team', workspacePath: gitRepoDir })
      await engine.updateSettings(team.id, {
        workflowTemplate: 'software-delivery',
        humanGateMode: 'custom',
        humanGateDescription: 'Always request @human confirmation before database schema changes or final merge.',
        maxAutoHandoffHops: 2,
        maxTaskRejections: 2,
      })

      // Workflow file persisted under <project>/.team-buddy/WORKFLOW.md
      const savedWorkflowFile = await readFile(join(gitRepoDir, '.team-buddy', 'WORKFLOW.md'), 'utf8')
      expect(savedWorkflowFile).toContain('Software Delivery Collaboration Playbook')

      const pm = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'pm-1' })
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-1' })
      const qa = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'qa-1' })

      // 1. Trigger pm-1 -> verify Workflow + HumanGate injected into dynamic prompt and tb_context
      await engine.postHumanMessage({ teamId: team.id, body: '@pm-1 start feature delivery' })
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, pm.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(capturedPrompt).toContain('Workflow:')
      expect(capturedPrompt).toContain('Template: software-delivery')
      expect(capturedPrompt).toContain('Always request @human confirmation before database schema changes or final merge.')

      const ctxRes = await engine.executeToolCall(pm.id, 'tb_context', {})
      expect(ctxRes.ok).toBe(true)
      if (!ctxRes.ok) throw new Error('expected ok')
      const ctxVal = ctxRes.value as { workflow: { template: string; humanGateMode: string; humanGateDescription: string; content: string } }
      expect(ctxVal.workflow.template).toBe('software-delivery')
      expect(ctxVal.workflow.humanGateMode).toBe('custom')
      expect(ctxVal.workflow.content).toContain('Software Delivery Collaboration Playbook')

      // 2. tb_task_create with dependsOn & tb_task_claim dependency enforcement
      const t1Res = await engine.executeToolCall(pm.id, 'tb_task_create', {
        requestId: 'tc-1',
        title: 'Write PRD',
        stage: 'prd',
        artifacts: ['docs/prd.md'],
      })
      expect(t1Res.ok).toBe(true)
      if (!t1Res.ok) throw new Error('expected ok')
      const t1Id = (t1Res.value as { task: { id: string } }).task.id

      const t2Res = await engine.executeToolCall(pm.id, 'tb_task_create', {
        requestId: 'tc-2',
        title: 'Implement API',
        stage: 'dev',
        dependsOn: [t1Id],
        artifacts: ['src/api.ts'],
      })
      expect(t2Res.ok).toBe(true)
      if (!t2Res.ok) throw new Error('expected ok')
      const t2Id = (t2Res.value as { task: { id: string } }).task.id

      // Claiming t2 before t1 is done must fail with task/dependencies-unmet
      const blockedClaim = await engine.executeToolCall(dev.id, 'tb_task_claim', { requestId: 'claim-blocked', taskId: t2Id })
      expect(blockedClaim.ok).toBe(false)
      if (blockedClaim.ok) throw new Error('expected err')
      expect(blockedClaim.error.code).toBe('task/dependencies-unmet')

      // 3. Git Worktree Commit Gate + dedicated review_merge task via tb_handoff
      const pmWt = pm.worktree!.path
      await writeFile(join(pmWt, 'prd.md'), '# PRD v1\n', 'utf8')

      // Uncommitted file in worktree MUST block tb_handoff and tb_task_update(submit)
      const dirtyHandoff = await engine.executeToolCall(pm.id, 'tb_handoff', {
        requestId: 'ho-dirty',
        toHandle: 'qa-1',
        taskId: t1Id,
        artifacts: ['prd.md'],
        createReviewTask: true,
        summary: 'PRD ready for review',
      })
      expect(dirtyHandoff.ok).toBe(false)
      if (dirtyHandoff.ok) throw new Error('expected err')
      expect(dirtyHandoff.error.code).toBe('worktree/uncommitted-changes')

      // After git commit in pm's worktree, tb_handoff succeeds, auto-attaches commitSha, and creates review_merge task
      execFileSync('git', ['add', 'prd.md'], { cwd: pmWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'docs: add prd'], { cwd: pmWt, windowsHide: true })
      const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: pmWt, windowsHide: true }).toString('utf8').trim()

      const cleanHandoff = await engine.executeToolCall(pm.id, 'tb_handoff', {
        requestId: 'ho-clean',
        toHandle: 'qa-1',
        taskId: t1Id,
        artifacts: ['prd.md'],
        createReviewTask: true,
        summary: 'PRD committed and ready for review & merge',
      })
      expect(cleanHandoff.ok).toBe(true)
      if (!cleanHandoff.ok) throw new Error('expected ok')
      const hoVal = cleanHandoff.value as { branch: string; commitSha: string; reviewTaskId: string }
      expect(hoVal.commitSha).toBe(expectedSha)
      expect(hoVal.reviewTaskId).toBeTruthy()

      const reviewTask = engine.store.getTask(hoVal.reviewTaskId)!
      expect(reviewTask.kind).toBe('review_merge')
      expect(reviewTask.status).toBe('review')
      expect(reviewTask.ownerMemberId).toBe(pm.id)
      expect(reviewTask.reviewerMemberId).toBe(qa.id)
      expect(reviewTask.sourceCommitSha).toBe(expectedSha)
      expect(reviewTask.artifacts).toEqual(['prd.md'])

      // Author cannot self-review their own review_merge task
      const selfApprove = await engine.executeToolCall(pm.id, 'tb_task_update', {
        requestId: 'self-app',
        taskId: reviewTask.id,
        action: 'approve',
      })
      expect(selfApprove.ok).toBe(false)
      if (selfApprove.ok) throw new Error('expected err')
      expect(selfApprove.error.code).toBe('task/self-review-forbidden')

      // 4. Max Rejection Guardrail (maxTaskRejections = 2): 2nd rejection auto-blocks & escalates to @human
      const rej1 = await engine.executeToolCall(qa.id, 'tb_task_update', {
        requestId: 'rej-1',
        taskId: reviewTask.id,
        action: 'request_changes',
        note: 'Missing edge cases',
      })
      expect(rej1.ok).toBe(true)
      expect(engine.store.getTask(reviewTask.id)?.status).toBe('in_progress')
      expect(engine.store.getTask(reviewTask.id)?.rejectionCount).toBe(1)

      const rej2 = await engine.executeToolCall(qa.id, 'tb_task_update', {
        requestId: 'rej-2',
        taskId: reviewTask.id,
        action: 'request_changes',
        note: 'Still missing edge cases',
      })
      expect(rej2.ok).toBe(true)
      if (!rej2.ok) throw new Error('expected ok')
      expect((rej2.value as { escalatedToHuman?: boolean }).escalatedToHuman).toBe(true)
      expect(engine.store.getTask(reviewTask.id)?.status).toBe('blocked')
      expect(engine.store.getTask(reviewTask.id)?.rejectionCount).toBe(2)

      // Complete t1 -> now dev-1 can claim t2
      await engine.reviewTask({ teamId: team.id, taskId: t1Id, approved: true, reviewerActor: 'human' })
      const okClaim = await engine.executeToolCall(dev.id, 'tb_task_claim', { requestId: 'claim-ok', taskId: t2Id })
      expect(okClaim.ok).toBe(true)
      expect(engine.store.getTask(t2Id)?.status).toBe('in_progress')

      // 5. Auto-Handoff Hop Guardrail (maxAutoHandoffHops = 2): 3rd consecutive agent wakeup pauses and alerts @human
      // Note: human reviewTask above reset hops to 0.
      const hop1 = await engine.executeToolCall(pm.id, 'tb_post', { requestId: 'hop-1', body: '@dev-1 step 1' })
      const hop2 = await engine.executeToolCall(dev.id, 'tb_post', { requestId: 'hop-2', body: '@qa-1 step 2' })
      const hop3 = await engine.executeToolCall(qa.id, 'tb_post', { requestId: 'hop-3', body: '@pm-1 step 3' })
      expect(hop1.ok).toBe(true)
      expect(hop2.ok).toBe(true)
      expect(hop3.ok).toBe(true)
      if (!hop3.ok) throw new Error('expected ok')
      expect((hop3.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBe(true)

      const mainMsgs = engine.store.listMessages(team.id, engine.store.getMainThread(team.id)!.id)
      expect(mainMsgs.some(m => m.body.includes('Auto-handoff guardrail reached (2/2'))).toBe(true)

      // Human reply resets hop counter
      await engine.postHumanMessage({ teamId: team.id, body: '@pm-1 continue please' })
      const hopAfterReset = await engine.executeToolCall(pm.id, 'tb_post', { requestId: 'hop-reset-1', body: '@dev-1 resumed' })
      expect(hopAfterReset.ok).toBe(true)
      if (!hopAfterReset.ok) throw new Error('expected ok')
      expect((hopAfterReset.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBeUndefined()

      // 6. Global custom workflow templates: saved once, visible & reusable across other projects on initTeam
      const savedTpl = await engine.saveWorkflowTemplate({
        name: 'Custom Agile Flow',
        description: 'Reusable across all workspaces',
        content: '# Custom Agile Flow\n1. Plan\n2. Build\n3. Verify\n',
        defaultHumanGateMode: 'custom',
        defaultHumanGateDescription: 'Ask @human before any production deploy.',
      })
      expect(savedTpl.builtin).toBe(false)

      const allTpls = await engine.listWorkflowTemplates()
      expect(allTpls.some(t => t.id === savedTpl.id && !t.builtin)).toBe(true)

      const wsDir2 = await makeTempDir('tb-wf-proj2-')
      const team2 = await engine.initTeam({
        workspaceId: 'ws-wf-2',
        name: 'Second Project',
        workspacePath: wsDir2,
        workflowTemplate: savedTpl.id,
      })
      const snap2 = await engine.getSnapshot(team2.id)
      expect(snap2.settings.workflowTemplate).toBe(savedTpl.id)
      expect(snap2.settings.humanGateMode).toBe('custom')
      expect(snap2.settings.humanGateDescription).toBe('Ask @human before any production deploy.')
      expect(snap2.workflowContent).toContain('# Custom Agile Flow')
      expect(snap2.workflowTemplates?.some(t => t.id === savedTpl.id)).toBe(true)

      // Deleting custom template works; built-in template deletion is rejected
      await engine.deleteWorkflowTemplate(savedTpl.id)
      expect((await engine.listWorkflowTemplates()).some(t => t.id === savedTpl.id)).toBe(false)
      await expect(engine.deleteWorkflowTemplate('freeform')).rejects.toThrow()
    } finally {
      await engine.stop()
    }
  })

  it('auto-notifies & wakes task owner in Main stream after Agent/Human review and supports safe Option C+B merge to main', async () => {
    const dataDir = await makeTempDir('tb-merge-data-')
    const gitRepoDir = await makeTempDir('tb-merge-repo-')
    await writeFile(join(gitRepoDir, 'README.md'), 'line-1\n', 'utf8')
    execFileSync('git', ['init'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'team@example.com'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Team Buddy'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir, windowsHide: true })

    const deliveredPromptsByMember = new Map<string, string[]>()
    let engine!: TeamBuddyEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      const list = deliveredPromptsByMember.get(session.memberId) ?? []
      list.push(batch.prompt)
      deliveredPromptsByMember.set(session.memberId, list)
      queue.push({ type: 'message.final', text: 'Ack.' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({
        workspaceId: 'ws-merge',
        name: 'Merge Flow Team',
        workspacePath: gitRepoDir,
        workflowTemplate: 'software-delivery',
      })
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-1' })
      const qa = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'qa-1' })

      // 1. dev-1 commits spec.md in its worktree and creates a review_merge task for qa-1
      const devWt = dev.worktree!.path
      await writeFile(join(devWt, 'spec.md'), '# Approved Spec\n', 'utf8')
      execFileSync('git', ['add', 'spec.md'], { cwd: devWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'docs: add spec'], { cwd: devWt, windowsHide: true })

      const ho = await engine.executeToolCall(dev.id, 'tb_handoff', {
        requestId: 'ho-spec',
        toHandle: 'qa-1',
        artifacts: ['spec.md'],
        createReviewTask: true,
        summary: 'Spec committed for QA review',
      })
      expect(ho.ok).toBe(true)
      if (!ho.ok) throw new Error('expected ok')
      const reviewTaskId = (ho.value as { reviewTaskId: string }).reviewTaskId

      // Wait for qa-1 wakeup from handoff to settle
      for (let i = 0; i < 60; i++) {
        if ((deliveredPromptsByMember.get(qa.id)?.length ?? 0) >= 1 && engine.store.listRuns(team.id, qa.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      // 2. qa-1 approves via tb_task_update -> Main stream receives approval notice & dev-1 is automatically woken up!
      // Main workspace still does NOT have spec.md yet (Option C: intermediate reviews stay off main branch)
      const approveRes = await engine.executeToolCall(qa.id, 'tb_task_update', {
        requestId: 'qa-approve-1',
        taskId: reviewTaskId,
        action: 'approve',
        note: 'Looks great, ready for next stage.',
      })
      expect(approveRes.ok).toBe(true)

      for (let i = 0; i < 60; i++) {
        if ((deliveredPromptsByMember.get(dev.id)?.length ?? 0) >= 1 && engine.store.listRuns(team.id, dev.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(deliveredPromptsByMember.get(dev.id)?.some(p => p.includes('APPROVED') && p.includes('@dev-1'))).toBe(true)
      await expect(stat(join(gitRepoDir, 'spec.md'))).rejects.toThrow()

      // 3. Option B: Human triggers mergeTaskToMain -> blocked if main workspace has dirty business files
      await writeFile(join(gitRepoDir, 'user-wip.txt'), 'unsaved local edit\n', 'utf8')
      await expect(engine.mergeTaskToMain({ teamId: team.id, taskId: reviewTaskId })).rejects.toThrow(/uncommitted changes/)
      await rm(join(gitRepoDir, 'user-wip.txt'), { force: true })

      // Clean main workspace -> mergeTaskToMain succeeds cleanly, merges spec.md into main, records mergeCommitSha
      const mergedTask = await engine.mergeTaskToMain({ teamId: team.id, taskId: reviewTaskId })
      expect(mergedTask.mergeCommitSha).toBeTruthy()
      const mergedSpec = await readFile(join(gitRepoDir, 'spec.md'), 'utf8')
      expect(mergedSpec.trim()).toBe('# Approved Spec')

      // 4. Human one-click Approve & Merge to Main (reviewTask with mergeToMain: true) wakes owner & merges in one step
      await writeFile(join(devWt, 'feature.txt'), 'v1 feature\n', 'utf8')
      execFileSync('git', ['add', 'feature.txt'], { cwd: devWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'feat: add feature'], { cwd: devWt, windowsHide: true })
      const hoHuman = await engine.executeToolCall(dev.id, 'tb_handoff', {
        requestId: 'ho-human-final',
        toHandle: 'human',
        artifacts: ['feature.txt'],
        createReviewTask: true,
        summary: 'Final delivery ready for main merge',
      })
      expect(hoHuman.ok).toBe(true)
      if (!hoHuman.ok) throw new Error('expected ok')
      const finalTaskId = (hoHuman.value as { reviewTaskId: string }).reviewTaskId

      const prevDevWakeCount = deliveredPromptsByMember.get(dev.id)?.length ?? 0
      const approvedAndMerged = await engine.reviewTask({
        teamId: team.id,
        taskId: finalTaskId,
        approved: true,
        reviewerActor: 'human',
        note: 'Ship it',
        mergeToMain: true,
      })
      expect(approvedAndMerged.status).toBe('done')
      expect(approvedAndMerged.mergeCommitSha).toBeTruthy()
      expect((await readFile(join(gitRepoDir, 'feature.txt'), 'utf8')).trim()).toBe('v1 feature')

      for (let i = 0; i < 60; i++) {
        if ((deliveredPromptsByMember.get(dev.id)?.length ?? 0) > prevDevWakeCount) break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(deliveredPromptsByMember.get(dev.id)?.length ?? 0).toBeGreaterThan(prevDevWakeCount)
      const latestDevPrompt = deliveredPromptsByMember.get(dev.id)!.at(-1)!
      expect(latestDevPrompt).toContain('Merged into main branch')

      // 5. Conflict safety: conflicting edit on README.md aborts cleanly leaving main workspace unpolluted
      await writeFile(join(gitRepoDir, 'README.md'), 'main-conflict-line\n', 'utf8')
      execFileSync('git', ['add', 'README.md'], { cwd: gitRepoDir, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'main: update readme'], { cwd: gitRepoDir, windowsHide: true })

      await writeFile(join(devWt, 'README.md'), 'dev-conflict-line\n', 'utf8')
      execFileSync('git', ['add', 'README.md'], { cwd: devWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'dev: conflicting readme'], { cwd: devWt, windowsHide: true })

      const hoConflict = await engine.executeToolCall(dev.id, 'tb_handoff', {
        requestId: 'ho-conflict',
        toHandle: 'human',
        artifacts: ['README.md'],
        createReviewTask: true,
        summary: 'Conflicting readme update',
      })
      expect(hoConflict.ok).toBe(true)
      if (!hoConflict.ok) throw new Error('expected ok')
      const conflictTaskId = (hoConflict.value as { reviewTaskId: string }).reviewTaskId

      await expect(engine.mergeTaskToMain({ teamId: team.id, taskId: conflictTaskId })).rejects.toThrow(/Merge conflict/)
      // Main workspace must be cleanly aborted (no unmerged files left behind)
      expect(await engine.worktrees.listBusinessDirtyFiles(gitRepoDir, ['.team-buddy/'])).toEqual([])
      expect((await readFile(join(gitRepoDir, 'README.md'), 'utf8')).trim()).toBe('main-conflict-line')
    } finally {
      await engine.stop()
    }
  })

  it('auto-scans workspace into .team-buddy/PROJECT.md on initTeam, injects ProjectSpec into prompts/tb_context, and supports manual rescan & save', async () => {
    const dataDir = await makeTempDir('tb-proj-spec-data-')
    const wsDir = await makeTempDir('tb-proj-spec-ws-')

    await mkdir(join(wsDir, 'src'), { recursive: true })
    await mkdir(join(wsDir, 'docs', 'prd'), { recursive: true })
    await mkdir(join(wsDir, 'tests'), { recursive: true })
    await writeFile(join(wsDir, 'src', 'index.ts'), 'export const ok = true\n', 'utf8')
    await writeFile(join(wsDir, 'docs', 'prd', 'feature.md'), '# Feature PRD\n', 'utf8')
    await writeFile(join(wsDir, 'tests', 'index.spec.ts'), 'export {}\n', 'utf8')
    await writeFile(
      join(wsDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        devDependencies: { typescript: '^5.0.0', vitest: '^3.0.0' },
        scripts: { build: 'tsc', test: 'vitest run', typecheck: 'tsc --noEmit' },
      }),
      'utf8',
    )

    let capturedPrompt = ''
    let engine!: TeamBuddyEngine
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, batch, queue) => {
      capturedPrompt = batch.prompt
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-spec', name: 'Demo App', workspacePath: wsDir })

      // 1. initTeam auto-scanned existing directories & package.json into `.team-buddy/PROJECT.md`
      const diskSpec = await readFile(join(wsDir, '.team-buddy', 'PROJECT.md'), 'utf8')
      expect(diskSpec).toContain('# Project Specification: Demo App')
      expect(diskSpec).toContain('src/')
      expect(diskSpec).toContain('docs/')
      expect(diskSpec).toContain('tests/')
      expect(diskSpec).toContain('Node.js / TypeScript')
      expect(diskSpec).toContain('npm run build')
      expect(diskSpec).toContain('npm test')
      expect(diskSpec).toContain('## General Member Constraints & Project Redlines')

      const snap1 = await engine.getSnapshot(team.id)
      expect(snap1.projectSpecContent).toBe(diskSpec)

      // 2. Waking a member injects `ProjectSpec:` into its dynamic prompt and `tb_context` returns `projectSpec`
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-spec' })
      await engine.postHumanMessage({ teamId: team.id, body: '@dev-spec inspect project structure' })
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, dev.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(capturedPrompt).toContain('ProjectSpec:')
      expect(capturedPrompt).toContain('# Project Specification: Demo App')

      const ctxRes = await engine.executeToolCall(dev.id, 'tb_context', {})
      expect(ctxRes.ok).toBe(true)
      if (!ctxRes.ok) throw new Error('expected ok')
      const ctxVal = ctxRes.value as { projectSpec: { path: string; content: string } }
      expect(ctxVal.projectSpec.path).toBe('.team-buddy/PROJECT.md')
      expect(ctxVal.projectSpec.content).toContain('docs/prd/')

      // 3. Adding a new folder and calling scanProjectSpec regenerates draft without mutating disk until saved
      await mkdir(join(wsDir, 'analytics'), { recursive: true })
      await writeFile(join(wsDir, 'analytics', 'q1.md'), '# Q1\n', 'utf8')
      const rescanned = await engine.scanProjectSpec(team.id, false)
      expect(rescanned.content).toContain('analytics/')
      expect(rescanned.content).toContain('q1.md')
      expect(rescanned.summary.dirCount).toBeGreaterThanOrEqual(4)
      expect(await readFile(join(wsDir, '.team-buddy', 'PROJECT.md'), 'utf8')).not.toContain('analytics/')

      // 4. Saving edited spec writes `.team-buddy/PROJECT.md` and reflects in snapshot
      await engine.saveProjectSpec(team.id, `${rescanned.content}\n## Extra Rule\n- Put quarterly data in analytics/\n`)
      const snap2 = await engine.getSnapshot(team.id)
      expect(snap2.projectSpecContent).toContain('Put quarterly data in analytics/')
    } finally {
      await engine.stop()
    }
  })

  it('resolveCodexExecutable bypasses Windows npm codex.cmd shim and formatCodexProbeError explains timeouts', () => {
    const npmDir = 'C:\\Users\\demo\\AppData\\Roaming\\npm'
    const cmdPath = join(npmDir, 'codex.cmd')
    const nativeX64 = join(
      npmDir,
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'bin',
      'codex.exe',
    )
    const existing = new Set([cmdPath.toLowerCase(), nativeX64.toLowerCase()])

    const resolvedFromPath = resolveCodexExecutable('codex', {
      platform: 'win32',
      arch: 'x64',
      env: { PATH: `D:\\DeepSeekHarness\\resources\\runtime\\bin;${npmDir}` },
      fileExists: p => existing.has(p.toLowerCase()),
    })
    expect(resolvedFromPath).toEqual({
      command: nativeX64,
      useShell: false,
      resolvedNative: true,
    })

    const resolvedFromExplicitCmd = resolveCodexExecutable(cmdPath, {
      platform: 'win32',
      arch: 'x64',
      env: {},
      fileExists: p => existing.has(p.toLowerCase()),
    })
    expect(resolvedFromExplicitCmd).toEqual({
      command: nativeX64,
      useShell: false,
      resolvedNative: true,
    })

    const fallbackWin = resolveCodexExecutable('codex', {
      platform: 'win32',
      arch: 'x64',
      env: { PATH: npmDir },
      fileExists: () => false,
    })
    expect(fallbackWin).toEqual({
      command: 'codex',
      useShell: true,
      resolvedNative: false,
    })

    const posix = resolveCodexExecutable('codex', { platform: 'linux', arch: 'x64' })
    expect(posix).toEqual({
      command: 'codex',
      useShell: false,
      resolvedNative: false,
    })

    const timeoutErr = Object.assign(new Error('Command failed: codex --version\n'), {
      killed: true,
      signal: 'SIGTERM',
      code: null,
      stderr: '',
    })
    const formatted = formatCodexProbeError(timeoutErr, 20_000)
    expect(formatted).toContain('timed out after 20000ms (SIGTERM)')
    expect(formatted).toContain('Command failed: codex --version')
  })

  it('preserves binding across archive/rebuild, recovers cold-start memory via handover, exposes tb_memory_* and event-driven tb_team_summary, and defaults idleDisposeMs to 30m', async () => {
    const dataDir = await makeTempDir('tb-memory-data-')
    const wsDir = await makeTempDir('tb-memory-ws-')
    await writeFile(join(wsDir, 'README.md'), '# Memory Test Repo\n', 'utf8')

    let nextStartMode: 'auto' | 'force_fallback_fresh' = 'auto'
    const startCalls: Array<{ memberId: string; resumeBinding?: unknown; origin: string }> = []
    const deliveredPrompts: Array<{ memberId: string; prompt: string }> = []

    const adapterQueues = new Map<string, AsyncEventQueue<RuntimeEvent>>()
    const smartAdapter: RuntimeAdapter = {
      kind: 'codex',
      async probe() {
        return { runtime: 'codex', available: true, version: 'fake', authenticated: true, capabilities: [], checkedAt: new Date().toISOString() }
      },
      async materialize(req) {
        return { runtime: 'codex', packHash: req.role.packHash, runtimeDir: req.runtimeDir, configPreview: 'ok', managedWorktreePaths: [], metadata: {} }
      },
      async start(req) {
        const id = `smart-${req.member.id}-${startCalls.length + 1}`
        const queue = new AsyncEventQueue<RuntimeEvent>()
        adapterQueues.set(id, queue)
        let origin: 'resumed' | 'fresh' | 'fallback_fresh'
        let threadId: string
        if (req.resumeBinding?.threadId && nextStartMode !== 'force_fallback_fresh') {
          origin = 'resumed'
          threadId = req.resumeBinding.threadId
        } else if (req.resumeBinding?.threadId && nextStartMode === 'force_fallback_fresh') {
          origin = 'fallback_fresh'
          threadId = `th-fallback-${startCalls.length + 1}`
        } else {
          origin = 'fresh'
          threadId = `th-initial-${req.member.id}`
        }
        startCalls.push({ memberId: req.member.id, resumeBinding: req.resumeBinding, origin })
        return {
          id,
          runtime: 'codex',
          memberId: req.member.id,
          binding: { runtime: 'codex', threadId },
          sessionOrigin: origin,
        }
      },
      async deliver(session, batch, mode) {
        deliveredPrompts.push({ memberId: session.memberId, prompt: batch.prompt })
        const queue = adapterQueues.get(session.id)!
        queue.push({ type: 'message.final', text: 'ack' })
        return { deliveryId: batch.deliveryId, accepted: true, mode }
      },
      async cancel() {},
      async dispose(session) {
        adapterQueues.get(session.id)?.close()
        adapterQueues.delete(session.id)
      },
      events(session) {
        return adapterQueues.get(session.id)!
      },
      snapshot(session) {
        return {
          runtime: 'codex',
          sessionId: session.id,
          state: 'idle',
          binding: session.binding,
          startedAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
        }
      },
    }

    const engine = new TeamBuddyEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: smartAdapter, codex: smartAdapter, antigravity: smartAdapter },
    })
    await engine.start()

    try {
      const team = await engine.initTeam({ workspaceId: 'ws-mem', name: 'Memory Team', workspacePath: wsDir })
      expect(engine.store.getSettings(team.id).idleDisposeMs).toBe(30 * 60 * 1000)

      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev1' })
      const pm = await engine.addMember({ teamId: team.id, roleId: 'software-product-manager', runtime: 'codex', handle: 'pm1' })

      const waitRuns = async (memberId: string, expectedCount: number) => {
        for (let i = 0; i < 80; i++) {
          const runs = engine.store.listRuns(team.id, memberId)
          if (runs.length >= expectedCount && runs.every(r => r.status === 'completed')) return
          await new Promise(r => setTimeout(r, 25))
        }
        throw new Error(`Timed out waiting for ${expectedCount} runs for ${memberId}`)
      }

      // 1. Initial wake establishes binding; brand-new member has no prior handover noise
      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 start implementing auth service' })
      await waitRuns(dev.id, 1)
      expect(deliveredPrompts[0]?.prompt).not.toContain('MemberHandover')
      const boundAfterFirst = engine.store.getMember(dev.id)
      expect(boundAfterFirst?.binding?.threadId).toBe(`th-initial-${dev.id}`)

      // 2. Member writes own task memory (`memory.md` + `notes/auth.md`) via tb_memory_write & reads via tb_memory_read
      const writeIdx = await engine.executeToolCall(dev.id, 'tb_memory_write', {
        requestId: 'mem-1',
        content: '# Dev Memory\n- Auth service uses JWT RS256\n- Next: add refresh endpoint',
      })
      expect(writeIdx.ok).toBe(true)
      const dupWrite = await engine.executeToolCall(dev.id, 'tb_memory_write', {
        requestId: 'mem-1',
        mode: 'append',
        content: 'should not double-append',
      })
      expect(dupWrite.ok).toBe(true)
      if (dupWrite.ok) expect((dupWrite.value as { committed: boolean }).committed).toBe(false)

      const writeNote = await engine.executeToolCall(dev.id, 'tb_memory_write', {
        requestId: 'mem-note-1',
        note: 'auth-flow',
        content: 'Detailed token rotation notes.',
      })
      expect(writeNote.ok).toBe(true)

      const tooLarge = await engine.executeToolCall(dev.id, 'tb_memory_write', {
        requestId: 'mem-too-big',
        content: 'x'.repeat(9 * 1024),
      })
      expect(tooLarge.ok).toBe(false)
      if (!tooLarge.ok) expect(tooLarge.error.code).toBe('memory/too-large')

      const readIdx = await engine.executeToolCall(dev.id, 'tb_memory_read', {})
      expect(readIdx.ok).toBe(true)
      if (readIdx.ok) {
        const val = readIdx.value as { content: string; notes: string[] }
        expect(val.content).toContain('Auth service uses JWT RS256')
        expect(val.notes).toContain('auth-flow')
      }

      // 3. PM completes a task & hands off -> triggers event-driven team rolling summary (stored at team level, NOT in dev1 memory)
      const pmTask = await engine.createTask({
        teamId: team.id,
        title: 'Write PRD for Auth',
        description: 'Define auth scope',
        acceptance: 'PRD approved',
        stage: 'prd',
        ownerMemberId: pm.id,
        reviewerMemberId: 'human',
      })
      await engine.executeToolCall(pm.id, 'tb_task_update', {
        requestId: 'pm-submit-1',
        taskId: pmTask.id,
        action: 'submit',
        artifacts: ['docs/prd-auth.md'],
        note: 'PRD ready for confirmation',
      })
      await engine.reviewTask({
        teamId: team.id,
        taskId: pmTask.id,
        approved: true,
        reviewerActor: 'human',
        note: 'Looks great',
      })

      // Dev queries team rolling summary via tb_team_summary (filtered & unfiltered)
      const summaryAll = await engine.executeToolCall(dev.id, 'tb_team_summary', { limit: 10 })
      expect(summaryAll.ok).toBe(true)
      if (summaryAll.ok) {
        const val = summaryAll.value as { entries: Array<{ kind: string; actorHandle: string; title: string }> }
        expect(val.entries.some(e => e.kind === 'task_submitted' && e.actorHandle === 'pm1')).toBe(true)
        expect(val.entries.some(e => e.kind === 'task_reviewed' && e.actorHandle === 'human')).toBe(true)
      }
      const summaryByPm = await engine.executeToolCall(dev.id, 'tb_team_summary', { memberHandle: 'pm1', stage: 'prd' })
      expect(summaryByPm.ok).toBe(true)
      if (summaryByPm.ok) {
        const val = summaryByPm.value as { entries: Array<{ actorHandle: string }> }
        expect(val.entries.length).toBeGreaterThanOrEqual(1)
        expect(val.entries.every(e => e.actorHandle === 'pm1')).toBe(true)
      }
      const diskSummary = await readFile(join(wsDir, '.team-buddy', 'SUMMARY.md'), 'utf8')
      expect(diskSummary).toContain('Write PRD for Auth')

      // 4. Archive dev1 -> rebuildMemberSession MUST preserve binding -> next wake resumes natively WITHOUT handover noise
      await engine.setMemberState({ teamId: team.id, memberId: dev.id, state: 'archived' })
      const rebuilt = await engine.rebuildMemberSession(team.id, dev.id)
      expect(rebuilt.state).toBe('idle')
      expect(rebuilt.binding?.threadId).toBe(`th-initial-${dev.id}`)

      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 continue after archive rebuild' })
      await waitRuns(dev.id, 2)
      expect(startCalls[startCalls.length - 1]?.origin).toBe('resumed')
      expect((startCalls[startCalls.length - 1]?.resumeBinding as { threadId?: string })?.threadId).toBe(`th-initial-${dev.id}`)
      expect(deliveredPrompts[deliveredPrompts.length - 1]?.prompt).not.toContain('MemberHandover')

      // 5. Simulate resume failure fallback (`fallback_fresh`) -> Host MUST inject MemberHandover with dev1's own memory/tasks/exchanges (NOT pm1's unrelated task)
      const devTask = await engine.createTask({
        teamId: team.id,
        title: 'Build JWT Refresh Endpoint',
        description: 'Implement /auth/refresh',
        acceptance: 'Tests pass',
        stage: 'dev',
        ownerMemberId: dev.id,
      })
      await engine.disposeMemberSession(dev.id)
      nextStartMode = 'force_fallback_fresh'

      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 resume after unexpected disconnect' })
      await waitRuns(dev.id, 3)
      const fallbackPrompt = deliveredPrompts[deliveredPrompts.length - 1]!.prompt
      expect(startCalls[startCalls.length - 1]?.origin).toBe('fallback_fresh')
      expect(fallbackPrompt).toContain('MemberHandover')
      expect(fallbackPrompt).toContain('Auth service uses JWT RS256')
      expect(fallbackPrompt).toContain('auth-flow')
      expect(fallbackPrompt).toContain(devTask.title)
      expect(fallbackPrompt).toContain('start implementing auth service')
      // Ensure PM's task is NOT injected into dev1's personal MemberHandover section
      const handoverSlice = fallbackPrompt.slice(
        fallbackPrompt.indexOf('MemberHandover'),
        fallbackPrompt.indexOf('Teammates:'),
      )
      expect(handoverSlice).not.toContain('Write PRD for Auth')

      // 6. Second turn in the SAME live session must NOT repeat MemberHandover
      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 follow-up turn in same session' })
      await waitRuns(dev.id, 4)
      expect(deliveredPrompts[deliveredPrompts.length - 1]?.prompt).not.toContain('MemberHandover')
    } finally {
      await engine.stop()
    }
  })
})
