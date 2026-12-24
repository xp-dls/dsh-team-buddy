import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DSH_CONFLICTING_TEAM_TOOLS,
  TC_TOOL_NAMES,
  type LoadedRolePack,
  type Member,
  type MemberState,
  type RuntimeEvent,
  type RuntimeProbeResult,
  type Task,
  type Team,
  type Thread,
} from '@magic-agents/dsh-team-craft/shared'
import {
  AsyncEventQueue,
  type BridgeConnectionSpec,
  type DeliveryBatch,
  type DeliveryReceipt,
  type MaterializedRuntime,
  type MaterializeRequest,
  type RuntimeAdapter,
  type RuntimeSession,
  type RuntimeSnapshot,
  type StartRequest,
} from '@magic-agents/dsh-team-craft/adapters/contract'
import {
  buildDshMemberPreset,
  computeDshAllowedTools,
  DshRuntimeAdapter,
  isDshToolAllowedByGuard,
} from '@magic-agents/dsh-team-craft/adapters/dsh'
import {
  buildCodexCliOverrides,
  buildCodexMcpServersMap,
  CodexRuntimeAdapter,
  evaluateCodexServerApproval,
  formatCodexProbeError,
  parseCodexModelListResponse,
  resolveCodexExecutable,
} from '@magic-agents/dsh-team-craft/adapters/codex'
import {
  AntigravityRuntimeAdapter,
  isDestructiveShellCommand,
  isPermissionAutoAllowedByRole,
  parseAntigravityAcpModelsResult,
  parseAntigravityModelsOutput,
  pickAcpPermissionOptionId,
  renderAntigravityAgentMd,
  resolveAntigravityModelId,
} from '@magic-agents/dsh-team-craft/adapters/antigravity'
import {
  buildClaudeMcpConfig,
  buildClaudeSpawnArgs,
  ClaudeRuntimeAdapter,
  evaluateClaudeToolPermission,
  parseClaudeAuthStatusOutput,
  parseClaudeInitializeModels,
  parseClaudeVersionOutput,
} from '@magic-agents/dsh-team-craft/adapters/claude'
import {
  buildQoderAcpMcpServers,
  buildQoderSpawnArgs,
  isQoderDestructiveShellCommand,
  isQoderPermissionAutoAllowed,
  mapQoderPermissionModeToAcpModeId,
  parseQoderAcpModelsResult,
  parseQoderListModelsOutput,
  parseQoderStatusOutput,
  parseQoderVersionOutput,
  QODER_CN_DEFAULT_MODELS,
  QoderRuntimeAdapter,
  resolveQoderPermissionMode,
} from '@magic-agents/dsh-team-craft/adapters/qoder'
import { TeamBridgeMcpServer } from '@magic-agents/dsh-team-craft/bridge'
import {
  RolePackStore,
  TeamBridgeServer,
  TeamCraftEngine,
  buildDynamicDeliveryPrompt,
  extractMentions,
  planMemberDeliveryBuckets,
  type TeammateRosterEntry,
} from '@magic-agents/dsh-team-craft/host'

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
    expect(allowed).toContain('tc_post')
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
    expect(pluginNames).toContain('@magic-agents/dsh-team-craft/tools')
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
        allowedTools: [...TC_TOOL_NAMES],
      },
    )
    const args = buildCodexCliOverrides(servers)
    expect(args.join(' ')).toContain('mcp_servers.team.command=')
    expect(args.join(' ')).toContain('mcp_servers.team.env.TC_BRIDGE_TOKEN="secret-session-token"')
    expect(args.join(' ')).toContain('mcp_servers.github.command="npx"')
  })

  it('Codex adapter materializes role-specific skills into managed worktree .agents/skills and indexes them in developerInstructions', async () => {
    const runtimeDir = await makeTempDir('tc-codex-rt-')
    const wsDir = await makeTempDir('tc-codex-ws-')
    const rolesRoot = await makeTempDir('tc-codex-roles-')
    const roleDir = join(rolesRoot, 'software-architect')
    const skillDir = join(roleDir, 'skills', 'arch-guide')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(roleDir, 'role.yaml'),
      `apiVersion: team-craft/v1
kind: Role
id: software-architect
name: Software Architect
description: System design specialist
charter: ./AGENTS.md
runtime:
  default: codex
  allowed: [dsh, codex, antigravity, claude, qoder]
capabilities:
  fs: write
  shell: readonly
  network: true
  mcp: [team]
skills:
  roots: [./skills]
  inheritWorkspaceSkills: true
workspace:
  mode: shared
  branchPrefix: tc/
  cleanup: keep
budget:
  maxTurnsPerRun: 20
  maxTokensPerDay: 1000000
`,
      'utf8',
    )
    await writeFile(join(roleDir, 'AGENTS.md'), '# Software Architect\n', 'utf8')
    await writeFile(join(roleDir, 'mcp.json'), '{"mcpServers":{}}\n', 'utf8')
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: arch-guide\ndescription: Architecture review guide\n---\n# Architecture Guide\n',
      'utf8',
    )
    const store = new RolePackStore(rolesRoot)
    const architect = (await store.listEffectiveRoles()).find(r => r.id === 'software-architect') as LoadedRolePack

    const adapter = new CodexRuntimeAdapter()
    const mat = await adapter.materialize({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member:codex1',
        teamId: 'team-1',
        roleId: 'software-architect',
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

    expect(mat.managedWorktreePaths).toEqual(['.agents/skills/tc-member-codex1-arch-guide/'])
    const materializedSkillFile = join(wsDir, '.agents', 'skills', 'tc-member-codex1-arch-guide', 'SKILL.md')
    expect((await readFile(materializedSkillFile, 'utf8')).length).toBeGreaterThan(0)
    expect(String(mat.metadata.stableInstructions)).toContain('# Role-Specific Skills')
    expect(String(mat.metadata.stableInstructions)).toContain('arch-guide')
    expect(String(mat.metadata.stableInstructions)).toContain(materializedSkillFile)
  })

  it('Antigravity adapter materializes zero-pollution external runtime dir by default', async () => {
    const runtimeDir = await makeTempDir('tc-agy-rt-')
    const wsDir = await makeTempDir('tc-agy-ws-')
    const store = new RolePackStore(resolve(import.meta.dirname, '..', 'roles'))
    const pm = (await store.listEffectiveRoles()).find(r => r.id === 'product-pm-expert') as LoadedRolePack

    const adapter = new AntigravityRuntimeAdapter({ writeIntoWorktree: false })
    const mat = await adapter.materialize({
      team: { id: 'team-1', workspaceId: 'ws-1', name: 'T', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member:res',
        teamId: 'team-1',
        roleId: 'product-pm-expert',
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
    expect(mat.configPreview).toContain('name: tc-member-res')
  })

  it('Session-scoped Bridge token survives across multiple runs and fails immediately upon revocation', async () => {
    let activeRun = true
    const server = new TeamBridgeServer({
      dispatch: async ({ toolName, args }) => ({ ok: true, value: { echoed: toolName, args } }),
      canMemberExecute: (_memberId, toolName) =>
        toolName === 'tc_post' && !activeRun ? { allowed: false, reason: 'No active run' } : { allowed: true },
    })
    const endpoint = await server.start()
    try {
      const token = server.issueSessionToken({
        teamId: 'team-1',
        memberId: 'member-1',
        runtimeSessionId: 'rs-1',
        allowedTools: ['tc_context', 'tc_post'],
      })

      const mcp = new TeamBridgeMcpServer({
        endpoint,
        memberId: 'member-1',
        token,
        allowedTools: ['tc_context', 'tc_post'],
      })

      // Run #1 succeeds
      const run1 = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'tc_post', arguments: { requestId: 'req-1', body: 'Hello from run 1' } },
      })) as { result: { isError: boolean } }
      expect(run1.result.isError).toBe(false)

      // Between runs: write blocked, read still allowed, token NOT destroyed
      activeRun = false
      const between = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tc_post', arguments: { requestId: 'req-2', body: 'Should fail' } },
      })) as { result: { isError: boolean } }
      expect(between.result.isError).toBe(true)

      // Run #2 reuses same session token cleanly!
      activeRun = true
      const run2 = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'tc_post', arguments: { requestId: 'req-3', body: 'Hello from run 2' } },
      })) as { result: { isError: boolean } }
      expect(run2.result.isError).toBe(false)

      // After dispose/revocation, token immediately fails with 401
      server.revokeSessionToken(token)
      const afterRevoke = (await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'tc_context', arguments: {} },
      })) as { result: { isError: boolean } }
      expect(afterRevoke.result.isError).toBe(true)
    } finally {
      await server.stop()
    }
  })

  it('TeamCraftEngine keeps plain finalOutput in private run logs without auto-broadcasting to Main stream', async () => {
    const dataDir = await makeTempDir('tc-engine-data-')
    const wsDir = await makeTempDir('tc-engine-ws-')
    let engine!: TeamCraftEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, _batch, queue) => {
      // Agent explicitly posts one message via tc_post, then emits a separate plain finalOutput
      await engine.executeToolCall(session.memberId, 'tc_post', {
        requestId: 'agent-post-1',
        body: 'Implemented the fix cleanly.',
      })
      queue.push({ type: 'usage', inputTokens: 120, outputTokens: 80 })
      queue.push({ type: 'message.final', text: 'Internal summary: I already called tc_post.' })
    })

    engine = new TeamCraftEngine({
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
      // Exactly 2 messages: Human prompt + explicit tc_post (finalOutput is NOT auto-broadcast!)
      expect(snap.messages.length).toBe(2)
      expect(snap.messages[1]?.body).toBe('Implemented the fix cleanly.')
      expect(snap.runs[0]?.finalOutput).toBe('Internal summary: I already called tc_post.')
      expect(snap.runs[0]?.postedMessageIds.length).toBe(1)
      expect(snap.members[0]?.todayTokens).toBe(200)
      expect(snap.members[0]?.totalTokens).toBe(200)
      expect(snap.tokenUsage).toEqual({ todayTokens: 200, totalTokens: 200 })
    } finally {
      await engine.stop()
    }
  })

  it('rebuilds archived members back to idle, edits role metadata with locked id, and guards role archive/delete', async () => {
    const dataDir = await makeTempDir('tc-lifecycle-data-')
    const wsDir = await makeTempDir('tc-lifecycle-ws-')
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'ok' })
    })

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-life', name: 'Lifecycle', workspacePath: wsDir })

      // 1. Create a project RolePack
      const baseYaml = (name: string) => `apiVersion: team-craft/v1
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
  branchPrefix: tc/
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

    const dataDir = await makeTempDir('tc-multi-data-')
    const wsDir = await makeTempDir('tc-multi-ws-')
    let engine!: TeamCraftEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, _batch, queue) => {
      await engine.executeToolCall(session.memberId, 'tc_handoff', {
        requestId: 'handoff-human-1',
        toHandle: '用户',
        summary: 'Confirm database migration plan before rollout',
      })
      queue.push({ type: 'message.final', text: 'handed off to human' })
    })

    engine = new TeamCraftEngine({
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
      const wsDir2 = await makeTempDir('tc-multi-ws2-')
      const globalMember = await engine.addMember({
        teamId: team.id,
        memberScope: 'global',
        roleId: 'software-architect',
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
      expect((await stat(join(wsDir2, '.team-craft', 'team-craft.sqlite'))).isFile()).toBe(true)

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
    const dataDir = await makeTempDir('tc-wt-rec-data-')
    const repoDir = await makeTempDir('tc-wt-rec-repo-')
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir })
    await writeFile(join(repoDir, 'README.md'), '# Repo\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repoDir })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir })

    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'done' })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-wt-rec', name: 'Git Repo', workspacePath: repoDir })
      const coder = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'coder' })

      expect(coder.worktree?.path).toBe(join(resolve(repoDir), '.team-craft', 'worktrees', coder.id))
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
    const dataDir = await makeTempDir('tc-rwlock-data-')
    const nonGitDir = await makeTempDir('tc-rwlock-nongit-')
    const gitRepoDir = await makeTempDir('tc-rwlock-git-')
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

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      // 1. Non-git directory in explicit `serialized` mode: two writable members must run serially (no concurrent writes to same dir)
      const nonGitTeam = await engine.initTeam({ workspaceId: 'ws-ng', name: 'NonGit Docs', workspacePath: nonGitDir })
      await engine.updateSettings(nonGitTeam.id, { sharedDirLockMode: 'serialized' })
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
        roleYamlText: `apiVersion: team-craft/v1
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
  branchPrefix: tc/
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

  it('injects concise teammate capability roster into delivery prompts and tc_context, marks paused as cannot be woken, and hides archived members', async () => {
    const dataDir = await makeTempDir('tc-roster-data-')
    const wsDir = await makeTempDir('tc-roster-ws-')
    let capturedPrompt = ''
    let capturedContext: Record<string, unknown> | undefined
    let engine!: TeamCraftEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      capturedPrompt = batch.prompt
      const ctxRes = await engine.executeToolCall(session.memberId, 'tc_context', {})
      if (ctxRes.ok) {
        capturedContext = ctxRes.value as Record<string, unknown>
      }
      queue.push({ type: 'message.final', text: 'Reviewed roster.' })
    })

    engine = new TeamCraftEngine({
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
        roleYamlText: `apiVersion: team-craft/v1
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
  branchPrefix: tc/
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

      // 2. tc_context structured checks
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
      expect(compactPrompt).toContain('(...and 6 more teammates; call tc_context for the full roster)')
      expect(compactPrompt).toContain('skills: s1, s2, s3, s4, s5 (+2)')
      expect(compactPrompt).not.toContain('X'.repeat(120))
    } finally {
      await engine.stop()
    }
  })

  it('supports Option C workflow playbook, Human Gate criteria, tc_task_create dependencies, Git commit handoff gate, review_merge tasks, and loop guardrails', async () => {
    const dataDir = await makeTempDir('tc-wf-data-')
    const gitRepoDir = await makeTempDir('tc-wf-repo-')
    await writeFile(join(gitRepoDir, 'README.md'), '# Software Repo\n', 'utf8')
    execFileSync('git', ['init'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'team@example.com'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Team Craft'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir, windowsHide: true })

    let capturedPrompt = ''
    let engine!: TeamCraftEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, batch, queue) => {
      capturedPrompt = batch.prompt
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    engine = new TeamCraftEngine({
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

      // Workflow file persisted under <project>/.team-craft/WORKFLOW.md
      const savedWorkflowFile = await readFile(join(gitRepoDir, '.team-craft', 'WORKFLOW.md'), 'utf8')
      expect(savedWorkflowFile).toContain('Software Delivery Collaboration Playbook')

      const pm = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'pm-1' })
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-1' })
      const qa = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'qa-1' })

      // 1. Trigger pm-1 -> verify Workflow + HumanGate injected into dynamic prompt and tc_context
      await engine.postHumanMessage({ teamId: team.id, body: '@pm-1 start feature delivery' })
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, pm.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(capturedPrompt).toContain('Workflow:')
      expect(capturedPrompt).toContain('Template: software-delivery')
      expect(capturedPrompt).toContain('Always request @human confirmation before database schema changes or final merge.')

      const ctxRes = await engine.executeToolCall(pm.id, 'tc_context', {})
      expect(ctxRes.ok).toBe(true)
      if (!ctxRes.ok) throw new Error('expected ok')
      const ctxVal = ctxRes.value as { workflow: { template: string; humanGateMode: string; humanGateDescription: string; content: string } }
      expect(ctxVal.workflow.template).toBe('software-delivery')
      expect(ctxVal.workflow.humanGateMode).toBe('custom')
      expect(ctxVal.workflow.content).toContain('Software Delivery Collaboration Playbook')

      // 2. tc_task_create with dependsOn & tc_task_claim dependency enforcement
      const t1Res = await engine.executeToolCall(pm.id, 'tc_task_create', {
        requestId: 'tc-1',
        title: 'Write PRD',
        stage: 'prd',
        artifacts: ['docs/prd.md'],
      })
      expect(t1Res.ok).toBe(true)
      if (!t1Res.ok) throw new Error('expected ok')
      const t1Id = (t1Res.value as { task: { id: string } }).task.id

      const t2Res = await engine.executeToolCall(pm.id, 'tc_task_create', {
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
      const blockedClaim = await engine.executeToolCall(dev.id, 'tc_task_claim', { requestId: 'claim-blocked', taskId: t2Id })
      expect(blockedClaim.ok).toBe(false)
      if (blockedClaim.ok) throw new Error('expected err')
      expect(blockedClaim.error.code).toBe('task/dependencies-unmet')

      // 3. Git Worktree Commit Gate + dedicated review_merge task via tc_handoff
      const pmWt = pm.worktree!.path
      await writeFile(join(pmWt, 'prd.md'), '# PRD v1\n', 'utf8')

      // Uncommitted file in worktree MUST block tc_handoff and tc_task_update(submit)
      const dirtyHandoff = await engine.executeToolCall(pm.id, 'tc_handoff', {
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

      // After git commit in pm's worktree, tc_handoff succeeds, auto-attaches commitSha, and creates review_merge task
      execFileSync('git', ['add', 'prd.md'], { cwd: pmWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'docs: add prd'], { cwd: pmWt, windowsHide: true })
      const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: pmWt, windowsHide: true }).toString('utf8').trim()

      const cleanHandoff = await engine.executeToolCall(pm.id, 'tc_handoff', {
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
      const selfApprove = await engine.executeToolCall(pm.id, 'tc_task_update', {
        requestId: 'self-app',
        taskId: reviewTask.id,
        action: 'approve',
      })
      expect(selfApprove.ok).toBe(false)
      if (selfApprove.ok) throw new Error('expected err')
      expect(selfApprove.error.code).toBe('task/self-review-forbidden')

      // 4. Max Rejection Guardrail (maxTaskRejections = 2): 2nd rejection auto-blocks & escalates to @human
      const rej1 = await engine.executeToolCall(qa.id, 'tc_task_update', {
        requestId: 'rej-1',
        taskId: reviewTask.id,
        action: 'request_changes',
        note: 'Missing edge cases',
      })
      expect(rej1.ok).toBe(true)
      expect(engine.store.getTask(reviewTask.id)?.status).toBe('in_progress')
      expect(engine.store.getTask(reviewTask.id)?.rejectionCount).toBe(1)

      const rej2 = await engine.executeToolCall(qa.id, 'tc_task_update', {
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
      const okClaim = await engine.executeToolCall(dev.id, 'tc_task_claim', { requestId: 'claim-ok', taskId: t2Id })
      expect(okClaim.ok).toBe(true)
      expect(engine.store.getTask(t2Id)?.status).toBe('in_progress')

      // 5. Auto-Handoff Hop Guardrail (maxAutoHandoffHops = 2): 3rd consecutive agent wakeup pauses and alerts @human
      // Note: human reviewTask above reset hops to 0.
      const hop1 = await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'hop-1', body: '@dev-1 step 1' })
      const hop2 = await engine.executeToolCall(dev.id, 'tc_post', { requestId: 'hop-2', body: '@qa-1 step 2' })
      const hop3 = await engine.executeToolCall(qa.id, 'tc_post', { requestId: 'hop-3', body: '@pm-1 step 3' })
      expect(hop1.ok).toBe(true)
      expect(hop2.ok).toBe(true)
      expect(hop3.ok).toBe(true)
      if (!hop3.ok) throw new Error('expected ok')
      expect((hop3.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBe(true)

      const mainMsgs = engine.store.listMessages(team.id, engine.store.getMainThread(team.id)!.id)
      expect(mainMsgs.some(m => m.body.includes('Auto-handoff guardrail reached (2/2'))).toBe(true)

      // Human reply resets hop counter
      await engine.postHumanMessage({ teamId: team.id, body: '@pm-1 continue please' })
      const hopAfterReset = await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'hop-reset-1', body: '@dev-1 resumed' })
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

      const wsDir2 = await makeTempDir('tc-wf-proj2-')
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
    const dataDir = await makeTempDir('tc-merge-data-')
    const gitRepoDir = await makeTempDir('tc-merge-repo-')
    await writeFile(join(gitRepoDir, 'README.md'), 'line-1\n', 'utf8')
    execFileSync('git', ['init'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'team@example.com'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Team Craft'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir, windowsHide: true })

    const deliveredPromptsByMember = new Map<string, string[]>()
    let engine!: TeamCraftEngine

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      const list = deliveredPromptsByMember.get(session.memberId) ?? []
      list.push(batch.prompt)
      deliveredPromptsByMember.set(session.memberId, list)
      queue.push({ type: 'message.final', text: 'Ack.' })
    })

    engine = new TeamCraftEngine({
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

      const ho = await engine.executeToolCall(dev.id, 'tc_handoff', {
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

      // 2. qa-1 approves via tc_task_update -> Main stream receives approval notice & dev-1 is automatically woken up!
      // Main workspace still does NOT have spec.md yet (Option C: intermediate reviews stay off main branch)
      const approveRes = await engine.executeToolCall(qa.id, 'tc_task_update', {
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

      // 4. Human one-click Approve & Merge to Main (reviewTask with mergeToMain: true) merges without waking owner by default;
      //    explicit wakeOwner: true still wakes owner on demand.
      await writeFile(join(devWt, 'feature.txt'), 'v1 feature\n', 'utf8')
      execFileSync('git', ['add', 'feature.txt'], { cwd: devWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'feat: add feature'], { cwd: devWt, windowsHide: true })
      const hoHuman = await engine.executeToolCall(dev.id, 'tc_handoff', {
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

      await new Promise(r => setTimeout(r, 150))
      expect(deliveredPromptsByMember.get(dev.id)?.length ?? 0).toBe(prevDevWakeCount)
      const mainMsgsAfterApprove = engine.store.listMessages(team.id, engine.store.getMainThread(team.id)!.id)
      expect(
        mainMsgsAfterApprove.some(
          m => m.taskId === finalTaskId && m.body.includes('Merged into main branch') && m.body.includes('task is closed'),
        ),
      ).toBe(true)

      // Explicit wakeOwner: true opts into waking the original owner
      const hoWakeOptIn = await engine.executeToolCall(dev.id, 'tc_handoff', {
        requestId: 'ho-human-wake-optin',
        toHandle: 'human',
        summary: 'Follow-up check requiring owner wake',
      })
      expect(hoWakeOptIn.ok).toBe(true)
      const wakeTaskId = engine.store.listTasks(team.id).find(t => t.description === 'Follow-up check requiring owner wake')!.id
      await engine.reviewTask({
        teamId: team.id,
        taskId: wakeTaskId,
        approved: true,
        reviewerActor: 'human',
        note: 'Please continue next phase',
        wakeOwner: true,
      })
      for (let i = 0; i < 60; i++) {
        if ((deliveredPromptsByMember.get(dev.id)?.length ?? 0) > prevDevWakeCount) break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(deliveredPromptsByMember.get(dev.id)?.length ?? 0).toBeGreaterThan(prevDevWakeCount)

      // 5. Conflict safety: conflicting edit on README.md aborts cleanly leaving main workspace unpolluted
      await writeFile(join(gitRepoDir, 'README.md'), 'main-conflict-line\n', 'utf8')
      execFileSync('git', ['add', 'README.md'], { cwd: gitRepoDir, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'main: update readme'], { cwd: gitRepoDir, windowsHide: true })

      await writeFile(join(devWt, 'README.md'), 'dev-conflict-line\n', 'utf8')
      execFileSync('git', ['add', 'README.md'], { cwd: devWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'dev: conflicting readme'], { cwd: devWt, windowsHide: true })

      const hoConflict = await engine.executeToolCall(dev.id, 'tc_handoff', {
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
      expect(await engine.worktrees.listBusinessDirtyFiles(gitRepoDir, ['.team-craft/'])).toEqual([])
      expect((await readFile(join(gitRepoDir, 'README.md'), 'utf8')).trim()).toBe('main-conflict-line')
    } finally {
      await engine.stop()
    }
  })

  it('auto-scans workspace into .team-craft/PROJECT.md on initTeam, injects ProjectSpec into prompts/tc_context, and supports manual rescan & save', async () => {
    const dataDir = await makeTempDir('tc-proj-spec-data-')
    const wsDir = await makeTempDir('tc-proj-spec-ws-')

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
    let engine!: TeamCraftEngine
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, batch, queue) => {
      capturedPrompt = batch.prompt
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-spec', name: 'Demo App', workspacePath: wsDir })

      // 1. initTeam auto-scanned existing directories & package.json into `.team-craft/PROJECT.md`
      const diskSpec = await readFile(join(wsDir, '.team-craft', 'PROJECT.md'), 'utf8')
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

      // 2. Waking a member injects `ProjectSpec:` into its dynamic prompt and `tc_context` returns `projectSpec`
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-spec' })
      await engine.postHumanMessage({ teamId: team.id, body: '@dev-spec inspect project structure' })
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, dev.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(capturedPrompt).toContain('ProjectSpec:')
      expect(capturedPrompt).toContain('# Project Specification: Demo App')

      const ctxRes = await engine.executeToolCall(dev.id, 'tc_context', {})
      expect(ctxRes.ok).toBe(true)
      if (!ctxRes.ok) throw new Error('expected ok')
      const ctxVal = ctxRes.value as { projectSpec: { path: string; content: string } }
      expect(ctxVal.projectSpec.path).toBe('.team-craft/PROJECT.md')
      expect(ctxVal.projectSpec.content).toContain('docs/prd/')

      // 3. Adding a new folder and calling scanProjectSpec regenerates draft without mutating disk until saved
      await mkdir(join(wsDir, 'analytics'), { recursive: true })
      await writeFile(join(wsDir, 'analytics', 'q1.md'), '# Q1\n', 'utf8')
      const rescanned = await engine.scanProjectSpec(team.id, false)
      expect(rescanned.content).toContain('analytics/')
      expect(rescanned.content).toContain('q1.md')
      expect(rescanned.summary.dirCount).toBeGreaterThanOrEqual(4)
      expect(await readFile(join(wsDir, '.team-craft', 'PROJECT.md'), 'utf8')).not.toContain('analytics/')

      // 4. Saving edited spec writes `.team-craft/PROJECT.md` and reflects in snapshot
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

  it('preserves binding across archive/rebuild, recovers cold-start memory via handover, exposes tc_memory_* and event-driven tc_team_summary, and defaults idleDisposeMs to 30m', async () => {
    const dataDir = await makeTempDir('tc-memory-data-')
    const wsDir = await makeTempDir('tc-memory-ws-')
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

    const engine = new TeamCraftEngine({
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
      const pm = await engine.addMember({ teamId: team.id, roleId: 'product-pm-expert', runtime: 'codex', handle: 'pm1' })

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

      // 2. Member writes own task memory (`memory.md` + `notes/auth.md`) via tc_memory_write & reads via tc_memory_read
      const writeIdx = await engine.executeToolCall(dev.id, 'tc_memory_write', {
        requestId: 'mem-1',
        content: '# Dev Memory\n- Auth service uses JWT RS256\n- Next: add refresh endpoint',
      })
      expect(writeIdx.ok).toBe(true)
      const dupWrite = await engine.executeToolCall(dev.id, 'tc_memory_write', {
        requestId: 'mem-1',
        mode: 'append',
        content: 'should not double-append',
      })
      expect(dupWrite.ok).toBe(true)
      if (dupWrite.ok) expect((dupWrite.value as { committed: boolean }).committed).toBe(false)

      const writeNote = await engine.executeToolCall(dev.id, 'tc_memory_write', {
        requestId: 'mem-note-1',
        note: 'auth-flow',
        content: 'Detailed token rotation notes.',
      })
      expect(writeNote.ok).toBe(true)

      const tooLarge = await engine.executeToolCall(dev.id, 'tc_memory_write', {
        requestId: 'mem-too-big',
        content: 'x'.repeat(9 * 1024),
      })
      expect(tooLarge.ok).toBe(false)
      if (!tooLarge.ok) expect(tooLarge.error.code).toBe('memory/too-large')

      const readIdx = await engine.executeToolCall(dev.id, 'tc_memory_read', {})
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
      await engine.executeToolCall(pm.id, 'tc_task_update', {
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

      // Dev queries team rolling summary via tc_team_summary (filtered & unfiltered)
      const summaryAll = await engine.executeToolCall(dev.id, 'tc_team_summary', { limit: 10 })
      expect(summaryAll.ok).toBe(true)
      if (summaryAll.ok) {
        const val = summaryAll.value as { entries: Array<{ kind: string; actorHandle: string; title: string }> }
        expect(val.entries.some(e => e.kind === 'task_submitted' && e.actorHandle === 'pm1')).toBe(true)
        expect(val.entries.some(e => e.kind === 'task_reviewed' && e.actorHandle === 'human')).toBe(true)
      }
      const summaryByPm = await engine.executeToolCall(dev.id, 'tc_team_summary', { memberHandle: 'pm1', stage: 'prd' })
      expect(summaryByPm.ok).toBe(true)
      if (summaryByPm.ok) {
        const val = summaryByPm.value as { entries: Array<{ actorHandle: string }> }
        expect(val.entries.length).toBeGreaterThanOrEqual(1)
        expect(val.entries.every(e => e.actorHandle === 'pm1')).toBe(true)
      }
      const diskSummary = await readFile(join(wsDir, '.team-craft', 'SUMMARY.md'), 'utf8')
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

  it('smart-buckets deliveries by sender/thread/task with P0>P1>P2 priority, supports tc_queue_claim without re-delivery, rolls back claimed items on run failure, and preserves declined steer', async () => {
    // Part A: Pure planner invariants
    const mainThread = { id: 'th-main', teamId: 't1', kind: 'main' as const, title: 'Main', participants: [], closed: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    const dmThread = { id: 'th-dm', teamId: 't1', kind: 'dm' as const, title: 'dev1', participants: ['m-dev'], closed: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    const reviewTask = {
      id: 'task-rev-1001',
      teamId: 't1',
      title: 'Review Auth PR',
      description: 'Check auth',
      acceptance: 'Pass',
      kind: 'review_merge' as const,
      status: 'review' as const,
      workspaceMode: 'worktree' as const,
      threadId: 'th-main',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    const msgs = new Map([
      ['m1', { id: 'm1', teamId: 't1', threadId: 'th-main', author: 'm-pm', body: '@dev1 build feature A', mentions: ['dev1'], createdAt: '2026-01-01T00:00:01Z' }],
      ['m2', { id: 'm2', teamId: 't1', threadId: 'th-main', author: 'm-pm', body: '@dev1 also add validation to feature A', mentions: ['dev1'], createdAt: '2026-01-01T00:00:02Z' }],
      ['m3', { id: 'm3', teamId: 't1', threadId: 'th-main', author: 'm-qa', body: '@dev1 fix login bug', mentions: ['dev1'], createdAt: '2026-01-01T00:00:03Z' }],
      ['m4', { id: 'm4', teamId: 't1', threadId: 'th-main', author: 'm-rev', body: '@dev1 Task "Review Auth PR" (`task-rev-1001`) was **REQUESTED CHANGES** by @rev1.', mentions: ['dev1'], createdAt: '2026-01-01T00:00:04Z' }],
      ['m5', { id: 'm5', teamId: 't1', threadId: 'th-dm', author: 'human', body: 'Pause V1 compat first', mentions: ['dev1'], createdAt: '2026-01-01T00:00:05Z' }],
    ])
    const pending = [
      { id: 'del-aaaa1111', teamId: 't1', memberId: 'm-dev', messageIds: ['m1'], threadIds: ['th-main'], state: 'pending' as const, attempts: 0, kind: 'agent_message' as const, priority: 2 as const, sourceActor: 'm-pm', createdAt: '2026-01-01T00:00:01Z', updatedAt: '2026-01-01T00:00:01Z' },
      { id: 'del-aaaa2222', teamId: 't1', memberId: 'm-dev', messageIds: ['m2'], threadIds: ['th-main'], state: 'pending' as const, attempts: 0, kind: 'agent_message' as const, priority: 2 as const, sourceActor: 'm-pm', createdAt: '2026-01-01T00:00:02Z', updatedAt: '2026-01-01T00:00:02Z' },
      { id: 'del-bbbb1111', teamId: 't1', memberId: 'm-dev', messageIds: ['m3'], threadIds: ['th-main'], state: 'pending' as const, attempts: 0, kind: 'agent_message' as const, priority: 2 as const, sourceActor: 'm-qa', createdAt: '2026-01-01T00:00:03Z', updatedAt: '2026-01-01T00:00:03Z' },
      { id: 'del-cccc1111', teamId: 't1', memberId: 'm-dev', messageIds: ['m4'], threadIds: ['th-main'], state: 'pending' as const, attempts: 0, taskId: 'task-rev-1001', kind: 'review_feedback' as const, priority: 1 as const, sourceActor: 'm-rev', createdAt: '2026-01-01T00:00:04Z', updatedAt: '2026-01-01T00:00:04Z' },
      { id: 'del-dddd1111', teamId: 't1', memberId: 'm-dev', messageIds: ['m5'], threadIds: ['th-dm'], state: 'pending' as const, attempts: 0, kind: 'human_message' as const, priority: 0 as const, sourceActor: 'human', createdAt: '2026-01-01T00:00:05Z', updatedAt: '2026-01-01T00:00:05Z' },
    ]
    const plan = planMemberDeliveryBuckets({
      pendingDeliveries: pending,
      messagesById: msgs,
      threadsById: new Map<string, Thread>([[mainThread.id, mainThread], [dmThread.id, dmThread]]),
      tasksById: new Map<string, Task>([[reviewTask.id, reviewTask]]),
      authorNames: new Map([['human', 'human'], ['m-pm', 'pm1'], ['m-qa', 'qa1'], ['m-rev', 'rev1']]),
      mainThreadId: 'th-main',
    })
    // 5 deliveries -> 4 buckets (m1+m2 from same sender in main merged; m3 separate sender; m4 task P1; m5 human P0)
    expect(plan.allBuckets.length).toBe(4)
    expect(plan.headBucket?.priorityLabel).toBe('P0')
    expect(plan.headBucket?.fromHandles).toEqual(['human'])
    expect(plan.queuedBuckets.map(b => b.priorityLabel)).toEqual(['P1', 'P2', 'P2'])
    expect(plan.queuedBuckets[0]?.taskId).toBe('task-rev-1001')
    expect(plan.queuedBuckets[1]?.messages.length).toBe(2) // pm1's two main messages merged!
    expect(plan.queuedBuckets[2]?.fromHandles).toEqual(['qa1'])

    // Part B: End-to-end engine queue ordering, tc_queue_claim, rollback on failure, and declined steer preservation
    const dataDir = await makeTempDir('tc-queue-data-')
    const wsDir = await makeTempDir('tc-queue-ws-')
    await writeFile(join(wsDir, 'README.md'), '# Queue Test\n', 'utf8')

    const gates: Array<{ resolve: (outcome?: 'ok' | 'fail') => void }> = []
    const deliveredPrompts: string[] = []
    let steerAttempts = 0
    const queues = new Map<string, AsyncEventQueue<RuntimeEvent>>()

    const controlledAdapter: RuntimeAdapter = {
      kind: 'antigravity',
      async probe() {
        return { runtime: 'antigravity', available: true, version: 'fake', authenticated: true, capabilities: [], checkedAt: new Date().toISOString() }
      },
      async materialize(req) {
        return { runtime: 'antigravity', packHash: req.role.packHash, runtimeDir: req.runtimeDir, configPreview: 'ok', managedWorktreePaths: [], metadata: {} }
      },
      async start(req) {
        const id = `ctrl-${req.member.id}-${queues.size + 1}`
        const q = new AsyncEventQueue<RuntimeEvent>()
        queues.set(id, q)
        return { id, runtime: 'antigravity', memberId: req.member.id, binding: { runtime: 'antigravity', sessionId: `s-${id}` }, sessionOrigin: req.resumeBinding ? 'resumed' : 'fresh' }
      },
      async deliver(session, batch, mode) {
        if (mode === 'steer') {
          steerAttempts++
          // Simulate Antigravity ACP declining mid-turn steer
          return { deliveryId: batch.deliveryId, accepted: false, mode: 'steer' }
        }
        deliveredPrompts.push(batch.prompt)
        const q = queues.get(session.id)!
        let release!: (outcome?: 'ok' | 'fail') => void
        const gatePromise = new Promise<'ok' | 'fail'>(r => {
          release = (o = 'ok') => r(o)
        })
        gates.push({ resolve: release })
        void gatePromise.then(outcome => {
          if (outcome === 'fail') {
            q.push({ type: 'error', error: { category: 'transport', code: 'sim/crash', message: 'simulated crash', retryable: true } })
          } else {
            q.push({ type: 'message.final', text: 'done' })
          }
        })
        return { deliveryId: batch.deliveryId, accepted: true, mode }
      },
      async cancel() {},
      async dispose(session) {
        queues.get(session.id)?.close()
        queues.delete(session.id)
      },
      events(session) {
        return queues.get(session.id)!
      },
      snapshot(session) {
        return { runtime: 'antigravity', sessionId: session.id, state: 'idle', binding: session.binding, startedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString() }
      },
    }

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: controlledAdapter, codex: controlledAdapter, antigravity: controlledAdapter },
    })
    await engine.start()

    const waitForPromptCount = async (count: number) => {
      for (let i = 0; i < 120; i++) {
        if (deliveredPrompts.length >= count) return
        await new Promise(r => setTimeout(r, 20))
      }
      throw new Error(`Timed out waiting for deliveredPrompts >= ${count} (got ${deliveredPrompts.length})`)
    }

    const waitForRunCount = async (teamId: string, memberId: string, count: number) => {
      for (let i = 0; i < 120; i++) {
        const runs = engine.store.listRuns(teamId, memberId)
        if (runs.length >= count && runs.every(r => r.status !== 'running' && r.status !== 'starting')) return runs
        await new Promise(r => setTimeout(r, 20))
      }
      throw new Error(`Timed out waiting for ${count} finished runs`)
    }

    try {
      const team = await engine.initTeam({ workspaceId: 'ws-q', name: 'Queue Team', workspacePath: wsDir })
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'antigravity', handle: 'dev1' })
      const pm = await engine.addMember({ teamId: team.id, roleId: 'product-pm-expert', runtime: 'antigravity', handle: 'pm1' })
      const qa = await engine.addMember({ teamId: team.id, roleId: 'qa-testing', runtime: 'antigravity', handle: 'qa1' })

      // Turn 1 starts on dev1 and pauses on gate[0]
      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 initial task 0' })
      await waitForPromptCount(1)

      // While Turn 1 is active: pm1 (P2), qa1 (P2), and human (P0 with steer=true!) all @dev1
      await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'pm-q-1', body: '@dev1 build export feature (pm)' })
      await engine.executeToolCall(qa.id, 'tc_post', { requestId: 'qa-q-1', body: '@dev1 fix timeout bug (qa)' })
      await engine.postHumanMessage({ teamId: team.id, body: '@dev1 URGENT human override first', steer: true })

      // Wait briefly for steerActiveMember to be invoked and declined cleanly
      for (let i = 0; i < 40 && steerAttempts === 0; i++) {
        await new Promise(r => setTimeout(r, 15))
      }
      expect(steerAttempts).toBeGreaterThanOrEqual(1)

      // Declined steer MUST leave all 3 buckets pending (pendingQueueCount === 3)
      const snapBusy = await engine.getSnapshot(team.id)
      const devBusy = snapBusy.members.find(m => m.id === dev.id)
      expect(devBusy?.pendingQueueCount).toBe(3)

      // Finish Turn 1 -> Turn 2 MUST pop P0 human bucket FIRST, and show pm1 + qa1 in Queued Next radar
      gates[0]!.resolve('ok')
      await waitForPromptCount(2)
      const prompt2 = deliveredPrompts[1]!
      expect(prompt2).toContain('URGENT human override first')
      expect(prompt2).not.toContain('build export feature (pm)\nTasks:')
      expect(prompt2).toContain('Queued Next:')
      expect(prompt2).toContain('from:@pm1')
      expect(prompt2).toContain('from:@qa1')

      // Extract pm1's queueId from the Queued Next radar and claim it via tc_queue_claim during Turn 2
      const pmLine = prompt2.split('\n').find(l => l.includes('from:@pm1'))!
      const pmQueueId = pmLine.match(/\[(q-[a-zA-Z0-9-]+)\s*\|/)![1]!

      const claimRes = await engine.executeToolCall(dev.id, 'tc_queue_claim', {
        requestId: 'claim-pm-1',
        queueIds: [pmQueueId],
      })
      expect(claimRes.ok).toBe(true)
      if (claimRes.ok) {
        const val = claimRes.value as { claimedCount: number; remainingQueuedCount: number; claimed: Array<{ messages: Array<{ body: string }> }> }
        expect(val.claimedCount).toBe(1)
        expect(val.remainingQueuedCount).toBe(1)
        expect(val.claimed[0]!.messages[0]!.body).toContain('build export feature (pm)')
      }

      // Duplicate requestId must be idempotent
      const dupClaim = await engine.executeToolCall(dev.id, 'tc_queue_claim', {
        requestId: 'claim-pm-1',
        queueIds: [pmQueueId],
      })
      expect(dupClaim.ok).toBe(true)
      if (dupClaim.ok) expect((dupClaim.value as { committed: boolean }).committed).toBe(false)

      // Snapshot immediately reflects only 1 remaining bucket (qa1)
      const snapAfterClaim = await engine.getSnapshot(team.id)
      expect(snapAfterClaim.members.find(m => m.id === dev.id)?.pendingQueueCount).toBe(1)

      // Complete Turn 2 -> Turn 3 MUST deliver ONLY qa1 (pm1 was claimed & finalized, NEVER re-delivered!)
      gates[1]!.resolve('ok')
      await waitForPromptCount(3)
      const prompt3 = deliveredPrompts[2]!
      expect(prompt3).toContain('fix timeout bug (qa)')
      expect(prompt3).not.toContain('build export feature (pm)')

      // Now test rollback on failure: while Turn 3 is running, pm1 sends a new task; dev1 claims it, then Turn 3 CRASHES
      await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'pm-q-rollback', body: '@dev1 must survive crash rollback' })
      const snapBeforeRollbackClaim = await engine.getSnapshot(team.id)
      expect(snapBeforeRollbackClaim.members.find(m => m.id === dev.id)?.pendingQueueCount).toBe(1)
      const pendingBeforeCrash = engine.store.listPendingDeliveries(team.id).filter(d => d.memberId === dev.id)
      expect(pendingBeforeCrash.length).toBe(1)
      const claimBeforeCrash = await engine.executeToolCall(dev.id, 'tc_queue_claim', {
        requestId: 'claim-before-crash',
        queueIds: [pendingBeforeCrash[0]!.id],
      })
      expect(claimBeforeCrash.ok).toBe(true)
      // Immediately out of pending queue while Turn 3 is running
      expect(engine.store.listPendingDeliveries(team.id).filter(d => d.memberId === dev.id).length).toBe(0)

      // Fail Turn 3 -> claimed delivery MUST roll back to pending and automatically deliver in Turn 4!
      gates[2]!.resolve('fail')
      await waitForPromptCount(4)
      expect(deliveredPrompts[3]!).toContain('must survive crash rollback')
      gates[3]!.resolve('ok')
      const runs = await waitForRunCount(team.id, dev.id, 4)
      expect(runs.some(r => r.status === 'failed')).toBe(true)
      expect(runs.filter(r => r.status === 'completed').length).toBe(3)
      expect(engine.store.listPendingDeliveries(team.id).filter(d => d.memberId === dev.id).length).toBe(0)
    } finally {
      await engine.stop()
    }
  })

  it('uses structured delivery metadata (never prose regex), absorbs same-runId context into single task bucket, and releases deferred agent messages via all 3 triggers', async () => {
    // Part A: Pure planner invariants (no prose regex false binding + same-runId absorption + multi-task split)
    const mainThread = { id: 'th-main', teamId: 't1', kind: 'main' as const, title: 'Main', participants: [], closed: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    const oldRejectedTask = {
      id: 'task-old-9999',
      teamId: 't1',
      title: 'Old Completed Task',
      description: 'Already done',
      acceptance: 'Done',
      kind: 'work' as const,
      status: 'done' as const,
      rejectionCount: 2,
      workspaceMode: 'worktree' as const,
      threadId: 'th-main',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    const newTaskA = { ...oldRejectedTask, id: 'task-new-1111', title: 'New Login API', status: 'open' as const, rejectionCount: 0 }
    const newTaskB = { ...oldRejectedTask, id: 'task-new-2222', title: 'New Billing API', status: 'open' as const, rejectionCount: 0 }

    const msgs = new Map([
      // Casual prose mention of old task ID -> MUST NOT bind to task-old-9999 or promote to P1!
      ['m-casual', { id: 'm-casual', teamId: 't1', threadId: 'th-main', author: 'm-pm', runId: 'run-casual', body: '@dev1 I finished task-old-9999, let us chat about next sprint', mentions: ['dev1'], createdAt: '2026-01-01T00:00:01Z' }],
      // Same run-absorb: plain explanation + single structured task_assigned -> MUST coalesce into task:task-new-1111!
      ['m-ctx', { id: 'm-ctx', teamId: 't1', threadId: 'th-main', author: 'm-arch', runId: 'run-absorb', body: '@dev1 edge cases for Login API: enforce PKCE', mentions: ['dev1'], createdAt: '2026-01-01T00:00:02Z' }],
      ['m-task', { id: 'm-task', teamId: 't1', threadId: 'th-main', author: 'm-arch', runId: 'run-absorb', body: '@dev1 Task "New Login API" (`task-new-1111`) assigned', mentions: ['dev1'], createdAt: '2026-01-01T00:00:03Z' }],
      // Same run-multi: 2 distinct tasks -> MUST stay in separate buckets!
      ['m-multi-1', { id: 'm-multi-1', teamId: 't1', threadId: 'th-main', author: 'm-qa', runId: 'run-multi', body: '@dev1 Task "New Billing API" (`task-new-2222`)', mentions: ['dev1'], createdAt: '2026-01-01T00:00:04Z' }],
    ])

    const plan = planMemberDeliveryBuckets({
      pendingDeliveries: [
        { id: 'del-cas', teamId: 't1', memberId: 'm-dev', messageIds: ['m-casual'], threadIds: ['th-main'], state: 'pending', attempts: 0, kind: 'agent_message', priority: 2, sourceActor: 'm-pm', sourceRunId: 'run-casual', createdAt: '2026-01-01T00:00:01Z', updatedAt: '2026-01-01T00:00:01Z' },
        { id: 'del-ctx', teamId: 't1', memberId: 'm-dev', messageIds: ['m-ctx'], threadIds: ['th-main'], state: 'pending', attempts: 0, kind: 'agent_message', priority: 2, sourceActor: 'm-arch', sourceRunId: 'run-absorb', createdAt: '2026-01-01T00:00:02Z', updatedAt: '2026-01-01T00:00:02Z' },
        { id: 'del-tsk', teamId: 't1', memberId: 'm-dev', messageIds: ['m-task'], threadIds: ['th-main'], state: 'pending', attempts: 0, taskId: 'task-new-1111', kind: 'task_assigned', priority: 2, sourceActor: 'm-arch', sourceRunId: 'run-absorb', createdAt: '2026-01-01T00:00:03Z', updatedAt: '2026-01-01T00:00:03Z' },
        { id: 'del-m1', teamId: 't1', memberId: 'm-dev', messageIds: ['m-multi-1'], threadIds: ['th-main'], state: 'pending', attempts: 0, taskId: 'task-new-2222', kind: 'task_assigned', priority: 2, sourceActor: 'm-qa', sourceRunId: 'run-multi', createdAt: '2026-01-01T00:00:04Z', updatedAt: '2026-01-01T00:00:04Z' },
      ],
      messagesById: msgs,
      threadsById: new Map<string, Thread>([[mainThread.id, mainThread]]),
      tasksById: new Map<string, Task>([[oldRejectedTask.id, oldRejectedTask], [newTaskA.id, newTaskA], [newTaskB.id, newTaskB]]),
      authorNames: new Map([['m-pm', 'pm1'], ['m-arch', 'arch1'], ['m-qa', 'qa1']]),
      mainThreadId: 'th-main',
    })

    // 4 deliveries -> 3 buckets: casual (no taskId, P2), absorbed task-new-1111 (2 msgs merged!), task-new-2222
    expect(plan.allBuckets.length).toBe(3)
    const casualBucket = plan.allBuckets.find(b => b.fromHandles.includes('pm1'))!
    expect(casualBucket.taskId).toBeUndefined()
    expect(casualBucket.priorityLabel).toBe('P2')
    const absorbedBucket = plan.allBuckets.find(b => b.taskId === 'task-new-1111')!
    expect(absorbedBucket.messages.map(m => m.id)).toEqual(['m-ctx', 'm-task'])

    // Part B: End-to-end 3-trigger deferred release (Trigger 1: structured task; Trigger 2: run end; Trigger 3: timeout cap)
    // Use real Git repos so A, B, and C each get isolated worktrees and can run in parallel (not blocked by non-git dir write lock).
    const dataDir = await makeTempDir('tc-defer-data-')
    const wsDir = await makeTempDir('tc-defer-ws-')
    await writeFile(join(wsDir, 'README.md'), '# Defer Test\n', 'utf8')
    execFileSync('git', ['init'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, windowsHide: true })

    const promptsByMember = new Map<string, string[]>()
    const memberGates = new Map<string, Array<() => void>>()
    const queues = new Map<string, AsyncEventQueue<RuntimeEvent>>()

    const adapter: RuntimeAdapter = {
      kind: 'codex',
      async probe() {
        return { runtime: 'codex', available: true, version: 'fake', authenticated: true, capabilities: [], checkedAt: new Date().toISOString() }
      },
      async materialize(req) {
        return { runtime: 'codex', packHash: req.role.packHash, runtimeDir: req.runtimeDir, configPreview: 'ok', managedWorktreePaths: [], metadata: {} }
      },
      async start(req) {
        const id = `def-${req.member.id}-${queues.size + 1}`
        const q = new AsyncEventQueue<RuntimeEvent>()
        queues.set(id, q)
        return { id, runtime: 'codex', memberId: req.member.id, binding: { runtime: 'codex', threadId: `t-${id}` }, sessionOrigin: req.resumeBinding ? 'resumed' : 'fresh' }
      },
      async deliver(session, batch, mode) {
        const list = promptsByMember.get(session.memberId) ?? []
        list.push(batch.prompt)
        promptsByMember.set(session.memberId, list)
        const q = queues.get(session.id)!
        const gateList = memberGates.get(session.memberId) ?? []
        const gatePromise = new Promise<void>(resolveGate => {
          gateList.push(resolveGate)
        })
        memberGates.set(session.memberId, gateList)
        void gatePromise.then(() => {
          q.push({ type: 'message.final', text: 'ok' })
        })
        return { deliveryId: batch.deliveryId, accepted: true, mode }
      },
      async cancel() {},
      async dispose(session) {
        queues.get(session.id)?.close()
        queues.delete(session.id)
      },
      events(session) {
        return queues.get(session.id)!
      },
      snapshot(session) {
        return { runtime: 'codex', sessionId: session.id, state: 'idle', binding: session.binding, startedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString() }
      },
    }

    // Engine 1: long defer cap (30s) to prove Trigger 1 & Trigger 2 fire immediately without waiting for timeout
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: adapter, codex: adapter, antigravity: adapter },
      agentMessageDeferMs: 30_000,
    })
    await engine.start()

    const waitPrompts = async (memberId: string, count: number) => {
      for (let i = 0; i < 120; i++) {
        if ((promptsByMember.get(memberId)?.length ?? 0) >= count) return
        await new Promise(r => setTimeout(r, 20))
      }
      throw new Error(`Timed out waiting for ${count} prompts for ${memberId}`)
    }

    try {
      const team = await engine.initTeam({ workspaceId: 'ws-def', name: 'Defer Team', workspacePath: wsDir })
      const a = await engine.addMember({ teamId: team.id, roleId: 'product-pm-expert', runtime: 'codex', handle: 'a1' })
      const b = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'b1' })
      const c = await engine.addMember({ teamId: team.id, roleId: 'qa-testing', runtime: 'codex', handle: 'c1' })

      // Start A's live run (held open on gate)
      await engine.postHumanMessage({ teamId: team.id, body: '@a1 coordinate B and C' })
      await waitPrompts(a.id, 1)

      // A posts background details to B -> MUST be deferred (B stays idle while A is still running)
      await engine.executeToolCall(a.id, 'tc_post', { requestId: 'a-post-b', body: '@b1 details: use PKCE + RS256' })
      await new Promise(r => setTimeout(r, 80))
      expect(promptsByMember.get(b.id)?.length ?? 0).toBe(0)

      // Trigger 1: A creates structured task for B (while A is STILL running!) -> B MUST wake IMMEDIATELY with BOTH messages coalesced!
      await engine.executeToolCall(a.id, 'tc_task_create', {
        requestId: 'a-task-b',
        title: 'Implement PKCE Auth',
        description: 'Build PKCE auth endpoint',
        ownerHandle: 'b1',
        notifyOwner: true,
      })
      await waitPrompts(b.id, 1)
      const bPrompt = promptsByMember.get(b.id)![0]!
      expect(bPrompt).toContain('details: use PKCE + RS256')
      expect(bPrompt).toContain('Implement PKCE Auth')

      // Trigger 2: A posts plain status message to C (no task created) -> C stays deferred while A is running, then wakes IMMEDIATELY when A finishes!
      await engine.executeToolCall(a.id, 'tc_post', { requestId: 'a-post-c', body: '@c1 heads up, auth work started' })
      await new Promise(r => setTimeout(r, 80))
      expect(promptsByMember.get(c.id)?.length ?? 0).toBe(0)

      // Finish A's run -> C wakes immediately!
      memberGates.get(a.id)![0]!()
      await waitPrompts(c.id, 1)
      expect(promptsByMember.get(c.id)![0]!).toContain('heads up, auth work started')

      // Release B and C so engine stops cleanly
      memberGates.get(b.id)![0]!()
      memberGates.get(c.id)![0]!()
      await new Promise(r => setTimeout(r, 60))
    } finally {
      await engine.stop()
    }

    // Trigger 3: Short safety timeout cap (200ms) releases plain message even if sender stays running
    const dataDir2 = await makeTempDir('tc-defer-cap-data-')
    const wsDir2 = await makeTempDir('tc-defer-cap-ws-')
    await writeFile(join(wsDir2, 'README.md'), '# Defer Cap Test\n', 'utf8')
    execFileSync('git', ['init'], { cwd: wsDir2, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir2, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsDir2, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: wsDir2, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir2, windowsHide: true })
    promptsByMember.clear()
    memberGates.clear()

    const engine2 = new TeamCraftEngine({
      dataDir: dataDir2,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: adapter, codex: adapter, antigravity: adapter },
      agentMessageDeferMs: 200,
    })
    await engine2.start()
    try {
      const team2 = await engine2.initTeam({ workspaceId: 'ws-def-2', name: 'Defer Cap Team', workspacePath: wsDir2 })
      const a2 = await engine2.addMember({ teamId: team2.id, roleId: 'product-pm-expert', runtime: 'codex', handle: 'a2' })
      const b2 = await engine2.addMember({ teamId: team2.id, roleId: 'senior-developer', runtime: 'codex', handle: 'b2' })

      await engine2.postHumanMessage({ teamId: team2.id, body: '@a2 start long run' })
      await waitPrompts(a2.id, 1)
      await engine2.executeToolCall(a2.id, 'tc_post', { requestId: 'a2-post-b2', body: '@b2 inspect logs in parallel' })
      // Initially deferred
      expect(promptsByMember.get(b2.id)?.length ?? 0).toBe(0)
      // Automatically released by 200ms safety timeout while a2 is STILL running!
      await waitPrompts(b2.id, 1)
      expect(promptsByMember.get(b2.id)![0]!).toContain('inspect logs in parallel')

      memberGates.get(a2.id)![0]!()
      memberGates.get(b2.id)![0]!()
      await new Promise(r => setTimeout(r, 60))
    } finally {
      await engine2.stop()
    }
  })

  it('enforces Triad Contract gates (tc_verify_run, independent validator tests, checklist, auditor final summary, debate guardrails) and propagates evidence + git diff', async () => {
    const dataDir = await makeTempDir('tc-triad-data-')
    const wsDir = await makeTempDir('tc-triad-ws-')
    await writeFile(join(wsDir, 'README.md'), '# Triad Repo\n', 'utf8')
    await writeFile(
      join(wsDir, 'package.json'),
      JSON.stringify({ name: 'triad-demo', scripts: { build: 'node -e "console.log(\'build ok\')"', test: 'node -e "console.log(\'test ok\')"' } }),
      'utf8',
    )
    execFileSync('git', ['init'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, windowsHide: true })

    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'Done.' })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: fakeCodex, codex: fakeCodex, antigravity: fakeCodex },
    })

    await engine.start()
    try {
      // 1. Auto-detect verification commands from package.json
      const detected = await engine.detectProjectVerificationCommands(wsDir)
      expect(detected).toContain('npm run build')
      expect(detected).toContain('npm test')

      // 2. Init team in `triad-contract` mode with explicit commands & requireValidatorTests
      const team = await engine.initTeam({
        workspaceId: 'ws-triad',
        name: 'Triad Team',
        workspacePath: wsDir,
        workflowTemplate: 'triad-contract',
        verificationCommands: ['node -e "process.stdout.write(\'verify-ok\')"'],
        requireValidatorTests: true,
        maxDebateRounds: 2,
      })

      const snap = await engine.getSnapshot(team.id)
      expect(snap.settings.workflowTemplate).toBe('triad-contract')
      expect(snap.settings.verificationCommands).toEqual(['node -e "process.stdout.write(\'verify-ok\')"'])
      expect(snap.settings.requireValidatorTests).toBe(true)

      // 3. Bundled triad roles exist with triadTrack metadata
      const auditorRole = snap.roles.find(r => r.id === 'triad-auditor')
      const builderRole = snap.roles.find(r => r.id === 'triad-builder')
      const validatorRole = snap.roles.find(r => r.id === 'triad-validator')
      expect(auditorRole?.config.triadTrack).toBe('auditor')
      expect(builderRole?.config.triadTrack).toBe('builder')
      expect(validatorRole?.config.triadTrack).toBe('validator')

      const auditor = await engine.addMember({ teamId: team.id, roleId: 'triad-auditor', runtime: 'codex', handle: 'auditor-1' })
      const auditor2 = await engine.addMember({ teamId: team.id, roleId: 'triad-auditor', runtime: 'codex', handle: 'auditor-2' })
      const builder1 = await engine.addMember({ teamId: team.id, roleId: 'triad-builder', runtime: 'codex', handle: 'builder-1' })
      const builder2 = await engine.addMember({ teamId: team.id, roleId: 'triad-builder', runtime: 'codex', handle: 'builder-2' })
      const validator = await engine.addMember({ teamId: team.id, roleId: 'triad-validator', runtime: 'codex', handle: 'validator-1' })

      // 4. Upfront contract handoff to @human is ALLOWED without final verification evidence
      const contractHandoff = await engine.executeToolCall(auditor.id, 'tc_handoff', {
        requestId: 'triad-contract-1',
        toHandle: 'human',
        nextStage: 'contract',
        createReviewTask: true,
        summary: 'Upfront contract: add greet() helper with unit tests.',
      })
      expect(contractHandoff.ok).toBe(true)
      if (!contractHandoff.ok) throw new Error('expected contractHandoff ok')
      const contractTaskId = (contractHandoff.value as { reviewTaskId: string }).reviewTaskId
      const contractTask = engine.store.getTask(contractTaskId)
      expect(contractTask?.stage).toBe('contract')

      // Human approves contract -> records `contract_approved` on Shared Blackboard
      await engine.reviewTask({ teamId: team.id, taskId: contractTaskId, approved: true, reviewerActor: 'human', note: 'Contract LGTM' })
      const contractSummaries = engine.store.listTeamSummaries(team.id, { kind: 'contract_approved' })
      expect(contractSummaries.length).toBe(1)

      // 5. Intra-role debate guardrails: Builder -> Builder debate forbidden; Auditor debate > maxDebateRounds forbidden
      const builderDebate = await engine.executeToolCall(builder1.id, 'tc_handoff', {
        requestId: 'triad-builder-debate',
        toHandle: 'builder-2',
        debateRound: 1,
        summary: 'Let us debate implementation architecture',
      })
      expect(builderDebate.ok).toBe(false)
      if (!builderDebate.ok) expect(builderDebate.error.code).toBe('triad/builder-debate-forbidden')

      const auditorDebateOk = await engine.executeToolCall(auditor.id, 'tc_handoff', {
        requestId: 'triad-auditor-debate-1',
        toHandle: 'auditor-2',
        debateRound: 2,
        summary: 'Challenge edge cases in contract',
      })
      expect(auditorDebateOk.ok).toBe(true)

      const auditorDebateExceeded = await engine.executeToolCall(auditor.id, 'tc_handoff', {
        requestId: 'triad-auditor-debate-3',
        toHandle: 'auditor-2',
        debateRound: 3,
        summary: 'One more round',
      })
      expect(auditorDebateExceeded.ok).toBe(false)
      if (!auditorDebateExceeded.ok) expect(auditorDebateExceeded.error.code).toBe('triad/debate-limit-exceeded')

      // 6. Builder commits code in own worktree & hands off to Validator
      const builderWt = builder1.worktree!.path
      await writeFile(join(builderWt, 'greet.js'), 'export const greet = name => `Hello, ${name}!`\n', 'utf8')
      execFileSync('git', ['add', 'greet.js'], { cwd: builderWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'feat: add greet helper'], { cwd: builderWt, windowsHide: true })

      const buildToVal = await engine.executeToolCall(builder1.id, 'tc_handoff', {
        requestId: 'triad-build-to-val',
        toHandle: 'validator-1',
        nextStage: 'validate',
        createReviewTask: true,
        artifacts: ['greet.js'],
        summary: 'Implemented greet helper',
      })
      expect(buildToVal.ok).toBe(true)
      if (!buildToVal.ok) throw new Error('expected buildToVal ok')
      const valTaskId = (buildToVal.value as { reviewTaskId: string }).reviewTaskId

      // 7. Validator CANNOT approve without Host tc_verify_run
      const valNoVerify = await engine.executeToolCall(validator.id, 'tc_task_update', {
        requestId: 'triad-val-no-verify',
        taskId: valTaskId,
        action: 'approve',
        checklist: [{ item: 'greet works', status: 'pass' }],
      })
      expect(valNoVerify.ok).toBe(false)
      if (!valNoVerify.ok) expect(valNoVerify.error.code).toBe('triad/verification-required')

      // 8. Validator runs tc_verify_run with nonexistent test file -> rejected
      const valMissingTest = await engine.executeToolCall(validator.id, 'tc_verify_run', {
        requestId: 'triad-val-missing-test',
        taskId: valTaskId,
        validatorTestFiles: ['tests/nonexistent.spec.js'],
      })
      expect(valMissingTest.ok).toBe(false)
      if (!valMissingTest.ok) expect(valMissingTest.error.code).toBe('verify/missing-test-file')

      // 9. Validator merges Builder's commit, writes real independent test, commits, and runs tc_verify_run
      const valWt = validator.worktree!.path
      const valTask = engine.store.getTask(valTaskId)!
      execFileSync('git', ['merge', '--no-edit', valTask.sourceCommitSha!], { cwd: valWt, windowsHide: true })
      await mkdir(join(valWt, 'tests'), { recursive: true })
      await writeFile(join(valWt, 'tests', 'validator-greet.spec.js'), 'console.log("validator test ok")\n', 'utf8')
      execFileSync('git', ['add', '.'], { cwd: valWt, windowsHide: true })
      execFileSync('git', ['commit', '-m', 'test: independent validator tests'], { cwd: valWt, windowsHide: true })

      const verifyRes = await engine.executeToolCall(validator.id, 'tc_verify_run', {
        requestId: 'triad-val-verify-ok',
        taskId: valTaskId,
        validatorTestFiles: ['tests/validator-greet.spec.js'],
      })
      expect(verifyRes.ok).toBe(true)
      const verifiedTask = engine.store.getTask(valTaskId)!
      expect(verifiedTask.verificationEvidence?.allPassed).toBe(true)
      expect(verifiedTask.verificationEvidence?.commands?.[0]?.exitCode).toBe(0)
      expect(verifiedTask.verificationEvidence?.commands?.[0]?.outputTail).toContain('verify-ok')
      expect(verifiedTask.verificationEvidence?.validatorTestFiles).toEqual(['tests/validator-greet.spec.js'])
      expect(verifiedTask.verificationEvidence?.diffStat?.filesChanged).toBeGreaterThanOrEqual(2)

      // 10. Validator CANNOT approve with a `fail` checklist item
      const valFailChecklist = await engine.executeToolCall(validator.id, 'tc_task_update', {
        requestId: 'triad-val-fail-item',
        taskId: valTaskId,
        action: 'approve',
        checklist: [{ item: 'handles empty string', status: 'fail', evidence: 'returned Hello, !' }],
      })
      expect(valFailChecklist.ok).toBe(false)
      if (!valFailChecklist.ok) expect(valFailChecklist.error.code).toBe('triad/checklist-has-failures')

      // 11. Validator approves with passing checklist and hands off to Auditor for final_audit
      const valApproveOk = await engine.executeToolCall(validator.id, 'tc_task_update', {
        requestId: 'triad-val-approve-ok',
        taskId: valTaskId,
        action: 'approve',
        checklist: [
          { item: 'greet(name) returns expected string', status: 'pass', evidence: 'verified via validator-greet.spec.js' },
          { item: 'host verification commands pass', status: 'pass', evidence: 'exit 0' },
        ],
      })
      expect(valApproveOk.ok).toBe(true)

      const valToAud = await engine.executeToolCall(validator.id, 'tc_handoff', {
        requestId: 'triad-val-to-aud',
        toHandle: 'auditor-1',
        taskId: valTaskId,
        nextStage: 'final_audit',
        createReviewTask: true,
        summary: 'Adversarial validation passed with independent tests.',
      })
      expect(valToAud.ok).toBe(true)
      if (!valToAud.ok) throw new Error('expected valToAud ok')
      const finalAuditTaskId = (valToAud.value as { reviewTaskId: string }).reviewTaskId
      // Evidence was automatically carried forward onto the final_audit task
      expect(engine.store.getTask(finalAuditTaskId)?.verificationEvidence?.allPassed).toBe(true)

      // 12. Auditor CANNOT submit final_audit to @human without `auditSummary`
      const audNoSummary = await engine.executeToolCall(auditor.id, 'tc_handoff', {
        requestId: 'triad-aud-no-summary',
        toHandle: 'human',
        taskId: finalAuditTaskId,
        nextStage: 'final_audit',
        createReviewTask: true,
        summary: 'Please accept',
      })
      expect(audNoSummary.ok).toBe(false)
      if (!audNoSummary.ok) expect(audNoSummary.error.code).toBe('triad/audit-summary-required')

      // 13. Auditor submits final_audit to @human with auditSummary + risks -> full evidence propagated + getTaskDiff works
      const audToHuman = await engine.executeToolCall(auditor.id, 'tc_handoff', {
        requestId: 'triad-aud-to-human',
        toHandle: 'human',
        taskId: finalAuditTaskId,
        nextStage: 'final_audit',
        createReviewTask: true,
        auditSummary: 'Added greet() helper and independent validator regression tests; all Host checks green.',
        risks: ['No i18n formatting for non-Latin names yet'],
        summary: 'Final audit passed; ready for human acceptance and merge.',
      })
      expect(audToHuman.ok).toBe(true)
      if (!audToHuman.ok) throw new Error('expected audToHuman ok')
      const humanTaskId = (audToHuman.value as { reviewTaskId: string }).reviewTaskId
      const humanTask = engine.store.getTask(humanTaskId)!
      expect(humanTask.verificationEvidence?.allPassed).toBe(true)
      expect(humanTask.verificationEvidence?.auditSummary).toContain('Added greet() helper')
      expect(humanTask.verificationEvidence?.risks).toEqual(['No i18n formatting for non-Latin names yet'])
      expect(humanTask.verificationEvidence?.checklist?.length).toBe(2)

      const diffResult = await engine.getTaskDiff(team.id, humanTaskId)
      expect(diffResult.diffText).toContain('greet.js')
      expect(diffResult.diffStat?.filesChanged).toBeGreaterThanOrEqual(2)
    } finally {
      await engine.stop()
    }
  })

  it('pushes Shared Blackboard updates automatically on next turn via per-member cursor and live-steers running teammates on breaking posts', async () => {
    const dataDir = await makeTempDir('tc-bb-data-')
    const wsDir = await makeTempDir('tc-bb-ws-')
    await writeFile(join(wsDir, 'README.md'), '# Blackboard Repo\n', 'utf8')
    execFileSync('git', ['init'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: wsDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, windowsHide: true })

    const queuePrompts = new Map<string, string[]>()
    const steerPrompts = new Map<string, string[]>()
    const memberGates = new Map<string, Array<() => void>>()
    const sessionQueues = new Map<string, AsyncEventQueue<RuntimeEvent>>()

    const adapter: RuntimeAdapter = {
      kind: 'codex',
      async probe() {
        return { runtime: 'codex', available: true, version: 'fake', authenticated: true, capabilities: [], checkedAt: new Date().toISOString() }
      },
      async materialize(req) {
        return { runtime: 'codex', packHash: req.role.packHash, runtimeDir: req.runtimeDir, configPreview: 'ok', managedWorktreePaths: [], metadata: {} }
      },
      async start(req) {
        const q = new AsyncEventQueue<RuntimeEvent>()
        sessionQueues.set(req.member.id, q)
        return { id: `bb-${req.member.id}`, runtime: 'codex', memberId: req.member.id, binding: { runtime: 'codex', threadId: `t-${req.member.id}` }, sessionOrigin: 'fresh' }
      },
      async deliver(session, batch, mode) {
        if (mode === 'steer') {
          const list = steerPrompts.get(session.memberId) ?? []
          list.push(batch.prompt)
          steerPrompts.set(session.memberId, list)
          return { deliveryId: batch.deliveryId, accepted: true, mode: 'steer' }
        }
        const list = queuePrompts.get(session.memberId) ?? []
        list.push(batch.prompt)
        queuePrompts.set(session.memberId, list)
        const gate = new Promise<void>(res => {
          const arr = memberGates.get(session.memberId) ?? []
          arr.push(res)
          memberGates.set(session.memberId, arr)
        })
        void gate.then(() => {
          sessionQueues.get(session.memberId)?.push({ type: 'message.final', text: 'Done.' })
        })
        return { deliveryId: batch.deliveryId, accepted: true, mode: 'queue' }
      },
      events(session) {
        return sessionQueues.get(session.memberId)!
      },
      async cancel() {},
      async dispose(session) {
        sessionQueues.get(session.memberId)?.close()
      },
      snapshot(session) {
        const nowIso = new Date().toISOString()
        return { runtime: 'codex', sessionId: session.id, state: 'idle', binding: session.binding, startedAt: nowIso, lastActivityAt: nowIso }
      },
    }

    const waitCount = async (map: Map<string, string[]>, memberId: string, expected: number) => {
      for (let i = 0; i < 80; i++) {
        if ((map.get(memberId)?.length ?? 0) >= expected) return
        await new Promise(r => setTimeout(r, 25))
      }
      throw new Error(`Timed out waiting for ${expected} prompts for ${memberId}`)
    }

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: adapter, codex: adapter, antigravity: adapter },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-bb', name: 'Blackboard Team', workspacePath: wsDir })
      const mA = await engine.addMember({ teamId: team.id, roleId: 'triad-builder', runtime: 'codex', handle: 'builder-a' })
      const mB = await engine.addMember({ teamId: team.id, roleId: 'triad-validator', runtime: 'codex', handle: 'validator-b' })
      const mC = await engine.addMember({ teamId: team.id, roleId: 'triad-auditor', runtime: 'codex', handle: 'auditor-c' })

      // 1. Human updates PROJECT.md -> auto-recorded into Shared Blackboard
      await engine.saveProjectSpec(team.id, '# Updated Project Spec\n- All APIs must return JSON\n')

      // 2. Wake mB (validator-b) -> receives project_spec_updated in SharedBlackboardUpdates
      await engine.postHumanMessage({ teamId: team.id, body: '@validator-b start validation' })
      await waitCount(queuePrompts, mB.id, 1)
      expect(queuePrompts.get(mB.id)![0]!).toContain('SharedBlackboardUpdates')
      expect(queuePrompts.get(mB.id)![0]!).toContain('project_spec_updated')

      // 3. While mB is STILL running (mC is idle), mA posts a BREAKING blackboard update
      const bbRes = await engine.executeToolCall(mA.id, 'tc_blackboard_post', {
        requestId: 'bb-breaking-1',
        topic: 'API /orders payload changed',
        summary: 'Renamed totalAmount -> totalCents (integer)',
        breaking: true,
        artifacts: ['src/orders.ts'],
      })
      expect(bbRes.ok).toBe(true)
      if (!bbRes.ok) throw new Error('expected ok')
      expect((bbRes.value as { steeredHandles: string[] }).steeredHandles).toEqual(['validator-b'])

      // Running member mB received immediate live steer alert!
      expect(steerPrompts.get(mB.id)?.length).toBe(1)
      expect(steerPrompts.get(mB.id)![0]!).toContain('BREAKING Shared Blackboard Update')
      expect(steerPrompts.get(mB.id)![0]!).toContain('totalCents')

      // Finish mB's run
      memberGates.get(mB.id)![0]!()
      await new Promise(r => setTimeout(r, 60))

      // 4. Wake idle member mC -> receives BOTH project_spec_updated AND the breaking note on its turn
      await engine.postHumanMessage({ teamId: team.id, body: '@auditor-c check updates' })
      await waitCount(queuePrompts, mC.id, 1)
      expect(queuePrompts.get(mC.id)![0]!).toContain('SharedBlackboardUpdates')
      expect(queuePrompts.get(mC.id)![0]!).toContain('API /orders payload changed')
      memberGates.get(mC.id)![0]!()
      await new Promise(r => setTimeout(r, 60))

      // 5. Wake mC a second time with NO new blackboard events -> cursor prevents duplicate injection!
      await engine.postHumanMessage({ teamId: team.id, body: '@auditor-c second turn' })
      await waitCount(queuePrompts, mC.id, 2)
      expect(queuePrompts.get(mC.id)![1]!).not.toContain('SharedBlackboardUpdates')
      memberGates.get(mC.id)![1]!()

      // 6. Wake author mA -> NEVER receives its own blackboard post (only human's project_spec_updated)
      await engine.postHumanMessage({ teamId: team.id, body: '@builder-a check turn' })
      await waitCount(queuePrompts, mA.id, 1)
      expect(queuePrompts.get(mA.id)![0]!).toContain('project_spec_updated')
      expect(queuePrompts.get(mA.id)![0]!).not.toContain('API /orders payload changed')
      memberGates.get(mA.id)![0]!()
      await new Promise(r => setTimeout(r, 60))
    } finally {
      await engine.stop()
    }
  })

  it('discovers runtime models across DSH, Codex, and Antigravity, caches per runtime in Host, and wires modelOverride into DSH & Antigravity adapters', async () => {
    // 1. Codex model/list parser filters hidden models and retains reasoning effort metadata
    const codexModels = parseCodexModelListResponse({
      data: [
        {
          id: 'gpt-6-luna',
          model: 'gpt-6-luna',
          displayName: 'GPT-6-Luna',
          description: 'Fast model',
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Faster responses' },
            { reasoningEffort: 'medium', description: 'Balanced' },
            { reasoningEffort: 'high', description: 'Deep reasoning' },
          ],
        },
        { id: 'internal-hidden', model: 'internal-hidden', displayName: 'Hidden', hidden: true },
        { id: 'gpt-5.6-luna', model: 'gpt-5.6-luna', displayName: 'GPT-5.6-Luna', hidden: false },
      ],
    })
    expect(codexModels).toEqual([
      {
        id: 'gpt-6-luna',
        label: 'GPT-6-Luna',
        description: 'Fast model',
        isDefault: true,
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [
          { id: 'low', description: 'Faster responses' },
          { id: 'medium', description: 'Balanced' },
          { id: 'high', description: 'Deep reasoning' },
        ],
      },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
    ])

    // 2. Antigravity `agy models` TSV output & ACP `session/new` parser flatten reasoning-effort variants
    const agyModels = parseAntigravityModelsOutput(
      [
        'Fetching available models...',
        'gemini-4-neon-high\tGemini 4 Neon (High)',
        'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
        'gemini-4-neon-low\tGemini 4 Neon (Low)',
        'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
        'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
        '',
      ].join('\n'),
    )
    expect(agyModels).toEqual([
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
          { id: 'xhigh', label: 'XHigh' },
        ],
        reasoningVariantIds: {
          high: 'gemini-4-neon-high',
          xhigh: 'gemini-4-neon-xhigh',
          low: 'gemini-4-neon-low',
        },
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
        ],
        reasoningVariantIds: {
          high: 'claude-opus-5-5-high',
          medium: 'claude-opus-5-5-medium',
        },
      },
    ])
    const agyAcpModels = parseAntigravityAcpModelsResult({
      sessionId: 's-1',
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [
          { modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
          { modelId: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' },
          { modelId: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' },
          { modelId: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
          { modelId: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)' },
          { modelId: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)' },
          { modelId: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)' },
          { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          { modelId: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
          { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
          { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
          { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
        ],
      },
    })
    expect(agyAcpModels.map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault, defaultEffort: m.defaultReasoningEffort, efforts: m.supportedReasoningEfforts?.map(e => e.id) }))).toEqual([
      { id: 'gemini-4-neon', label: 'Gemini Neon', isDefault: true, defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gemini-4-carbon', label: 'Gemini Carbon', isDefault: undefined, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', isDefault: undefined, defaultEffort: undefined, efforts: undefined },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', isDefault: undefined, defaultEffort: undefined, efforts: undefined },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', isDefault: undefined, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
    ])
    // Resolving logical model + reasoningEffort back to native ACP variant ID (plus backward-compatibility)
    expect(resolveAntigravityModelId({ modelOverride: 'gemini-4-neon', reasoningEffort: 'xhigh', discoveredModels: agyAcpModels })).toBe('gemini-4-neon-xhigh')
    expect(resolveAntigravityModelId({ modelOverride: 'claude-opus-5-5', discoveredModels: agyAcpModels })).toBe('claude-opus-5-5-medium')
    expect(resolveAntigravityModelId({ reasoningEffort: 'low', discoveredModels: agyAcpModels, currentModelId: 'gemini-4-neon-high' })).toBe('gemini-4-neon-low')
    expect(resolveAntigravityModelId({ modelOverride: 'gemini-4-neon-high', discoveredModels: agyAcpModels })).toBe('gemini-4-neon-high')
    expect(resolveAntigravityModelId({ modelOverride: 'gemini-4-neon-high', reasoningEffort: 'medium', discoveredModels: agyAcpModels })).toBe('gemini-4-neon-medium')
    expect(resolveAntigravityModelId({ modelOverride: 'gemini-pro-orchestrator-neon', reasoningEffort: 'high', discoveredModels: agyAcpModels })).toBe('gemini-pro-orchestrator-neon')

    // 3. Antigravity renderAntigravityAgentMd honors member.modelOverride over role default
    const fakeRole: LoadedRolePack = {
      id: 'triad-builder',
      scope: 'global',
      packPath: '/tmp/role',
      packHash: 'h1',
      config: {
        apiVersion: 'team-craft/v1',
        kind: 'Role',
        id: 'triad-builder',
        name: 'Builder',
        description: 'Builds features',
        charter: './AGENTS.md',
        runtime: {
          default: 'antigravity',
          allowed: ['dsh', 'codex', 'antigravity'],
          model: { antigravity: 'gemini-4-neon-medium' },
        },
        capabilities: { fs: 'write', shell: 'full', network: false, mcp: ['team'] },
        skills: { roots: ['./skills'], inheritWorkspaceSkills: true },
        workspace: { mode: 'worktree', branchPrefix: 'tc/', cleanup: 'keep' },
        budget: { maxTurnsPerRun: 12, maxTokensPerDay: 200000 },
      },
      charterContent: '# Builder',
      mcp: { mcpServers: {} },
      skills: [],
      highRiskFlags: [],
    }
    const mdWithOverride = renderAntigravityAgentMd(fakeRole, 'tc-m1', '# Charter', 'claude-opus-5-5-high')
    expect(mdWithOverride).toContain('model: claude-opus-5-5-high')
    const mdWithoutOverride = renderAntigravityAgentMd(fakeRole, 'tc-m1', '# Charter')
    expect(mdWithoutOverride).toContain('model: gemini-4-neon-medium')

    // 4. DshRuntimeAdapter.listModels() reads ctx.llm (+ resolveModelInfo reasoning metadata) and start() applies modelOverride + reasoningEffort
    const selectedModels: Array<{ provider: string; model: string; reasoningEffort?: string }> = []
    const createdAgentOptions: Array<{ provider?: string; model?: string; reasoningEffort?: string }> = []
    const fakeDshCtx = {
      llm: {
        listProviders: () => [
          { id: 'deepseek', name: 'DeepSeek' },
          { id: 'openai', name: 'OpenAI' },
        ],
        listModels: async (provider: string) =>
          provider === 'deepseek'
            ? [
                { provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' },
                { provider: 'deepseek', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
              ]
            : [{ provider: 'openai', id: 'gpt-4.1', name: 'GPT-4.1' }],
        resolveModelInfo: async (provider: string, model: string) =>
          provider === 'deepseek' && model === 'deepseek-reasoner'
            ? {
                id: model,
                reasoning: {
                  defaultEffort: 'medium',
                  efforts: [
                    { id: 'low', name: 'Low' },
                    { id: 'medium', name: 'Medium' },
                    { id: 'high', name: 'High' },
                  ],
                },
              }
            : { id: model },
      },
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
      },
      agentPresets: {
        register: async () => async () => {},
        mount: async () => {},
        serviceFor: () => undefined,
      },
      tools: {
        schemas: () => [],
      },
      agents: {
        create: async (opts: { agentOptions?: { provider?: string; model?: string; reasoningEffort?: string } }) => {
          createdAgentOptions.push({
            provider: opts.agentOptions?.provider,
            model: opts.agentOptions?.model,
            ...(opts.agentOptions?.reasoningEffort ? { reasoningEffort: opts.agentOptions.reasoningEffort } : {}),
          })
          return {
            agent: {
              id: `dsh-s-${createdAgentOptions.length}`,
              ctx: {},
              session: {},
              model: {
                select: (sel: { provider: string; model: string; reasoningEffort?: string }) => {
                  selectedModels.push(sel)
                },
              },
            },
            dispose: async () => {},
          }
        },
      },
      on: () => () => {},
    }
    const dshAdapter = new DshRuntimeAdapter({ ctx: fakeDshCtx as never })
    const dshModels = await dshAdapter.listModels()
    expect(dshModels).toEqual([
      { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat (DeepSeek)', provider: 'deepseek', modelId: 'deepseek-chat', isDefault: true },
      {
        id: 'deepseek/deepseek-reasoner',
        label: 'DeepSeek Reasoner (DeepSeek)',
        provider: 'deepseek',
        modelId: 'deepseek-reasoner',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'openai/gpt-4.1', label: 'GPT-4.1 (OpenAI)', provider: 'openai', modelId: 'gpt-4.1' },
    ])

    const runtimeDir = await makeTempDir('tc-dsh-model-rt-')
    const mat = await dshAdapter.materialize({
      team: { id: 't1', workspaceId: 'w1', name: 'T', workspacePath: runtimeDir, createdAt: new Date().toISOString() },
      member: {
        id: 'm1',
        teamId: 't1',
        roleId: 'triad-builder',
        roleScope: 'global',
        runtime: 'dsh',
        handle: 'b1',
        displayName: 'B1',
        state: 'idle',
        modelOverride: 'deepseek/deepseek-reasoner',
        reasoningEffort: 'high',
        configHash: 'h1',
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      role: fakeRole,
      worktreePath: runtimeDir,
      memberRootDir: runtimeDir,
      runtimeDir,
      stableInstructions: '# Builder',
      resolveSecret: () => undefined,
    })
    const liveSess = await dshAdapter.start({
      team: { id: 't1', workspaceId: 'w1', name: 'T', workspacePath: runtimeDir, createdAt: new Date().toISOString() },
      member: {
        id: 'm1',
        teamId: 't1',
        roleId: 'triad-builder',
        roleScope: 'global',
        runtime: 'dsh',
        handle: 'b1',
        displayName: 'B1',
        state: 'idle',
        modelOverride: 'deepseek/deepseek-reasoner',
        reasoningEffort: 'high',
        configHash: 'h1',
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      role: fakeRole,
      materialized: mat,
    })
    expect(selectedModels).toEqual([{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }])
    expect(createdAgentOptions[0]).toEqual({ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })
    await dshAdapter.dispose(liveSess)

    // Without modelOverride: DSH adapter passes agentOptions backed by agentDefaultModel.currentSelection()
    const defaultSess = await dshAdapter.start({
      team: { id: 't1', workspaceId: 'w1', name: 'T', workspacePath: runtimeDir, createdAt: new Date().toISOString() },
      member: {
        id: 'm2',
        teamId: 't1',
        roleId: 'triad-builder',
        roleScope: 'global',
        runtime: 'dsh',
        handle: 'b2',
        displayName: 'B2',
        state: 'idle',
        configHash: 'h1',
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      role: fakeRole,
      materialized: mat,
    })
    expect(createdAgentOptions[1]).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    await dshAdapter.dispose(defaultSess)

    // 5. TeamCraftEngine.listRuntimeModels caches per runtime and supports force refresh
    const dataDir = await makeTempDir('tc-models-cache-data-')
    let codexCalls = 0
    const mockCodex: RuntimeAdapter = {
      kind: 'codex',
      async probe() {
        return { runtime: 'codex', available: true, capabilities: [], checkedAt: new Date().toISOString() }
      },
      async listModels() {
        codexCalls++
        return [{ id: `gpt-6-luna-v${codexCalls}`, label: `GPT-6-Luna v${codexCalls}`, isDefault: true }]
      },
      async materialize(req) {
        return { runtime: 'codex', packHash: req.role.packHash, runtimeDir: req.runtimeDir, configPreview: '', managedWorktreePaths: [], metadata: {} }
      },
      async start() {
        throw new Error('unused')
      },
      async deliver() {
        throw new Error('unused')
      },
      async cancel() {},
      async dispose() {},
      events() {
        return new AsyncEventQueue<RuntimeEvent>()
      },
      snapshot() {
        throw new Error('unused')
      },
    }
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      adapters: { dsh: dshAdapter, codex: mockCodex },
    })
    await engine.start()
    try {
      const snap1 = await engine.listRuntimeModels({ runtime: 'codex' })
      expect(snap1.codex.models[0]?.id).toBe('gpt-6-luna-v1')
      expect(codexCalls).toBe(1)

      // Cached call does NOT invoke adapter.listModels again
      const snap2 = await engine.listRuntimeModels({ runtime: 'codex' })
      expect(snap2.codex.models[0]?.id).toBe('gpt-6-luna-v1')
      expect(codexCalls).toBe(1)

      // Force refresh updates cache
      const snap3 = await engine.listRuntimeModels({ runtime: 'codex', refresh: true })
      expect(snap3.codex.models[0]?.id).toBe('gpt-6-luna-v2')
      expect(codexCalls).toBe(2)

      // 6. TeamCraftEngine.addMember persists reasoningEffort in SQLite
      const ws = await makeTempDir('tc-reasoning-ws-')
      const team = await engine.initTeam({ workspaceId: 'ws-re', name: 'RE Team', workspacePath: ws })
      const snapRoles = (await engine.getSnapshot(team.id)).roles
      const codexRole = snapRoles.find(r => r.config.runtime.allowed.includes('codex')) ?? snapRoles[0]!
      const added = await engine.addMember({
        teamId: team.id,
        roleId: codexRole.id,
        roleScope: codexRole.scope,
        runtime: 'codex',
        handle: 're-pm',
        modelOverride: 'gpt-6-luna-v2',
        reasoningEffort: 'xhigh',
        avatar: 'shiba',
      })
      expect(added.reasoningEffort).toBe('xhigh')
      expect(added.avatar).toBe('shiba')
      expect(engine.store.getMember(added.id)?.reasoningEffort).toBe('xhigh')
      expect(engine.store.getMember(added.id)?.avatar).toBe('shiba')
    } finally {
      await engine.stop()
    }
  })

  it('DSH adapter captures assistant output/usage/tools via session/event and never leaks message.final after an error turn', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const emit = (name: string, ...args: unknown[]) => {
      for (const fn of listeners.get(name) ?? []) fn(...args)
    }
    const fakeSession = { id: 'dsh-sess-events' }
    const fakeAgent = {
      id: 'dsh-sess-events',
      ctx: {},
      session: fakeSession,
      steer: () => {},
    }
    const fakeDshCtx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
      },
      agentPresets: {
        register: async () => async () => {},
        mount: async () => {},
        serviceFor: () => undefined,
      },
      tools: { schemas: () => [] },
      agents: {
        create: async () => ({ agent: fakeAgent, dispose: async () => {} }),
      },
      on: (name: string, fn: (...args: unknown[]) => void) => {
        const list = listeners.get(name) ?? []
        list.push(fn)
        listeners.set(name, list)
        return () => {
          const cur = listeners.get(name) ?? []
          listeners.set(name, cur.filter(x => x !== fn))
        }
      },
    }

    const runtimeDir = await makeTempDir('tc-dsh-events-')
    const adapter = new DshRuntimeAdapter({ ctx: fakeDshCtx as never })
    const role: LoadedRolePack = {
      id: 'pm',
      scope: 'global',
      packPath: runtimeDir,
      packHash: 'h-ev',
      config: {
        apiVersion: 'team-craft/v1',
        kind: 'Role',
        id: 'pm',
        name: 'PM',
        description: 'PM',
        charter: './AGENTS.md',
        runtime: { default: 'dsh', allowed: ['dsh'] },
        capabilities: { fs: 'read', shell: 'none', network: false, mcp: ['team'] },
        skills: { roots: ['./skills'], inheritWorkspaceSkills: false },
        workspace: { mode: 'readonly', branchPrefix: 'tc/', cleanup: 'keep' },
        budget: { maxTurnsPerRun: 4, maxTokensPerDay: 50000 },
      },
      charterContent: '# PM',
      mcp: { mcpServers: {} },
      skills: [],
      highRiskFlags: [],
    }
    const team: Team = { id: 't-ev', workspaceId: 'w-ev', name: 'T', workspacePath: runtimeDir, createdAt: new Date().toISOString() }
    const member: Member = {
      id: 'm-ev',
      teamId: team.id,
      roleId: role.id,
      roleScope: 'global',
      runtime: 'dsh',
      handle: 'pm',
      displayName: 'PM',
      state: 'idle',
      configHash: 'h-ev',
      configStale: false,
      consecutiveFailures: 0,
      todayTokens: 0,
      totalTokens: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    const mat = await adapter.materialize({
      team,
      member,
      role,
      worktreePath: runtimeDir,
      memberRootDir: runtimeDir,
      runtimeDir,
      stableInstructions: '# PM',
      resolveSecret: () => undefined,
    })
    const sess = await adapter.start({ team, member, role, materialized: mat })
    const collected: RuntimeEvent[] = []
    const reader = (async () => {
      for await (const ev of adapter.events(sess)) {
        collected.push(ev)
      }
    })()

    // Turn 1 fails with agent/error followed by agent/status(idle): must NOT emit message.final!
    await adapter.deliver(sess, { deliveryId: 'd1', runId: 'r1', messageIds: [], threadIds: ['th1'], prompt: 'fail turn' }, 'queue')
    emit('agent/error', { agent: fakeAgent, error: new Error('boom') })
    emit('agent/status', { agent: fakeAgent, status: 'idle' })

    // Turn 2 succeeds via session/event: must emit usage, tool.call, tool.result, and non-empty message.final
    await adapter.deliver(sess, { deliveryId: 'd2', runId: 'r2', messageIds: [], threadIds: ['th1'], prompt: 'ok turn' }, 'queue')
    emit('session/event', fakeSession, {
      type: 'tool/call',
      data: { callId: 'c1', name: 'tc_post', arguments: '{"body":"hello"}' },
    })
    emit('session/event', fakeSession, {
      type: 'tool/result',
      data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{"ok":true}' }] } },
    })
    emit('session/event', fakeSession, {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: 'Done posting PRD.' }] },
        usage: { inputTokens: 320, outputTokens: 85 },
      },
    })
    emit('session/event', fakeSession, {
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    })
    emit('agent/status', { agent: fakeAgent, status: 'idle' })

    await adapter.dispose(sess)
    await reader

    const finals = collected.filter(e => e.type === 'message.final')
    expect(finals).toEqual([{ type: 'message.final', text: 'Done posting PRD.' }])
    expect(collected.some(e => e.type === 'error')).toBe(true)
    expect(collected.some(e => e.type === 'usage' && e.inputTokens === 320 && e.outputTokens === 85)).toBe(true)
    expect(collected.some(e => e.type === 'tool.call' && e.name === 'tc_post')).toBe(true)
    expect(collected.some(e => e.type === 'tool.result' && e.id === 'c1' && e.ok === true)).toBe(true)
  })

  it('routes member-to-member tc_dm into Project Main Chat and avoids creating extra task threads', async () => {
    const dataDir = await makeTempDir('tc-clean-threads-data-')
    const wsDir = await makeTempDir('tc-clean-threads-ws-')
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'ack' })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
      agentMessageDeferMs: 0,
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-clean', name: 'CleanThreads', workspacePath: wsDir })
      const pm = await engine.addMember({ teamId: team.id, roleId: 'product-pm-expert', runtime: 'codex', handle: 'product' })
      const arch = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'architect' })

      const mainThread = engine.store.getMainThread(team.id)!
      expect(engine.store.listThreads(team.id).length).toBe(3) // main + product DM + architect DM

      // 1. Member-to-member tc_dm routes into Main Chat instead of creating DM: @product <-> @architect
      const dmPeerRes = await engine.executeToolCall(pm.id, 'tc_dm', {
        requestId: 'dm-peer-1',
        recipient: 'architect',
        body: 'Please review the PRD table',
      })
      expect(dmPeerRes.ok).toBe(true)
      expect((dmPeerRes as { ok: true; value: { threadId: string; routedToMain: boolean } }).value.threadId).toBe(mainThread.id)
      expect((dmPeerRes as { ok: true; value: { routedToMain: boolean } }).value.routedToMain).toBe(true)

      // 2. Member-to-human tc_dm posts into the member's own Human <-> Member DM thread (no duplicate DM thread)
      const dmHumanRes = await engine.executeToolCall(pm.id, 'tc_dm', {
        requestId: 'dm-human-1',
        recipient: 'human',
        body: 'Private status update for human',
      })
      expect(dmHumanRes.ok).toBe(true)
      expect((dmHumanRes as { ok: true; value: { threadId: string } }).value.threadId).toBe(pm.dmThreadId)

      // 3. Creating tasks via human API and tc_task_create binds to Main Chat and creates ZERO extra task threads
      const t1 = await engine.createTask({
        teamId: team.id,
        title: 'Human task',
        description: 'Desc',
        acceptance: 'Acc',
        ownerMemberId: pm.id,
      })
      expect(t1.threadId).toBe(mainThread.id)

      const t2Res = await engine.executeToolCall(pm.id, 'tc_task_create', {
        requestId: 'task-create-1',
        title: 'Agent task',
        description: 'Desc',
        acceptance: 'Acc',
        ownerHandle: arch.handle,
      })
      expect(t2Res.ok).toBe(true)

      const threadsAfter = engine.store.listThreads(team.id)
      expect(threadsAfter.length).toBe(3)
      expect(threadsAfter.some(th => th.kind === 'task')).toBe(false)
      expect(threadsAfter.some(th => th.title.includes('<->'))).toBe(false)
    } finally {
      await engine.stop()
    }
  })

  it('enforces role-based permission auto-allow with destructive redline and auto-expires timed-out approvals in Host', async () => {
    const baseRole = (caps: LoadedRolePack['config']['capabilities']): LoadedRolePack => ({
      id: 'role-test',
      scope: 'global',
      packPath: '/tmp/role-test',
      packHash: 'h',
      config: {
        apiVersion: 'team-craft/v1',
        kind: 'Role',
        id: 'role-test',
        name: 'Test Role',
        description: 'Test',
        charter: './AGENTS.md',
        runtime: { default: 'antigravity', allowed: ['antigravity'] },
        capabilities: caps,
        skills: { roots: ['./skills'], inheritWorkspaceSkills: false },
        workspace: { mode: 'worktree', branchPrefix: 'tc/', cleanup: 'keep' },
        budget: { maxTurnsPerRun: 8, maxTokensPerDay: 100000 },
      },
      charterContent: '# Test',
      mcp: { mcpServers: {} },
      skills: [],
      highRiskFlags: [],
    })

    const fullRole = baseRole({ fs: 'write', shell: 'full', network: true, mcp: ['team'] })
    const readonlyRole = baseRole({ fs: 'read', shell: 'readonly', network: false, mcp: ['team'] })
    const lockedRole = baseRole({ fs: 'read', shell: 'none', network: false, mcp: ['team'] })

    // 1. Non-destructive shell & fs_write auto-allowed for full-capability roles
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p1', kind: 'shell_exec', action: 'python -c "import openpyxl; print(1)"', summary: 'read xlsx', readOnly: false },
        fullRole,
      ),
    ).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p2', kind: 'fs_write', action: 'edit docs/prd.md', summary: 'edit', readOnly: false },
        fullRole,
      ),
    ).toBe(true)

    // 2. Destructive commands ALWAYS require manual approval even for shell=full
    expect(isDestructiveShellCommand('rm -rf /tmp/foo')).toBe(true)
    expect(isDestructiveShellCommand('git push origin main --force')).toBe(true)
    expect(isDestructiveShellCommand('Remove-Item -Recurse -Force ./build')).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p3', kind: 'shell_exec', action: 'git reset --hard HEAD~3', summary: 'reset', readOnly: false },
        fullRole,
      ),
    ).toBe(false)

    // 3. Readonly shell allows git status, blocks python -c; shell=none blocks all shell_exec
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p4', kind: 'shell_exec', action: 'git status', summary: 'status', readOnly: false },
        readonlyRole,
      ),
    ).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p5', kind: 'shell_exec', action: 'python -c "open(1)"', summary: 'py', readOnly: false },
        readonlyRole,
      ),
    ).toBe(false)
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'p6', kind: 'shell_exec', action: 'git status', summary: 'status', readOnly: false },
        lockedRole,
      ),
    ).toBe(false)

    // 4. Host immediately transitions approval to timed_out on permission.resolved and blocks late overwrite
    const dataDir = await makeTempDir('tc-appr-timeout-data-')
    const wsDir = await makeTempDir('tc-appr-timeout-ws-')
    const fakeAgy = new FakeRuntimeAdapter('antigravity', async (_session, _batch, queue) => {
      queue.push({
        type: 'permission.request',
        request: { id: 'perm-timeout-1', kind: 'shell_exec', action: 'rm -rf ./tmp', summary: 'rm', readOnly: false },
      })
      queue.push({
        type: 'permission.resolved',
        approvalId: 'perm-timeout-1',
        state: 'timed_out',
        reason: 'Approval timed out',
      })
      queue.push({
        type: 'error',
        error: { code: 'runtime/approval_timeout', category: 'timeout', message: 'Timed out', retryable: true },
      })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { antigravity: fakeAgy },
    })
    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-appr', name: 'ApprTeam', workspacePath: wsDir })
      const arch = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'antigravity', handle: 'arch' })
      await engine.postHumanMessage({ teamId: team.id, body: '@arch clean tmp' })

      for (let i = 0; i < 40; i++) {
        const runs = engine.store.listRuns(team.id, arch.id)
        if (runs[0]?.status === 'failed') break
        await new Promise(r => setTimeout(r, 25))
      }

      const snap = await engine.getSnapshot(team.id)
      const approval = snap.approvals.find(a => a.id === 'perm-timeout-1')
      expect(approval?.state).toBe('timed_out')

      // Late human decision on an already timed_out approval must NOT overwrite it to approved_always
      const afterLateClick = await engine.decideApproval({
        teamId: team.id,
        approvalId: 'perm-timeout-1',
        decision: 'approved_always',
      })
      expect(afterLateClick.state).toBe('timed_out')
    } finally {
      await engine.stop()
    }
  })

  it('sets default bundled role maxTokensPerDay to 10000000 and supports pausing, resuming, and removing paused tasks', async () => {
    const dataDir = await makeTempDir('tc-task-pause-data-')
    const wsDir = await makeTempDir('tc-task-pause-ws-')
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      queue.push({ type: 'message.final', text: 'resumed ok' })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-tp', name: 'TaskPause', workspacePath: wsDir })
      const snap0 = await engine.getSnapshot(team.id)
      // All bundled roles must have maxTokensPerDay = 10000000
      expect(snap0.roles.length).toBeGreaterThanOrEqual(20)
      for (const r of snap0.roles) {
        expect(r.config.budget.maxTokensPerDay).toBe(10_000_000)
      }

      const coder = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'coder' })
      const task = await engine.createTask({
        teamId: team.id,
        title: 'Build feature X',
        description: 'Implement feature X',
        acceptance: 'Tests pass',
        ownerMemberId: coder.id,
      })
      expect(task.status).toBe('in_progress')

      // Cannot delete an in_progress task directly
      await expect(engine.deleteTask({ teamId: team.id, taskId: task.id })).rejects.toThrow(/paused/i)

      // Pause in_progress task -> status becomes paused
      const paused = await engine.updateTask({ teamId: team.id, taskId: task.id, status: 'paused' })
      expect(paused.status).toBe('paused')

      // Resume paused task -> status returns to in_progress and wakes owner
      const resumed = await engine.updateTask({ teamId: team.id, taskId: task.id, status: 'in_progress' })
      expect(resumed.status).toBe('in_progress')

      // Pause again and permanently remove paused task
      await engine.updateTask({ teamId: team.id, taskId: task.id, status: 'paused' })
      await engine.deleteTask({ teamId: team.id, taskId: task.id })
      expect(engine.store.getTask(task.id)).toBeUndefined()
    } finally {
      await engine.stop()
    }
  })

  it('generates mode-specific PROJECT.md specs for code vs office workMode on initTeam and scanProjectSpec', async () => {
    const dataDir = await makeTempDir('tc-workmode-data-')
    const codeDir = await makeTempDir('tc-workmode-code-')
    const officeDir = await makeTempDir('tc-workmode-office-')

    await mkdir(join(codeDir, 'src'), { recursive: true })
    await writeFile(
      join(codeDir, 'package.json'),
      JSON.stringify({ name: 'demo-app', scripts: { build: 'tsc', test: 'vitest run' }, devDependencies: { typescript: '^5.0.0' } }),
      'utf8',
    )
    await writeFile(join(codeDir, 'src', 'index.ts'), 'export const hello = 1\n', 'utf8')

    await mkdir(join(officeDir, 'inputs'), { recursive: true })
    await mkdir(join(officeDir, 'deliverables'), { recursive: true })
    await writeFile(join(officeDir, 'inputs', 'proposal.docx'), 'mock docx', 'utf8')
    await writeFile(join(officeDir, 'deliverables', 'feature-tree.xlsx'), 'mock xlsx', 'utf8')

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: {},
    })

    await engine.start()
    try {
      const codeTeam = await engine.initTeam({
        workspaceId: 'ws-code',
        name: 'Code Project',
        workspacePath: codeDir,
        workMode: 'code',
        workflowTemplate: 'software-delivery',
      })
      const officeTeam = await engine.initTeam({
        workspaceId: 'ws-office',
        name: 'Office Project',
        workspacePath: officeDir,
        workMode: 'office',
        workflowTemplate: 'parallel-research',
      })

      const codeSnap = await engine.getSnapshot(codeTeam.id)
      const officeSnap = await engine.getSnapshot(officeTeam.id)

      expect(codeSnap.settings.workMode).toBe('code')
      expect(codeSnap.projectSpecContent).toContain('Code / Software Development (代码模式)')
      expect(codeSnap.projectSpecContent).toContain('Node.js / TypeScript')
      expect(codeSnap.projectSpecContent).toContain('npm run build')
      expect(codeSnap.projectSpecContent).toContain('Code, Quality & Verification Standards')

      expect(officeSnap.settings.workMode).toBe('office')
      expect(officeSnap.projectSpecContent).toContain('Office / Knowledge Work (办公模式)')
      expect(officeSnap.projectSpecContent).toContain('Word Documents (.docx)')
      expect(officeSnap.projectSpecContent).toContain('Spreadsheets (Excel / CSV)')
      expect(officeSnap.projectSpecContent).toContain('Content Quality, Formatting & Verification Standards')
      expect(officeSnap.projectSpecContent).not.toContain('Code, Quality & Verification Standards')

      // Rescanning preserves office workMode
      const rescanned = await engine.scanProjectSpec(officeTeam.id, false)
      expect(rescanned.content).toContain('Office / Knowledge Work')
      expect(rescanned.content).toContain('Spreadsheets (Excel / CSV)')
    } finally {
      await engine.stop()
    }
  })

  it('supports clearMemberQueue and cleans up task-bound pending deliveries on deleteTask', async () => {
    const dataDir = await makeTempDir('tc-clear-queue-data-')
    const wsDir = await makeTempDir('tc-clear-queue-ws-')
    let runCount = 0
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      runCount += 1
      queue.push({ type: 'message.final', text: 'executed' })
    })
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-cq', name: 'ClearQueue', workspacePath: wsDir })
      const prod = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'product' })
      const mainThreadId = (await engine.getSnapshot(team.id)).threads.find(th => th.kind === 'main')!.id
      await engine.setMemberState({ teamId: team.id, memberId: prod.id, state: 'paused' })

      // Simulate a backlog delivery that was already pending when the member entered paused state
      engine.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `del-backlog:${prod.id}`,
        opType: 'delivery/created',
        payload: {
          deliveryId: `del-backlog-${prod.id}`,
          memberId: prod.id,
          messageIds: [],
          threadIds: [mainThreadId],
          kind: 'review_feedback',
          priority: 0,
          sourceActor: 'human',
        },
      })
      const snapQueued = await engine.getSnapshot(team.id)
      const queuedMember = snapQueued.members.find(m => m.id === prod.id)
      expect(queuedMember?.pendingQueueCount).toBe(1)
      expect(queuedMember?.pendingBuckets).toHaveLength(1)
      expect(queuedMember?.pendingBuckets?.[0]?.priorityLabel).toBe('P0')
      expect(queuedMember?.pendingBuckets?.[0]?.fromHandles).toContain('human')

      // Clear member queue -> pendingQueueCount drops to 0/undefined and pendingBuckets clears
      const cleared = await engine.clearMemberQueue({ teamId: team.id, memberId: prod.id })
      expect(cleared.cleared).toBe(1)
      const snapCleared = await engine.getSnapshot(team.id)
      expect(snapCleared.members.find(m => m.id === prod.id)?.pendingQueueCount ?? 0).toBe(0)
      expect(snapCleared.members.find(m => m.id === prod.id)?.pendingBuckets ?? []).toHaveLength(0)

      await engine.setMemberState({ teamId: team.id, memberId: prod.id, state: 'idle' })
      await new Promise(r => setTimeout(r, 120))
      expect(runCount).toBe(0)

      // Create task with a pending delivery, pause it, and delete it -> task-bound delivery is also cleared
      await engine.setMemberState({ teamId: team.id, memberId: prod.id, state: 'paused' })
      const task = await engine.createTask({
        teamId: team.id,
        title: 'Removable task',
        description: 'desc',
        acceptance: 'done',
        ownerMemberId: prod.id,
      })
      engine.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `del-task-test:${task.id}`,
        opType: 'delivery/created',
        payload: {
          deliveryId: `del-task-test-${task.id}`,
          memberId: prod.id,
          messageIds: [],
          threadIds: [task.threadId],
          taskId: task.id,
          kind: 'task_assigned',
          priority: 1,
          sourceActor: 'human',
        },
      })
      await engine.updateTask({ teamId: team.id, taskId: task.id, status: 'paused' })
      await engine.deleteTask({ teamId: team.id, taskId: task.id })
      const remainingForTask = engine.store.listPendingDeliveries(team.id).filter(d => d.taskId === task.id)
      expect(remainingForTask).toHaveLength(0)
    } finally {
      await engine.stop()
    }
  })

  it('TeamBridgeMcpServer ignores all JSON-RPC notifications, negotiates protocolVersion, and handles discovery probes', async () => {
    const mcp = new TeamBridgeMcpServer({
      endpoint: 'http://127.0.0.1:9999',
      memberId: 'member-1',
      token: 'tok-test',
      allowedTools: ['tc_post', 'tc_task_update'],
    })

    // 1. Negotiates modern MCP protocolVersion and falls back for unknown versions
    const initModern = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    })) as { result: { protocolVersion: string } }
    expect(initModern.result.protocolVersion).toBe('2025-06-18')

    const initFallback = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2099-01-01' },
    })) as { result: { protocolVersion: string } }
    expect(initFallback.result.protocolVersion).toBe('2024-11-05')

    // 2. Notifications (no id or notifications/*) must NEVER produce error responses
    expect(await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined()
    expect(await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' })).toBeUndefined()
    expect(await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } })).toBeUndefined()
    expect(await mcp.handleMessage({ jsonrpc: '2.0', method: 'custom/notification' })).toBeUndefined()

    // 3. Standard MCP discovery probes succeed cleanly with empty lists
    const resList = (await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' })) as { result: { resources: unknown[] } }
    expect(resList.result.resources).toEqual([])
    const tplList = (await mcp.handleMessage({ jsonrpc: '2.0', id: 4, method: 'resources/templates/list' })) as { result: { resourceTemplates: unknown[] } }
    expect(tplList.result.resourceTemplates).toEqual([])
    const promptList = (await mcp.handleMessage({ jsonrpc: '2.0', id: 5, method: 'prompts/list' })) as { result: { prompts: unknown[] } }
    expect(promptList.result.prompts).toEqual([])
    const logRes = (await mcp.handleMessage({ jsonrpc: '2.0', id: 6, method: 'logging/setLevel', params: { level: 'info' } })) as { result: Record<string, unknown> }
    expect(logRes.result).toEqual({})

    // 4. Unknown request WITH id still returns JSON-RPC -32601 error
    const unknown = (await mcp.handleMessage({ jsonrpc: '2.0', id: 7, method: 'nonexistent/method' })) as { error: { code: number } }
    expect(unknown.error.code).toBe(-32601)
  })

  it('non-Git workspace omits fake HEAD branches on handoff/submit and supports waking or completing stuck in-progress tasks', async () => {
    const dataDir = await makeTempDir('tc-nongit-data-')
    const nonGitWs = await makeTempDir('tc-nongit-ws-')
    let wakeRunCount = 0
    const fakeCodex = new FakeRuntimeAdapter('codex', async (_session, _batch, queue) => {
      wakeRunCount++
      queue.push({ type: 'message.final', text: 'woken' })
    })

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({
        workspaceId: 'ws-nongit',
        name: 'Non-Git Team',
        workspacePath: nonGitWs,
        workMode: 'office',
      })
      const worker = await engine.addMember({
        teamId: team.id,
        roleId: 'insight-consultant',
        runtime: 'codex',
        handle: 'consultant',
      })
      expect(worker.worktree?.branch).toBe('')
      expect(worker.worktree?.base).toBe('')

      const snap0 = await engine.getSnapshot(team.id)
      expect(snap0.workspaceIsGitRepo).toBe(false)

      // Handing off to @human in a non-Git workspace must NOT record branch/sourceBranch = 'HEAD'
      const handoffRes = await engine.executeToolCall(worker.id, 'tc_handoff', {
        requestId: 'ho-nongit-1',
        toHandle: 'human',
        summary: 'All research closed out',
      })
      expect(handoffRes.ok).toBe(true)
      const createdTask = engine.store.listTasks(team.id)[0]!
      expect(createdTask.branch).toBeUndefined()
      expect(createdTask.sourceBranch).toBeUndefined()
      expect(createdTask.commitSha).toBeUndefined()
      expect(createdTask.sourceCommitSha).toBeUndefined()

      // Stuck in-progress task owned by an idle agent can be woken via updateTask({ wakeOwner: true })
      const stuckTask = await engine.createTask({
        teamId: team.id,
        title: 'Architecture review stuck in progress',
        description: 'Review docs',
        acceptance: 'Reply in main thread',
        ownerMemberId: worker.id,
      })
      expect(stuckTask.status).toBe('in_progress')

      await engine.updateTask({ teamId: team.id, taskId: stuckTask.id, wakeOwner: true })
      for (let i = 0; i < 40; i++) {
        if (wakeRunCount > 0) break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(wakeRunCount).toBe(1)

      // Human can directly mark a non-human in_progress task as done and cancel any pending task deliveries
      await engine.setMemberState({ teamId: team.id, memberId: worker.id, state: 'paused' })
      engine.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `del-stuck-done:${stuckTask.id}`,
        opType: 'delivery/created',
        payload: {
          deliveryId: `del-stuck-done-${stuckTask.id}`,
          memberId: worker.id,
          messageIds: [],
          threadIds: [stuckTask.threadId],
          taskId: stuckTask.id,
          kind: 'task_assigned',
          priority: 1,
          sourceActor: 'human',
        },
      })
      const finished = await engine.updateTask({ teamId: team.id, taskId: stuckTask.id, status: 'done' })
      expect(finished.status).toBe('done')
      expect(engine.store.listPendingDeliveries(team.id).filter(d => d.taskId === stuckTask.id)).toHaveLength(0)
    } finally {
      await engine.stop()
    }
  })

  it('Scheme A+B: parallel shared-dir runs support cooperative tc_file_lock leases & conflict auto-backup with zero impact on isolated Git worktrees', async () => {
    const dataDir = await makeTempDir('tc-parallel-data-')
    const nonGitDir = await makeTempDir('tc-parallel-nongit-')
    const gitRepoDir = await makeTempDir('tc-parallel-git-')

    execFileSync('git', ['init', '-b', 'main'], { cwd: gitRepoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitRepoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: gitRepoDir })
    await writeFile(join(gitRepoDir, 'README.md'), '# Initial Repo\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: gitRepoDir })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepoDir })

    await writeFile(join(nonGitDir, 'shared.xlsx'), 'v0-initial', 'utf8')

    const materializedAllowedTools = new Map<string, readonly string[]>()
    const deliveredPrompts = new Map<string, string>()
    const activeMembers = new Set<string>()
    let maxConcurrent = 0
    const started = new Map<string, () => void>()
    const releases = new Map<string, () => void>()
    const onRun = new Map<string, (session: RuntimeSession, batch: DeliveryBatch) => Promise<void>>()

    const waitStarted = (memberId: string) =>
      new Promise<void>(resolveWait => {
        if (activeMembers.has(memberId)) {
          resolveWait()
          return
        }
        started.set(memberId, resolveWait)
      })

    let engine!: TeamCraftEngine
    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      deliveredPrompts.set(session.memberId, batch.prompt)
      activeMembers.add(session.memberId)
      if (activeMembers.size > maxConcurrent) maxConcurrent = activeMembers.size
      started.get(session.memberId)?.()
      started.delete(session.memberId)
      const hook = onRun.get(session.memberId)
      if (hook) {
        await hook(session, batch)
      } else {
        await new Promise<void>(resolveRelease => {
          releases.set(session.memberId, resolveRelease)
        })
      }
      activeMembers.delete(session.memberId)
      queue.push({ type: 'message.final', text: 'done' })
    })
    const origMaterialize = fakeCodex.materialize.bind(fakeCodex)
    fakeCodex.materialize = async req => {
      materializedAllowedTools.set(req.member.id, req.allowedTbTools ?? [])
      return origMaterialize(req)
    }

    engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      // --- Part 1: Non-Git shared directory defaults to `parallel` ---
      const ngTeam = await engine.initTeam({
        workspaceId: 'ws-parallel-ng',
        name: 'Parallel Office',
        workspacePath: nonGitDir,
        workMode: 'office',
      })
      const a = await engine.addMember({ teamId: ngTeam.id, roleId: 'product-pm-expert', runtime: 'codex', handle: 'writer-a' })
      const b = await engine.addMember({ teamId: ngTeam.id, roleId: 'insight-consultant', runtime: 'codex', handle: 'writer-b' })

      // 1a. Both writable members start concurrently (maxConcurrent === 2), mount tc_file_lock/unlock, and get SharedFileLocks hint
      await engine.postHumanMessage({ teamId: ngTeam.id, body: '@writer-a @writer-b draft separate reviews' })
      await Promise.all([waitStarted(a.id), waitStarted(b.id)])
      expect(maxConcurrent).toBe(2)
      expect(materializedAllowedTools.get(a.id)).toContain('tc_file_lock')
      expect(materializedAllowedTools.get(a.id)).toContain('tc_file_unlock')
      expect(deliveredPrompts.get(a.id)).toContain('SharedFileLocks:')

      // 1b. Cooperative soft file lease: acquire -> conflict -> wait & immediate wakeup on unlock -> auto-release on run end
      const lockA = await engine.executeToolCall(a.id, 'tc_file_lock', { path: 'shared.xlsx', reason: 'Updating sheet' })
      expect(lockA.ok).toBe(true)
      expect((lockA as { ok: true; value: { acquired: boolean } }).value.acquired).toBe(true)

      const lockBFast = await engine.executeToolCall(b.id, 'tc_file_lock', { path: 'shared.xlsx', waitMs: 0 })
      expect(lockBFast.ok).toBe(true)
      expect((lockBFast as { ok: true; value: { acquired: boolean; heldBy: { handle: string } } }).value.acquired).toBe(false)
      expect((lockBFast as { ok: true; value: { heldBy: { handle: string } } }).value.heldBy.handle).toBe('writer-a')

      const lockBWaitPromise = engine.executeToolCall(b.id, 'tc_file_lock', { path: 'shared.xlsx', waitMs: 5000 })
      await new Promise(r => setTimeout(r, 40))
      const unlockA = await engine.executeToolCall(a.id, 'tc_file_unlock', { path: 'shared.xlsx' })
      expect(unlockA.ok).toBe(true)
      const lockBWaited = await lockBWaitPromise
      expect(lockBWaited.ok).toBe(true)
      expect((lockBWaited as { ok: true; value: { acquired: boolean } }).value.acquired).toBe(true)

      // Path traversal must be rejected
      const badPath = await engine.executeToolCall(a.id, 'tc_file_lock', { path: '../outside.txt' })
      expect(badPath.ok).toBe(false)

      // Different files edited concurrently -> zero conflict warnings & zero backup files created
      await writeFile(join(nonGitDir, 'review-a.md'), 'A notes', 'utf8')
      await writeFile(join(nonGitDir, 'review-b.md'), 'B notes', 'utf8')
      releases.get(a.id)?.()
      releases.get(b.id)?.()
      for (let i = 0; i < 60; i++) {
        if (
          engine.store.listRuns(ngTeam.id, a.id)[0]?.status === 'completed' &&
          engine.store.listRuns(ngTeam.id, b.id)[0]?.status === 'completed'
        ) break
        await new Promise(r => setTimeout(r, 25))
      }
      // Unreleased lease held by b must have been auto-released when b's run ended!
      expect(engine.fileLeases.listActiveLeases(nonGitDir)).toHaveLength(0)
      expect(
        engine.store.listMessages(ngTeam.id).some(m => m.body.includes('concurrent write conflict')),
      ).toBe(false)

      // 1c. Concurrent overwrite of the SAME file (shared.xlsx) -> preserves A's version in .team-craft/conflict-backups/ & alerts Main Chat
      await engine.postHumanMessage({ teamId: ngTeam.id, body: '@writer-a @writer-b edit shared workbook' })
      await Promise.all([waitStarted(a.id), waitStarted(b.id)])
      await writeFile(join(nonGitDir, 'shared.xlsx'), 'v1-from-writer-a', 'utf8')
      releases.get(a.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(ngTeam.id, a.id)[0]?.status === 'completed' && engine.store.listRuns(ngTeam.id, a.id).length >= 2) break
        await new Promise(r => setTimeout(r, 25))
      }
      // Small delay to ensure distinct mtime/size on Windows
      await new Promise(r => setTimeout(r, 30))
      await writeFile(join(nonGitDir, 'shared.xlsx'), 'v2-from-writer-b-overwrite', 'utf8')
      releases.get(b.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(ngTeam.id, b.id)[0]?.status === 'completed' && engine.store.listRuns(ngTeam.id, b.id).length >= 2) break
        await new Promise(r => setTimeout(r, 25))
      }

      const conflictMsgs = engine.store
        .listMessages(ngTeam.id)
        .filter(m => m.author === 'system' && m.body.includes('Shared-directory concurrent write conflict detected'))
      expect(conflictMsgs.length).toBeGreaterThanOrEqual(1)
      expect(conflictMsgs[0]!.body).toContain('shared.xlsx')
      expect(conflictMsgs[0]!.body).toContain('@writer-a')
      expect(conflictMsgs[0]!.body).toContain('@writer-b')
      expect(conflictMsgs[0]!.body).toContain('.team-craft/conflict-backups/')

      const backupDir = join(nonGitDir, '.team-craft', 'conflict-backups')
      const backupFiles = await readdir(backupDir)
      expect(backupFiles.length).toBeGreaterThanOrEqual(1)
      const preserved = await readFile(join(backupDir, backupFiles[0]!), 'utf8')
      expect(preserved).toBe('v1-from-writer-a')

      // --- Part 2: Independent Git worktree mode -> 100% zero impact ---
      const gitTeam = await engine.initTeam({
        workspaceId: 'ws-parallel-git',
        name: 'Git Worktree Repo',
        workspacePath: gitRepoDir,
      })
      const g1 = await engine.addMember({ teamId: gitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-1' })
      const g2 = await engine.addMember({ teamId: gitTeam.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev-2' })

      maxConcurrent = 0
      await engine.postHumanMessage({ teamId: gitTeam.id, body: '@dev-1 @dev-2 implement features' })
      await Promise.all([waitStarted(g1.id), waitStarted(g2.id)])
      expect(maxConcurrent).toBe(2)

      // Isolated worktree members MUST NOT mount tc_file_lock / tc_file_unlock or receive SharedFileLocks prompt section
      expect(materializedAllowedTools.get(g1.id)).toEqual([...TC_TOOL_NAMES])
      expect(materializedAllowedTools.get(g1.id)).not.toContain('tc_file_lock')
      expect(deliveredPrompts.get(g1.id)).not.toContain('SharedFileLocks:')

      // Direct tc_file_lock call on isolated worktree member is a clean no-op
      const isoLock = await engine.executeToolCall(g1.id, 'tc_file_lock', { path: 'README.md' })
      expect(isoLock.ok).toBe(true)
      expect((isoLock as { ok: true; value: { acquired: boolean; isolatedWorktree?: boolean } }).value.isolatedWorktree).toBe(true)

      // Editing README.md in both isolated worktrees produces ZERO conflict alerts and ZERO conflict-backups
      await writeFile(join(g1.worktree!.path, 'README.md'), '# Dev 1 change\n', 'utf8')
      await writeFile(join(g2.worktree!.path, 'README.md'), '# Dev 2 change\n', 'utf8')
      releases.get(g1.id)?.()
      releases.get(g2.id)?.()
      for (let i = 0; i < 60; i++) {
        if (
          engine.store.listRuns(gitTeam.id, g1.id)[0]?.status === 'completed' &&
          engine.store.listRuns(gitTeam.id, g2.id)[0]?.status === 'completed'
        ) break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(
        engine.store.listMessages(gitTeam.id).some(m => m.body.includes('concurrent write conflict')),
      ).toBe(false)
      await expect(readdir(join(gitRepoDir, '.team-craft', 'conflict-backups'))).rejects.toThrow()
    } finally {
      await engine.stop()
    }
  })

  it('smart hop guardrail distinguishes progress/fan-out/ping-pong/32-cap, falls back empty custom HumanGate, links Message.taskId, and unblocks dependent tasks on human approval', async () => {
    const dataDir = await makeTempDir('tc-smart-guard-data-')
    const wsDir = await makeTempDir('tc-smart-guard-ws-')
    const deliveredPrompts = new Map<string, string[]>()

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      const list = deliveredPrompts.get(session.memberId) ?? []
      list.push(batch.prompt)
      deliveredPrompts.set(session.memberId, list)
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      // 1. freeform & parallel-research default to exceptions_only
      const team = await engine.initTeam({
        workspaceId: 'ws-smart-guard',
        name: 'Smart Guard Team',
        workspacePath: wsDir,
        workflowTemplate: 'freeform',
      })
      expect(engine.store.getSettings(team.id).humanGateMode).toBe('exceptions_only')

      const wsDir2 = await makeTempDir('tc-smart-guard-ws2-')
      const researchTeam = await engine.initTeam({
        workspaceId: 'ws-smart-guard-2',
        name: 'Parallel Research Team',
        workspacePath: wsDir2,
        workflowTemplate: 'parallel-research',
      })
      expect(engine.store.getSettings(researchTeam.id).humanGateMode).toBe('exceptions_only')

      // Empty custom HumanGate falls back to Exceptions-Only in rendered policy
      await engine.updateSettings(team.id, {
        humanGateMode: 'custom',
        humanGateDescription: '   ',
        maxAutoHandoffHops: 8,
      })

      const pm = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'pm' })
      const dev = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'dev' })
      const qa = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'qa' })

      await engine.postHumanMessage({ teamId: team.id, body: '@pm check policy' })
      for (let i = 0; i < 60; i++) {
        if ((deliveredPrompts.get(pm.id)?.length ?? 0) >= 1 && engine.store.listRuns(team.id, pm.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }
      expect(deliveredPrompts.get(pm.id)![0]).toContain('Exceptions-Only Gate (auto-fallback because custom criteria are empty)')

      // 2. Objective progress resets noProgressHops (more than 8 progress steps succeed up to total safety cap 32)
      await engine.postHumanMessage({ teamId: team.id, body: 'reset hops for progress test' })
      for (let i = 1; i <= 10; i++) {
        const res = await engine.executeToolCall(pm.id, 'tc_task_create', {
          requestId: `prog-task-${i}`,
          title: `Progress Task ${i}`,
          ownerHandle: 'dev',
          notifyOwner: true,
        })
        expect(res.ok).toBe(true)
        if (!res.ok) throw new Error('expected ok')
        expect((res.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBeUndefined()
      }

      // Continue up to total fallback cap of 32: 10 already consumed, next 22 succeed (total=32), 33rd pauses with total_cap!
      for (let i = 11; i <= 32; i++) {
        const res = await engine.executeToolCall(pm.id, 'tc_task_create', {
          requestId: `prog-task-${i}`,
          title: `Progress Task ${i}`,
          ownerHandle: 'dev',
          notifyOwner: true,
        })
        expect(res.ok).toBe(true)
        if (!res.ok) throw new Error('expected ok')
        expect((res.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBeUndefined()
      }
      const cap33 = await engine.executeToolCall(pm.id, 'tc_task_create', {
        requestId: 'prog-task-33',
        title: 'Progress Task 33',
        ownerHandle: 'dev',
        notifyOwner: true,
      })
      expect(cap33.ok).toBe(true)
      if (!cap33.ok) throw new Error('expected ok')
      expect((cap33.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBe(true)
      const mainThreadId = engine.store.getMainThread(team.id)!.id
      expect(
        engine.store
          .listMessages(team.id, mainThreadId)
          .some(m => m.author === 'system' && m.body.includes('Auto-handoff total safety cap reached (32/32')),
      ).toBe(true)

      // 3. A <-> B alternating ping-pong without progress is caught at the 5th alternating bounce (before 8)
      await engine.postHumanMessage({ teamId: team.id, body: 'reset hops for ping-pong test' })
      const pp1 = await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'pp-1', body: '@dev ping 1' })
      const pp2 = await engine.executeToolCall(dev.id, 'tc_post', { requestId: 'pp-2', body: '@pm pong 1' })
      const pp3 = await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'pp-3', body: '@dev ping 2' })
      const pp4 = await engine.executeToolCall(dev.id, 'tc_post', { requestId: 'pp-4', body: '@pm pong 2' })
      const pp5 = await engine.executeToolCall(pm.id, 'tc_post', { requestId: 'pp-5', body: '@dev ping 3' })
      expect(pp1.ok && pp2.ok && pp3.ok && pp4.ok && pp5.ok).toBe(true)
      if (!pp4.ok || !pp5.ok) throw new Error('expected ok')
      expect((pp4.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBeUndefined()
      expect((pp5.value as { wakeupPausedByGuardrail?: boolean }).wakeupPausedByGuardrail).toBe(true)
      expect(
        engine.store
          .listMessages(team.id, mainThreadId)
          .some(m => m.author === 'system' && m.body.includes('Auto-handoff ping-pong guardrail triggered')),
      ).toBe(true)

      // 4. Message.taskId persisted on tc_handoff + human approval does NOT wake original owner AND auto-unblocks downstream dependsOn task
      await engine.postHumanMessage({ teamId: team.id, body: 'reset for dependency unlock test' })
      // Clear leftover pending deliveries from steps 2 & 3 and wait for dev's in-flight step-2 run to finish cleanly
      await engine.clearMemberQueue({ teamId: team.id, memberId: dev.id })
      await engine.clearMemberQueue({ teamId: team.id, memberId: pm.id })
      await engine.clearMemberQueue({ teamId: team.id, memberId: qa.id })
      for (let i = 0; i < 120; i++) {
        const devRan = (deliveredPrompts.get(dev.id)?.length ?? 0) >= 1
        const running = engine.store.listRuns(team.id).some(r => r.status === 'running' || r.status === 'starting')
        const pending = engine.store.listPendingDeliveries(team.id).length
        if (devRan && !running && pending === 0) break
        await new Promise(r => setTimeout(r, 25))
      }

      const t1Res = await engine.executeToolCall(pm.id, 'tc_task_create', {
        requestId: 'dep-t1',
        title: 'Upstream Design',
        ownerHandle: 'dev',
        reviewerHandle: 'human',
        notifyOwner: false,
      })
      expect(t1Res.ok).toBe(true)
      if (!t1Res.ok) throw new Error('expected ok')
      const t1Id = (t1Res.value as { task: { id: string } }).task.id

      const t2Res = await engine.executeToolCall(pm.id, 'tc_task_create', {
        requestId: 'dep-t2',
        title: 'Downstream QA',
        ownerHandle: 'qa',
        dependsOn: [t1Id],
        notifyOwner: false,
      })
      expect(t2Res.ok).toBe(true)
      if (!t2Res.ok) throw new Error('expected ok')
      const t2Id = (t2Res.value as { task: { id: string } }).task.id
      expect(engine.store.getTask(t2Id)?.status).toBe('open')

      const hoRes = await engine.executeToolCall(dev.id, 'tc_handoff', {
        requestId: 'dep-t1-handoff',
        toHandle: 'human',
        taskId: t1Id,
        summary: 'Upstream design ready for sign-off',
      })
      expect(hoRes.ok).toBe(true)
      const hoMsg = engine.store
        .listMessages(team.id, mainThreadId)
        .find(m => m.body.includes('Upstream design ready for sign-off'))
      expect(hoMsg?.taskId).toBe(t1Id)

      const devPromptsBefore = deliveredPrompts.get(dev.id)?.length ?? 0
      const qaPromptsBefore = deliveredPrompts.get(qa.id)?.length ?? 0

      await engine.reviewTask({
        teamId: team.id,
        taskId: t1Id,
        approved: true,
        reviewerActor: 'human',
        note: 'Approved upstream design',
      })

      for (let i = 0; i < 60; i++) {
        if ((deliveredPrompts.get(qa.id)?.length ?? 0) > qaPromptsBefore) break
        await new Promise(r => setTimeout(r, 25))
      }
      await new Promise(r => setTimeout(r, 150))

      // Original owner (dev) is NOT woken by default (and gets no pending delivery), while downstream owner (qa) IS unblocked and woken automatically
      expect(engine.store.listPendingDeliveries(team.id).filter(d => d.memberId === dev.id)).toHaveLength(0)
      expect(deliveredPrompts.get(dev.id)?.length ?? 0).toBe(devPromptsBefore)
      expect(engine.store.getTask(t2Id)?.status).toBe('in_progress')
      expect(deliveredPrompts.get(qa.id)?.length ?? 0).toBeGreaterThan(qaPromptsBefore)
      expect(deliveredPrompts.get(qa.id)!.at(-1)).toContain(t2Id)
    } finally {
      await engine.stop()
    }
  })

  it('routes peer-assigned tc_task_create submits back to assigner (not @human) and prevents SharedDirConflictTracker bystander false positives', async () => {
    const dataDir = await makeTempDir('tc-peer-submit-data-')
    const nonGitDir = await makeTempDir('tc-peer-submit-ws-')
    await writeFile(join(nonGitDir, 'master.xlsx'), 'v0', 'utf8')

    const deliveredPrompts = new Map<string, string[]>()
    const startedResolvers = new Map<string, () => void>()
    const startedFlags = new Set<string>()
    const releases = new Map<string, () => void>()
    let activeBehavior: ((memberId: string, queue: AsyncEventQueue<RuntimeEvent>) => Promise<void>) | undefined

    const waitStarted = (memberId: string) =>
      startedFlags.has(memberId)
        ? Promise.resolve()
        : new Promise<void>(resolveWait => {
            startedResolvers.set(memberId, resolveWait)
          })

    const fakeCodex = new FakeRuntimeAdapter('codex', async (session, batch, queue) => {
      const list = deliveredPrompts.get(session.memberId) ?? []
      list.push(batch.prompt)
      deliveredPrompts.set(session.memberId, list)
      if (activeBehavior) {
        await activeBehavior(session.memberId, queue)
      }
      await new Promise<void>(resolveRelease => {
        releases.set(session.memberId, resolveRelease)
        startedFlags.add(session.memberId)
        startedResolvers.get(session.memberId)?.()
        startedResolvers.delete(session.memberId)
      })
      queue.push({ type: 'message.final', text: 'Done.' })
    })

    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: { codex: fakeCodex },
    })

    await engine.start()
    try {
      const team = await engine.initTeam({
        workspaceId: 'ws-peer-submit',
        name: 'Peer Submit & Conflict Accuracy',
        workspacePath: nonGitDir,
        workflowTemplate: 'freeform',
      })
      const product = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'product' })
      const market = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'market' })
      const bystander = await engine.addMember({ teamId: team.id, roleId: 'senior-developer', runtime: 'codex', handle: 'bystander' })

      // 1. Peer-assigned task without explicit reviewerHandle defaults reviewer to creator (@product), NOT @human
      const peerCreate = await engine.executeToolCall(product.id, 'tc_task_create', {
        requestId: 'peer-c1',
        title: 'Market QA Review',
        ownerHandle: 'market',
        notifyOwner: false,
      })
      expect(peerCreate.ok).toBe(true)
      if (!peerCreate.ok) throw new Error('expected ok')
      const peerTask = (peerCreate.value as { task: { id: string; reviewerMemberId?: string } }).task
      expect(peerTask.reviewerMemberId).toBe(product.id)

      // Submitting this peer task notifies @product (NOT @human)
      const mainThreadId = engine.store.getMainThread(team.id)!.id
      const peerSubmit = await engine.executeToolCall(market.id, 'tc_task_update', {
        requestId: 'peer-s1',
        taskId: peerTask.id,
        action: 'submit',
        note: 'QA done',
      })
      expect(peerSubmit.ok).toBe(true)
      const submitNotices = engine.store
        .listMessages(team.id, mainThreadId)
        .filter(m => m.taskId === peerTask.id)
      expect(submitNotices.length).toBe(1)
      expect(submitNotices[0]!.mentions).toEqual(['product'])
      expect(submitNotices[0]!.body).toContain('@product')
      expect(submitNotices[0]!.body).not.toContain('@human')

      // Wait for product to finish its wake run from peerSubmit cleanly
      await waitStarted(product.id)
      releases.get(product.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, product.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      // Self-owned task with NO reviewer in exceptions_only mode auto-completes on submit without pinging @human
      const selfCreate = await engine.executeToolCall(market.id, 'tc_task_create', {
        requestId: 'self-c1',
        title: 'Self Checklist',
        ownerHandle: 'market',
        notifyOwner: false,
      })
      expect(selfCreate.ok).toBe(true)
      if (!selfCreate.ok) throw new Error('expected ok')
      const selfTaskId = (selfCreate.value as { task: { id: string } }).task.id
      const selfSubmit = await engine.executeToolCall(market.id, 'tc_task_update', {
        requestId: 'self-s1',
        taskId: selfTaskId,
        action: 'submit',
      })
      expect(selfSubmit.ok).toBe(true)
      expect(engine.store.getTask(selfTaskId)?.status).toBe('done')
      expect(
        engine.store
          .listMessages(team.id, mainThreadId)
          .some(m => m.taskId === selfTaskId && m.mentions.includes('human')),
      ).toBe(false)

      // 2. SharedDirConflictTracker: concurrent read-only/failed-write bystander & disjoint-file writer
      //    must produce ZERO false-positive conflict alerts or backups!
      startedFlags.clear()
      activeBehavior = async (memberId, queue) => {
        if (memberId === product.id) {
          queue.push({ type: 'tool.call', id: 'p-w1', name: 'write', inputDigest: JSON.stringify({ file_path: 'master.xlsx' }) })
          await writeFile(join(nonGitDir, 'master.xlsx'), 'v1-from-product', 'utf8')
          queue.push({ type: 'tool.result', id: 'p-w1', ok: true, summary: 'wrote master.xlsx' })
        } else if (memberId === market.id) {
          queue.push({ type: 'tool.call', id: 'm-w1', name: 'write', inputDigest: JSON.stringify({ file_path: 'market-review.md' }) })
          await writeFile(join(nonGitDir, 'market-review.md'), '# Market Review', 'utf8')
          queue.push({ type: 'tool.result', id: 'm-w1', ok: true, summary: 'wrote market-review.md' })
        } else if (memberId === bystander.id) {
          // Simulates @architect / @ppt-worker: read-only + failed edit
          queue.push({ type: 'tool.call', id: 'b-r1', name: 'read', inputDigest: JSON.stringify({ file_path: 'master.xlsx' }) })
          queue.push({ type: 'tool.result', id: 'b-r1', ok: true, summary: 'read ok' })
          queue.push({ type: 'tool.call', id: 'b-e1', name: 'File arch-review.md', inputDigest: 'edit' })
          queue.push({ type: 'tool.result', id: 'b-e1', ok: false, summary: 'permission denied' })
        }
      }

      await engine.postHumanMessage({ teamId: team.id, body: '@product @market @bystander work in parallel' })
      await Promise.all([waitStarted(product.id), waitStarted(market.id), waitStarted(bystander.id)])

      // Product finishes Run 1 (wrote master.xlsx v1) while market & bystander are still running
      releases.get(product.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, product.id).filter(r => r.status === 'completed').length >= 2) break
        await new Promise(r => setTimeout(r, 25))
      }

      // Bystander finishes (must NOT steal master.xlsx ownership in recentMap)
      releases.get(bystander.id)?.()
      for (let i = 0; i < 60; i++) {
        if (engine.store.listRuns(team.id, bystander.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      // Product starts Run 2 and updates ITS OWN master.xlsx to v2 while market is STILL running
      startedFlags.delete(product.id)
      activeBehavior = async (memberId, queue) => {
        if (memberId === product.id) {
          queue.push({ type: 'tool.call', id: 'p-w2', name: 'write', inputDigest: JSON.stringify({ file_path: 'master.xlsx' }) })
          await new Promise(r => setTimeout(r, 30))
          await writeFile(join(nonGitDir, 'master.xlsx'), 'v2-from-product-run2', 'utf8')
          queue.push({ type: 'tool.result', id: 'p-w2', ok: true, summary: 'wrote master.xlsx v2' })
        }
      }
      await engine.postHumanMessage({ teamId: team.id, body: '@product update master again' })
      await waitStarted(product.id)

      // Market finishes while product Run 2 holds explicit write on master.xlsx -> ZERO false conflict!
      releases.get(market.id)?.()
      releases.get(product.id)?.()
      for (let i = 0; i < 80; i++) {
        const running = engine.store.listRuns(team.id).some(r => r.status === 'running' || r.status === 'starting')
        if (!running && engine.store.listRuns(team.id, market.id)[0]?.status === 'completed') break
        await new Promise(r => setTimeout(r, 25))
      }

      const falseConflicts = engine.store
        .listMessages(team.id, mainThreadId)
        .filter(m => m.author === 'system' && m.body.includes('concurrent write conflict'))
      expect(falseConflicts).toHaveLength(0)
      await expect(readdir(join(nonGitDir, '.team-craft', 'conflict-backups'))).rejects.toThrow()
    } finally {
      await engine.stop()
    }
  })

  it('auto-allows team MCP tools in Antigravity/Codex, emits safe MCP annotations in TeamBridgeMcpServer, and supports danger-full-access Codex sandbox', async () => {
    // 1. TeamBridgeMcpServer tools/list declares explicit safe annotations (destructiveHint: false, openWorldHint: false)
    const bridge = new TeamBridgeMcpServer({
      endpoint: 'http://127.0.0.1:1',
      memberId: 'm-1',
      token: 'tok',
    })
    const listResp = await bridge.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = ((listResp?.result as { tools?: Array<{ name: string; annotations?: Record<string, unknown> }> })?.tools ?? [])
    const ctxTool = tools.find(t => t.name === 'tc_context')
    const postTool = tools.find(t => t.name === 'tc_post')
    expect(ctxTool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
    expect(postTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })

    // 2. Antigravity permission auto-allow recognizes Run mcp_team_tc_* & compound read-only PowerShell
    const archRole: LoadedRolePack = {
      id: 'software-architect',
      scope: 'global',
      packPath: '/tmp/software-architect',
      packHash: 'h-arch',
      config: {
        apiVersion: 'team-craft/v1',
        kind: 'Role',
        id: 'software-architect',
        name: 'Architect',
        description: 'Arch',
        charter: './AGENTS.md',
        runtime: {
          default: 'antigravity',
          allowed: ['dsh', 'codex', 'antigravity'],
          options: {
            codex: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
            antigravity: { commandExecutionPolicy: 'sandbox' },
          },
        },
        capabilities: { fs: 'write', shell: 'readonly', network: true, mcp: ['team'] },
        skills: { roots: ['./skills'], inheritWorkspaceSkills: true },
        workspace: { mode: 'shared', branchPrefix: 'tc/', cleanup: 'keep' },
        budget: { maxTurnsPerRun: 50, maxTokensPerDay: 10000000 },
      },
      charterContent: '# Arch',
      mcp: { mcpServers: {} },
      skills: [],
      highRiskFlags: [],
    }
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'a1', kind: 'other', action: 'Run mcp_team_tc_context', summary: 'Run mcp_team_tc_context', readOnly: false },
        archRole,
      ),
    ).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        { id: 'a2', kind: 'other', action: 'Run mcp_team_tc_post', summary: 'Run mcp_team_tc_post', readOnly: false },
        archRole,
      ),
    ).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        {
          id: 'a3',
          kind: 'shell_exec',
          action: 'Get-ChildItem -Path docs -Recurse | Select-Object FullName; Select-String -Path README.md -Pattern "^#"',
          summary: 'inspect docs',
          readOnly: false,
        },
        archRole,
      ),
    ).toBe(true)
    expect(
      isPermissionAutoAllowedByRole(
        {
          id: 'a4',
          kind: 'shell_exec',
          action: 'Get-ChildItem docs; Remove-Item -Recurse -Force docs',
          summary: 'destructive',
          readOnly: false,
        },
        archRole,
      ),
    ).toBe(false)

    // Dynamic ACP optionId matching
    expect(
      pickAcpPermissionOptionId(
        { options: [{ optionId: 'custom-allow-1', kind: 'allow_once' }, { optionId: 'custom-deny', kind: 'reject_once' }] },
        'allow_once',
      ),
    ).toBe('custom-allow-1')

    // 3. Codex server-initiated approval evaluation
    expect(evaluateCodexServerApproval('mcpServer/elicitation/request', { serverName: 'team' }, archRole)).toEqual({
      action: 'accept',
    })
    expect(evaluateCodexServerApproval('item/fileChange/requestApproval', {}, archRole)).toEqual({
      decision: 'acceptForSession',
    })
    expect(
      evaluateCodexServerApproval('item/commandExecution/requestApproval', { command: ['python', 'make_ppt.py'] }, archRole),
    ).toEqual({ decision: 'acceptForSession' })
    expect(
      evaluateCodexServerApproval(
        'item/commandExecution/requestApproval',
        { command: ['pwsh', '-c', 'Remove-Item -Recurse -Force ./docs'] },
        archRole,
      ),
    ).toEqual({ decision: 'decline' })

    // 4. DSH guard permits external MCP tool prefixes (mcp__tc-<member>-* / mcp__<server>__) while blocking conflicting team tools
    const dshAllow = new Set(['tc_context', 'read'])
    expect(isDshToolAllowedByGuard('mcp__tc-member-1-feishu__get_doc', dshAllow, 'member-1', ['feishu'])).toBe(true)
    expect(isDshToolAllowedByGuard('mcp__feishu__search_docs', dshAllow, 'member-1', ['feishu'])).toBe(true)
    expect(isDshToolAllowedByGuard('mcp__unknown__danger', dshAllow, 'member-1', ['feishu'])).toBe(false)
    expect(isDshToolAllowedByGuard('team_task_create', dshAllow, 'member-1', ['feishu'])).toBe(false)

    // 5. Antigravity materialize indexes role-specific skills into both agent.md and stableInstructions
    const agyRtDir = await makeTempDir('tc-agy-skill-rt-')
    const agyWsDir = await makeTempDir('tc-agy-skill-ws-')
    const agyRolesRoot = await makeTempDir('tc-agy-skill-roles-')
    const agyPptDir = join(agyRolesRoot, 'ppt-implement')
    const agySkillDir = join(agyPptDir, 'skills', 'deck-builder')
    await mkdir(agySkillDir, { recursive: true })
    await writeFile(join(agyPptDir, 'role.yaml'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'role.yaml'), 'utf8'), 'utf8')
    await writeFile(join(agyPptDir, 'AGENTS.md'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'AGENTS.md'), 'utf8'), 'utf8')
    await writeFile(join(agyPptDir, 'mcp.json'), '{"mcpServers":{}}\n', 'utf8')
    await writeFile(join(agySkillDir, 'SKILL.md'), '---\nname: deck-builder\ndescription: Slide deck generation skill\n---\n# Deck Builder\n', 'utf8')
    const roleStore = new RolePackStore(agyRolesRoot)
    const pptRole = (await roleStore.listEffectiveRoles()).find(r => r.id === 'ppt-implement')!
    expect(pptRole.skills.some(s => s.name === 'deck-builder')).toBe(true)
    const agyAdapter = new AntigravityRuntimeAdapter({ writeIntoWorktree: false })
    const agyMat = await agyAdapter.materialize({
      team: { id: 'team-agy-s', workspaceId: 'ws-agy-s', name: 'AgySkill', workspacePath: agyWsDir, createdAt: '' },
      member: {
        id: 'member-ppt-agy',
        teamId: 'team-agy-s',
        roleId: 'ppt-implement',
        roleScope: 'global',
        runtime: 'antigravity',
        handle: 'ppt',
        displayName: 'PPT',
        state: 'idle',
        configHash: pptRole.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: pptRole,
      worktreePath: agyWsDir,
      memberRootDir: agyRtDir,
      runtimeDir: agyRtDir,
      stableInstructions: pptRole.charterContent,
      resolveSecret: () => undefined,
    })
    expect(agyMat.configPreview).toContain('# Role-Specific Skills')
    expect(agyMat.configPreview).toContain('deck-builder')
    expect(String(agyMat.metadata.stableInstructions)).toContain('# Role-Specific Skills')
    expect(String(agyMat.metadata.stableInstructions)).toContain('deck-builder')

    // 6. extractMentions recognizes Markdown-wrapped @mentions (**@handle**, *@handle*, `@handle`, _@handle_, ~~@handle~~)
    //    while still ignoring email addresses
    expect(extractMentions('**@product V1.3.0 QA完成**，请 *@market* 和 `@ppt-worker` 以及 _@architect_、~~@consultant~~ 核对。')).toEqual([
      'product',
      'market',
      'ppt-worker',
      'architect',
      'consultant',
    ])
    expect(extractMentions('**@用户** 请确认；邮箱 alice@example.com / foo_bar@company.io / foo_@bar.com 不应触发')).toEqual([
      'human',
    ])
    expect(extractMentions('（@dev-1、@qa_2）：完成 @product.')).toEqual(['dev-1', 'qa_2', 'product'])
  })

  it('ClaudeRuntimeAdapter (2.1.356): parses version/auth/initialize models, builds strict MCP + effort spawn args, enforces tool permissions, and materializes zero-pollution skills', async () => {
    // 1. Version & auth parsers
    expect(parseClaudeVersionOutput('2.1.356 (Claude Code)\n')).toBe('2.1.356')
    expect(parseClaudeAuthStatusOutput('{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}')).toEqual({
      loggedIn: true,
      authMethod: 'oauth_token',
      apiProvider: 'firstParty',
    })

    // 2. Claude Code 2.1.356 `initialize` models parser preserves supportedEffortLevels and default model
    const claudeModels = parseClaudeInitializeModels({
      models: [
        {
          value: 'default',
          resolvedModel: 'deepseek-flash[1m]',
          displayName: 'Default (recommended)',
          description: 'Use default model',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        {
          value: 'opus',
          resolvedModel: 'deepseek-flash[1m]',
          displayName: 'deepseek-flash[1m]',
          description: 'Custom Opus model',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        {
          value: 'fable',
          resolvedModel: 'claude-fable-5-2',
          displayName: 'Fable',
          description: 'Fable 5.2',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        {
          value: 'deepseek-flash[1m]',
          resolvedModel: 'deepseek-flash[1m]',
          displayName: 'deepseek-flash[1m]',
          description: 'Custom model',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      ],
    })
    expect(claudeModels.map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault, efforts: m.supportedReasoningEfforts?.map(e => e.id) }))).toEqual([
      { id: 'opus', label: 'Opus (deepseek-flash[1m])', isDefault: undefined, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'fable', label: 'Fable', isDefault: undefined, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'deepseek-flash[1m]', label: 'deepseek-flash[1m]', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ])

    // 3. Materialize zero-pollution skills + mcp-config.json + system-prompt.md
    const wsDir = await makeTempDir('tc-claude-ws-')
    const rtDir = await makeTempDir('tc-claude-rt-')
    const claudeRolesRoot = await makeTempDir('tc-claude-roles-')
    const claudePptDir = join(claudeRolesRoot, 'ppt-implement')
    const claudeSkillDir = join(claudePptDir, 'skills', 'deck-builder')
    await mkdir(claudeSkillDir, { recursive: true })
    await writeFile(join(claudePptDir, 'role.yaml'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'role.yaml'), 'utf8'), 'utf8')
    await writeFile(join(claudePptDir, 'AGENTS.md'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'AGENTS.md'), 'utf8'), 'utf8')
    await writeFile(join(claudePptDir, 'mcp.json'), '{"mcpServers":{}}\n', 'utf8')
    await writeFile(join(claudeSkillDir, 'SKILL.md'), '---\nname: deck-builder\ndescription: Slide deck generation skill\n---\n# Deck Builder\n', 'utf8')
    const roleStore = new RolePackStore(claudeRolesRoot)
    const pptRole = (await roleStore.listEffectiveRoles()).find(r => r.id === 'ppt-implement')!
    expect(pptRole.config.runtime.allowed).toContain('claude')

    const bridgeSpec = {
      endpoint: 'http://127.0.0.1:45678',
      token: 'tok-claude-test',
      memberId: 'member-claude-1',
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages', 'bridge', 'lib', 'cli.js'),
      allowedTools: ['tc_post', 'tc_task_update'],
    }
    const mcpCfg = buildClaudeMcpConfig(pptRole, bridgeSpec)
    expect(mcpCfg.mcpServers.team).toBeTruthy()
    expect((mcpCfg.mcpServers.team as { env?: Record<string, string> }).env?.TC_BRIDGE_TOKEN).toBe('tok-claude-test')

    const claudeAdapter = new ClaudeRuntimeAdapter()
    const mat = await claudeAdapter.materialize({
      team: { id: 't-cl', workspaceId: 'w-cl', name: 'ClaudeTeam', workspacePath: wsDir, createdAt: '' },
      member: {
        id: 'member-claude-1',
        teamId: 't-cl',
        roleId: 'ppt-implement',
        roleScope: 'global',
        runtime: 'claude',
        handle: 'claude-ppt',
        displayName: 'Claude PPT',
        state: 'idle',
        modelOverride: 'fable',
        reasoningEffort: 'xhigh',
        configHash: pptRole.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: '',
        updatedAt: '',
      },
      role: pptRole,
      worktreePath: wsDir,
      memberRootDir: rtDir,
      runtimeDir: rtDir,
      stableInstructions: pptRole.charterContent,
      bridge: bridgeSpec,
      resolveSecret: () => undefined,
    })
    expect(mat.runtime).toBe('claude')
    expect(mat.managedWorktreePaths).toEqual([])
    expect(mat.configPreview).toContain('model = "fable"')
    expect(mat.configPreview).toContain('effort = "xhigh"')
    expect(String(mat.metadata.stableInstructions)).toContain('# Role-Specific Skills')
    expect(String(mat.metadata.stableInstructions)).toContain('deck-builder')

    // 4. Spawn args include stream-json, strict-mcp-config, effort, model, permission-prompt-tool stdio, and resume/session-id
    const freshArgs = buildClaudeSpawnArgs({
      sessionId: '11111111-1111-4111-8111-111111111111',
      resume: false,
      mcpConfigPath: String(mat.metadata.mcpConfigPath),
      systemPromptFile: String(mat.metadata.systemPromptFile),
      claudeRuntimeDir: String(mat.metadata.claudeDir),
      role: pptRole,
      permissionMode: 'acceptEdits',
      model: 'fable',
      reasoningEffort: 'xhigh',
    })
    expect(freshArgs).toContain('--input-format')
    expect(freshArgs).toContain('stream-json')
    expect(freshArgs).toContain('--strict-mcp-config')
    expect(freshArgs).toContain('--permission-prompt-tool')
    expect(freshArgs).toContain('--session-id')
    expect(freshArgs).toContain('--model')
    expect(freshArgs).toContain('fable')
    expect(freshArgs).toContain('--effort')
    expect(freshArgs).toContain('xhigh')
    expect(freshArgs).toContain('--allowedTools')
    expect(freshArgs).toContain('mcp__team__*')

    const resumeArgs = buildClaudeSpawnArgs({
      sessionId: '11111111-1111-4111-8111-111111111111',
      resume: true,
      mcpConfigPath: String(mat.metadata.mcpConfigPath),
      systemPromptFile: String(mat.metadata.systemPromptFile),
      claudeRuntimeDir: String(mat.metadata.claudeDir),
      role: pptRole,
      permissionMode: 'bypassPermissions',
    })
    expect(resumeArgs).toContain('--resume')
    expect(resumeArgs).toContain('--allow-dangerously-skip-permissions')

    // 5. Permission bridge auto-allows mcp__team__tc_* & in-scope tools, blocks destructive shell commands
    expect(evaluateClaudeToolPermission('mcp__team__tc_post', { body: 'hi' }, pptRole).autoAllow).toBe(true)
    expect(evaluateClaudeToolPermission('Edit', { file_path: 'deck.py' }, pptRole).autoAllow).toBe(true)
    expect(evaluateClaudeToolPermission('Bash', { command: 'rm -rf /tmp/foo' }, pptRole).autoAllow).toBe(false)
    expect(evaluateClaudeToolPermission('Bash', { command: 'git push --force origin main' }, pptRole).autoAllow).toBe(false)
  })

  it('TeamCraftEngine.updateMember enforces paused-only state, validates runtime, updates fields, and clears stale session binding', async () => {
    const dataDir = await makeTempDir('tc-edit-member-data-')
    const wsDir = await makeTempDir('tc-edit-member-ws-')
    const engine = new TeamCraftEngine({
      dataDir,
      bundledRolesDir: resolve(import.meta.dirname, '..', 'roles'),
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      adapters: {},
    })
    await engine.start()
    try {
      const team = await engine.initTeam({ workspaceId: 'ws-edit', name: 'EditMemberTest', workspacePath: wsDir })
      await engine.saveRolePack(team.id, {
        roleId: 'edit-qa',
        scope: 'project',
        mode: 'create',
        roleYamlText: `apiVersion: team-craft/v1
kind: Role
id: edit-qa
name: Edit QA
description: QA role for edit test
charter: ./AGENTS.md
runtime:
  default: codex
  allowed: [codex, claude]
capabilities:
  fs: read
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./.agents/skills]
  inheritWorkspaceSkills: true
workspace:
  mode: readonly
  branchPrefix: tc/
  cleanup: keep
budget:
  maxTurnsPerRun: 8
  maxTokensPerDay: 100000
`,
        charterText: '# Edit QA',
        mcpJsonText: '{"mcpServers":{}}',
      })

      const member = await engine.addMember({
        teamId: team.id,
        roleId: 'edit-qa',
        roleScope: 'project',
        runtime: 'codex',
        handle: 'qa-edit',
        displayName: 'QA Initial',
        avatar: 'fox',
      })

      // Attach a synthetic runtime binding to verify runtime change clears it
      engine.store.commitOp({
        teamId: team.id,
        actor: 'system',
        idempotencyKey: `bind-test:${member.id}`,
        opType: 'member/bound',
        payload: {
          memberId: member.id,
          binding: { runtime: 'codex', sessionId: 'codex-old-sess-1', createdAt: new Date().toISOString() },
        },
      })
      expect(engine.store.getMember(member.id)?.binding?.sessionId).toBe('codex-old-sess-1')

      // 1. Editing while idle must be rejected
      await expect(
        engine.updateMember({
          teamId: team.id,
          memberId: member.id,
          runtime: 'claude',
        }),
      ).rejects.toThrow(/must be paused/i)

      // 2. Pause member -> disallowed runtime still rejected
      await engine.setMemberState({ teamId: team.id, memberId: member.id, state: 'paused' })
      await expect(
        engine.updateMember({
          teamId: team.id,
          memberId: member.id,
          runtime: 'dsh',
        }),
      ).rejects.toThrow(/not allowed/i)

      // 3. Valid update on paused member succeeds and clears stale session binding
      const updated = await engine.updateMember({
        teamId: team.id,
        memberId: member.id,
        runtime: 'claude',
        displayName: 'Claude QA',
        modelOverride: 'fable',
        reasoningEffort: 'xhigh',
        avatar: 'alpaca',
      })
      expect(updated.state).toBe('paused')
      expect(updated.runtime).toBe('claude')
      expect(updated.displayName).toBe('Claude QA')
      expect(updated.modelOverride).toBe('fable')
      expect(updated.reasoningEffort).toBe('xhigh')
      expect(updated.avatar).toBe('alpaca')
      expect(updated.binding).toBeUndefined()

      // 4. Clearing modelOverride and reasoningEffort persists as undefined
      const cleared = await engine.updateMember({
        teamId: team.id,
        memberId: member.id,
        modelOverride: '',
        reasoningEffort: '',
      })
      expect(cleared.modelOverride).toBeUndefined()
      expect(cleared.reasoningEffort).toBeUndefined()
      expect(cleared.runtime).toBe('claude')
    } finally {
      await engine.stop()
    }
  })

  it('QoderRuntimeAdapter (1.1.108 ACP): parses version/status/ACP & CLI models, builds ACP spawn args + MCP servers, enforces tool permissions, and materializes zero-pollution skills', async () => {
    // 1. Version & status parsing
    expect(parseQoderVersionOutput('1.1.108\n')).toBe('1.1.108')
    expect(parseQoderStatusOutput('Version: 1.1.108\nAccount: Not logged in\n')).toEqual({
      version: '1.1.108',
      loggedIn: false,
    })
    expect(parseQoderStatusOutput('Version: 1.1.108\nAccount: dev@example.cn\n')).toEqual({
      version: '1.1.108',
      loggedIn: true,
      account: 'dev@example.cn',
    })
    expect(
      parseQoderStatusOutput(
        'Version: 1.2.4\nUsername: alice\nEmail: alice@example.com\nUser Type: enterprise\nLogin Method: browser\nAuth Source: local\n',
      ),
    ).toEqual({
      version: '1.2.4',
      loggedIn: true,
      account: 'alice',
    })
    expect(mapQoderPermissionModeToAcpModeId('accept_edits')).toBe('acceptEdits')
    expect(mapQoderPermissionModeToAcpModeId('bypass_permissions')).toBe('yolo')
    expect(mapQoderPermissionModeToAcpModeId('dont_ask')).toBe('dontAsk')

    // 2. ACP models + configOptions & CLI --list-models parsing
    const acpModels = parseQoderAcpModelsResult({
      models: {
        currentModelId: 'auto',
        availableModels: [
          { modelId: 'auto', name: 'Auto', description: 'Smart routing' },
          { modelId: 'Qwen3.8-Max', name: 'Qwen3.8-Max', description: 'Flagship' },
        ],
      },
      configOptions: [
        {
          id: 'reasoning_effort',
          category: 'thought_level',
          currentValue: 'high',
          options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }],
        },
      ],
    })
    expect(acpModels.map(m => m.id)).toEqual(['auto', 'Qwen3.8-Max'])
    expect(acpModels[0]!.isDefault).toBe(true)
    expect(acpModels[1]!.supportedReasoningEfforts?.map(e => e.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])

    const cliModels = parseQoderListModelsOutput(`
Default
  auto (default)  - Smart routing
New Models
  Qwen3.8-Max     - Flagship reasoning model
  DeepSeek-V4-Pro - Agentic coding model
`)
    expect(cliModels.map(m => m.id)).toEqual(['auto', 'Qwen3.8-Max', 'DeepSeek-V4-Pro'])
    expect(cliModels[0]!.isDefault).toBe(true)
    expect(QODER_CN_DEFAULT_MODELS.some(m => m.id === 'auto' && m.isDefault)).toBe(true)

    // 3. Zero-pollution materialization into external runtime dir
    const wsDir = await makeTempDir('tc-qoder-ws-')
    const rtDir = await makeTempDir('tc-qoder-rt-')
    const qoderRolesRoot = await makeTempDir('tc-qoder-roles-')
    const qoderPptDir = join(qoderRolesRoot, 'ppt-implement')
    const qoderSkillDir = join(qoderPptDir, 'skills', 'deck-builder')
    await mkdir(qoderSkillDir, { recursive: true })
    await writeFile(join(qoderPptDir, 'role.yaml'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'role.yaml'), 'utf8'), 'utf8')
    await writeFile(join(qoderPptDir, 'AGENTS.md'), await readFile(resolve(import.meta.dirname, '..', 'roles', 'ppt-implement', 'AGENTS.md'), 'utf8'), 'utf8')
    await writeFile(join(qoderPptDir, 'mcp.json'), '{"mcpServers":{}}\n', 'utf8')
    await writeFile(join(qoderSkillDir, 'SKILL.md'), '---\nname: deck-builder\ndescription: Slide deck generation skill\n---\n# Deck Builder\n', 'utf8')
    const store = new RolePackStore(qoderRolesRoot)
    const pptRole = (await store.listAllScopedRoles(wsDir, 'team-qoder')).find(r => r.id === 'ppt-implement')!
    expect(pptRole).toBeTruthy()
    expect(pptRole.config.runtime.allowed).toContain('qoder')

    const adapter = new QoderRuntimeAdapter()
    const bridgeSpec: BridgeConnectionSpec = {
      endpoint: 'http://127.0.0.1:41234',
      token: 'tok-qoder-test',
      memberId: 'mem-qoder-1',
      bridgeScriptPath: resolve(import.meta.dirname, '..', 'packages/bridge/src/cli.ts'),
      allowedTools: [...TC_TOOL_NAMES],
    }
    const mat = await adapter.materialize({
      team: { id: 'team-qoder', workspaceId: 'ws-qoder', name: 'QoderTeam', workspacePath: wsDir, createdAt: new Date().toISOString() },
      member: {
        id: 'mem-qoder-1',
        teamId: 'team-qoder',
        roleId: pptRole.id,
        roleScope: pptRole.scope,
        runtime: 'qoder',
        handle: 'qoder-ppt',
        displayName: 'Qoder PPT',
        state: 'idle',
        modelOverride: 'Qwen3.8-Max',
        reasoningEffort: 'xhigh',
        configHash: pptRole.packHash,
        configStale: false,
        consecutiveFailures: 0,
        todayTokens: 0,
        totalTokens: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      role: pptRole,
      worktreePath: wsDir,
      memberRootDir: rtDir,
      runtimeDir: rtDir,
      stableInstructions: pptRole.charterContent,
      bridge: bridgeSpec,
      resolveSecret: () => undefined,
    })
    expect(mat.runtime).toBe('qoder')
    expect(mat.managedWorktreePaths).toEqual([])
    expect(mat.configPreview).toContain('mode = "qoder-acp"')
    expect(mat.configPreview).toContain('model = "Qwen3.8-Max"')
    expect(mat.configPreview).toContain('reasoningEffort = "xhigh"')
    expect(String(mat.metadata.stableInstructions)).toContain('# Role-Specific Skills')
    expect(String(mat.metadata.stableInstructions)).toContain('deck-builder')

    // 4. Spawn args & ACP MCP servers
    const permMode = resolveQoderPermissionMode(pptRole)
    expect(permMode).toBe('accept_edits')
    const spawnArgs = buildQoderSpawnArgs({
      qoderRuntimeDir: String(mat.metadata.qoderRuntimeDir),
      permissionMode: permMode,
      model: 'Qwen3.8-Max',
      reasoningEffort: 'xhigh',
    })
    expect(spawnArgs).toContain('--acp')
    expect(spawnArgs).toContain('--add-dir')
    expect(spawnArgs).toContain('--permission-mode')
    expect(spawnArgs).toContain('accept_edits')
    expect(spawnArgs).toContain('--model')
    expect(spawnArgs).toContain('Qwen3.8-Max')
    expect(spawnArgs).toContain('--reasoning-effort')
    expect(spawnArgs).toContain('xhigh')

    const bypassArgs = buildQoderSpawnArgs({
      qoderRuntimeDir: String(mat.metadata.qoderRuntimeDir),
      permissionMode: 'bypass_permissions',
    })
    expect(bypassArgs).toContain('--dangerously-skip-permissions')

    const mcpServers = buildQoderAcpMcpServers(pptRole, bridgeSpec)
    expect(mcpServers.some(s => s.name === 'team')).toBe(true)

    // 5. Permission bridge auto-allows team MCP & in-scope fs writes, blocks destructive shell commands
    expect(
      isQoderPermissionAutoAllowed(
        { id: 'p1', kind: 'other', action: 'mcp__team__tc_post', summary: 'tc_post', readOnly: false },
        pptRole,
      ),
    ).toBe(true)
    expect(
      isQoderPermissionAutoAllowed(
        { id: 'p2', kind: 'fs_write', action: 'edit deck.py', summary: 'edit deck.py', readOnly: false },
        pptRole,
      ),
    ).toBe(true)
    expect(isQoderDestructiveShellCommand('rm -rf /tmp/foo')).toBe(true)
    expect(
      isQoderPermissionAutoAllowed(
        { id: 'p3', kind: 'shell_exec', action: 'rm -rf /tmp/foo', summary: 'rm -rf', readOnly: false },
        pptRole,
      ),
    ).toBe(false)
  })
})
