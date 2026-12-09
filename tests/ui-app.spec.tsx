// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_TEAM_SETTINGS, type TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { resolveUiLanguage, TeamBuddyApp, type TeamBuddyClientApi } from '@dsh-team-buddy/dsh-team-buddy/client'

afterEach(() => {
  cleanup()
})

function buildFixtureSnapshot(): TeamSnapshot {
  const now = new Date().toISOString()
  return {
    version: 5,
    team: { id: 'team-1', workspaceId: 'ws-1', name: 'Core Repo Team', workspacePath: 'F:\\repo', createdAt: now },
    teams: [{ id: 'team-1', workspaceId: 'ws-1', name: 'Core Repo Team', workspacePath: 'F:\\repo', createdAt: now }],
    members: [
      {
        id: 'member-1',
        teamId: 'team-1',
        roleId: 'reviewer',
        roleScope: 'project',
        runtime: 'dsh',
        handle: 'rev',
        displayName: 'Reviewer',
        state: 'idle',
        configHash: 'abc123',
        configStale: false,
        binding: { runtime: 'dsh', sessionId: 'dsh-sess-1', presetId: 'tb-member-1' },
        consecutiveFailures: 0,
        todayTokens: 500,
        createdAt: now,
        updatedAt: now,
      },
    ],
    threads: [
      { id: 'th-main', teamId: 'team-1', kind: 'main', title: 'Main Stream', participants: [], closed: false, createdAt: now, updatedAt: now },
      { id: 'th-sub', teamId: 'team-1', kind: 'discussion', title: 'Architecture Sync', participants: [], closed: false, createdAt: now, updatedAt: now },
    ],
    messages: [{ id: 'msg-1', teamId: 'team-1', threadId: 'th-main', author: 'human', body: 'Hello @rev', mentions: ['rev'], createdAt: now }],
    tasks: [],
    roles: [
      {
        id: 'reviewer',
        scope: 'project',
        packPath: 'F:\\repo\\.team-buddy\\roles\\reviewer',
        packHash: 'abc123',
        config: {
          apiVersion: 'team-buddy/v1',
          kind: 'Role',
          id: 'reviewer',
          name: 'Reviewer',
          description: 'Code reviewer',
          charter: './AGENTS.md',
          runtime: { default: 'dsh', allowed: ['dsh', 'codex', 'antigravity'] },
          capabilities: { fs: 'read', shell: 'readonly', network: false, mcp: ['team'] },
          skills: { roots: ['./.agents/skills'], inheritWorkspaceSkills: true },
          workspace: { mode: 'worktree', branchPrefix: 'tb/', cleanup: 'keep' },
          budget: { maxTurnsPerRun: 12, maxTokensPerDay: 200000 },
        },
        roleYamlText: 'apiVersion: team-buddy/v1\nkind: Role\nid: reviewer\nname: Reviewer\n',
        charterContent: '# Reviewer Charter',
        mcp: { mcpServers: {} },
        mcpJsonText: '{\n  "mcpServers": {}\n}\n',
        skills: [
          {
            name: 'project-guide',
            description: 'Guide',
            skillDir: 'F:\\repo\\.team-buddy\\roles\\reviewer\\.agents\\skills\\project-guide',
            skillFile: 'F:\\repo\\.team-buddy\\roles\\reviewer\\.agents\\skills\\project-guide\\SKILL.md',
            source: 'role',
            content: '---\nname: project-guide\n---\nGuide body',
          },
        ],
        highRiskFlags: [],
        archived: false,
      },
      {
        id: 'unused-role',
        scope: 'project',
        packPath: 'F:\\repo\\.team-buddy\\roles\\unused-role',
        packHash: 'def456',
        config: {
          apiVersion: 'team-buddy/v1',
          kind: 'Role',
          id: 'unused-role',
          name: 'Unused Role',
          description: 'Can be archived or deleted',
          charter: './AGENTS.md',
          runtime: { default: 'dsh', allowed: ['dsh'] },
          capabilities: { fs: 'read', shell: 'none', network: false, mcp: ['team'] },
          skills: { roots: ['./.agents/skills'], inheritWorkspaceSkills: true },
          workspace: { mode: 'readonly', branchPrefix: 'tb/', cleanup: 'keep' },
          budget: { maxTurnsPerRun: 10, maxTokensPerDay: 100000 },
        },
        charterContent: '# Unused',
        mcp: { mcpServers: {} },
        skills: [],
        highRiskFlags: [],
        archived: false,
      },
      {
        id: 'archived-role',
        scope: 'project',
        packPath: 'F:\\repo\\.team-buddy\\roles\\archived-role',
        packHash: 'ghi789',
        config: {
          apiVersion: 'team-buddy/v1',
          kind: 'Role',
          id: 'archived-role',
          name: 'Archived Role',
          description: 'Must not be selectable in Members',
          charter: './AGENTS.md',
          runtime: { default: 'dsh', allowed: ['dsh'] },
          capabilities: { fs: 'read', shell: 'none', network: false, mcp: ['team'] },
          skills: { roots: ['./.agents/skills'], inheritWorkspaceSkills: true },
          workspace: { mode: 'readonly', branchPrefix: 'tb/', cleanup: 'keep' },
          budget: { maxTurnsPerRun: 10, maxTokensPerDay: 100000 },
        },
        charterContent: '# Archived',
        mcp: { mcpServers: {} },
        skills: [],
        highRiskFlags: [],
        archived: true,
      },
    ],
    runs: [],
    approvals: [
      {
        id: 'apr-1',
        teamId: 'team-1',
        runId: 'run-1',
        memberId: 'member-1',
        kind: 'shell_exec',
        action: 'run_command',
        summary: 'Run pnpm test',
        state: 'pending',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: now,
      },
    ],
    settings: { ...DEFAULT_TEAM_SETTINGS },
    health: {
      dshVersion: '0.2.2-rc.5',
      dshCompatible: true,
      bridgeEndpoint: 'http://127.0.0.1:45678',
      sqlitePath: 'F:\\team-buddy.sqlite',
      sqliteOk: true,
      runtimes: {
        dsh: { runtime: 'dsh', available: true, version: '0.2.2-rc.5', capabilities: ['native-session'], checkedAt: now },
        codex: { runtime: 'codex', available: true, version: '0.171.0', capabilities: ['app-server'], checkedAt: now },
        antigravity: { runtime: 'antigravity', available: true, version: '1.5.25', capabilities: ['acp-v1'], checkedAt: now },
      },
    },
  }
}

function makeMockApi(snap: TeamSnapshot, overrides: Partial<TeamBuddyClientApi> = {}): TeamBuddyClientApi {
  return {
    listTeams: async () => [...snap.teams],
    initTeam: async () => snap.team,
    snapshot: async () => snap,
    addMember: async () => snap.members[0]!,
    setMemberState: async () => snap.members[0]!,
    renameMember: async req => ({ ...snap.members[0]!, displayName: req.displayName }),
    deleteMember: async () => {},
    rebuildMemberSession: async () => snap.members[0]!,
    createThread: async req => ({
      id: 'th-new',
      teamId: req.teamId,
      kind: req.kind ?? 'discussion',
      title: req.title,
      participants: ['human'],
      closed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    deleteThread: async () => {},
    postMessage: async () => snap.messages[0]!,
    createTask: async () => {
      throw new Error('unused')
    },
    updateTask: async () => {
      throw new Error('unused')
    },
    reviewTask: async () => {
      throw new Error('unused')
    },
    saveRolePack: async () => snap.roles[0]!,
    setRoleArchived: async () => snap.roles[1]!,
    deleteRolePack: async () => {},
    previewRolePack: async () => {
      throw new Error('unused')
    },
    listRunEvents: async () => [],
    cancelRun: async () => {},
    decideApproval: async () => snap.approvals[0]!,
    emergencyStop: async () => {},
    resumeScheduling: async () => {},
    updateSettings: async () => snap.settings,
    probeHealth: async () => snap.health,
    ensureProjectSession: async () => ({ sessionId: null }),
    openNativeSession: vi.fn(),
    ...overrides,
  }
}

describe('TeamBuddyApp Multi-Project Sidebar & Pages Web UI', () => {
  it('renders project sidebar (main + sub conversations), Team Management (Members/Roles/Runs), Tasks (with human member), Approvals, and Settings', async () => {
    const snap = buildFixtureSnapshot()
    const openNativeSession = vi.fn()
    const addMember = vi.fn(async req => ({
      ...snap.members[0]!,
      id: 'member-2',
      handle: req.handle,
      displayName: req.displayName ?? req.handle,
      modelOverride: req.modelOverride,
      memberScope: req.memberScope ?? 'project',
      dmThreadId: 'th-dm-member-2',
    }))
    const renameMember = vi.fn(async req => ({ ...snap.members[0]!, displayName: req.displayName }))
    const deleteMember = vi.fn(async () => {})
    const onLeaveTeamBuddy = vi.fn()
    const onToggleRightSidebar = vi.fn()
    const deleteThread = vi.fn(async () => {})
    const api = makeMockApi(snap, {
      openNativeSession,
      addMember,
      renameMember,
      deleteMember,
      deleteThread,
    })

    render(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1', onLeaveTeamBuddy, onToggleRightSidebar }))

    // Default conversation view shows Main Team Chat message, Back button, collapsible Projects section, and sub-conversation
    await waitFor(() => expect(screen.getByText('Hello @rev')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(screen.getAllByText(/Architecture Sync/).length).toBeGreaterThanOrEqual(1)

    // Conversation header has NO thread switcher, NO New Chat, NO Refresh, and HAS Right Sidebar toggle button
    expect(screen.queryByLabelText('Thread:')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ New Chat' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Right Sidebar' }))
    expect(onToggleRightSidebar).toHaveBeenCalledWith('team-1')

    // Main conversation cannot be deleted; non-main conversation shows permanent delete confirmation warning
    expect(screen.queryByRole('button', { name: 'Delete conversation Main Team Chat' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete conversation Architecture Sync' }))
    expect(screen.getByText(/permanently deleted and cannot be recovered/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Permanently' }))
    await waitFor(() => expect(deleteThread).toHaveBeenCalledWith({ teamId: 'team-1', threadId: 'th-sub' }))

    // Projects section can collapse and expand
    const toggleProjectsBtn = screen.getByRole('button', { name: 'Toggle Projects section' })
    fireEvent.click(toggleProjectsBtn)
    expect(toggleProjectsBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggleProjectsBtn)
    expect(toggleProjectsBtn.getAttribute('aria-expanded')).toBe('true')

    // Individual project card can collapse and hide its conversations, then expand again
    const toggleCardBtn = screen.getByRole('button', { name: 'Toggle conversations for Core Repo Team' })
    expect(toggleCardBtn.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggleCardBtn)
    expect(toggleCardBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggleCardBtn)
    expect(toggleCardBtn.getAttribute('aria-expanded')).toBe('true')

    // Per-project '+' icon button opens Create Member Modal, blocks duplicate handle 'rev', and creates unique member
    fireEvent.click(screen.getByRole('button', { name: 'New Member (Core Repo Team)' }))
    const handleInput = await screen.findByLabelText('Member Handle (unique)')
    fireEvent.change(handleInput, { target: { value: 'rev' } })
    expect(screen.getByText(/already exists/)).toBeTruthy()
    fireEvent.change(handleInput, { target: { value: 'coder-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Member' }))
    await waitFor(() => expect(addMember).toHaveBeenCalledWith(expect.objectContaining({ handle: 'coder-2', memberScope: 'project' })))

    // Navigate to Roles & Members: Roles tab is first and shown by default; top bar has no New Project / Refresh / Stop All
    fireEvent.click(screen.getByRole('button', { name: 'Roles & Members' }))
    expect(screen.queryByRole('button', { name: 'Stop All' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    expect(screen.getByText('3-Runtime Materialization Preview')).toBeTruthy()
    const archiveBtns = screen.getAllByRole('button', { name: 'Archive' }) as HTMLButtonElement[]
    expect(archiveBtns[0]?.disabled).toBe(true)
    expect(archiveBtns[1]?.disabled).toBe(false)
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!)
    const roleIdInput = screen.getByLabelText('Role ID') as HTMLInputElement
    expect(roleIdInput.disabled).toBe(true)
    expect(roleIdInput.value).toBe('reviewer')

    // Switch to Members sub-tab inside Roles & Members
    fireEvent.click(screen.getByRole('button', { name: /Members \(1\)/ }))
    const openBtn = await screen.findByRole('button', { name: 'Open Native Session' })
    fireEvent.click(openBtn)
    expect(openNativeSession).toHaveBeenCalledWith('dsh-sess-1')

    // Archived role is hidden from Members RolePack dropdown
    const roleSelect = screen.getByLabelText('RolePack') as HTMLSelectElement
    expect(roleSelect.innerHTML).toContain('Reviewer (reviewer)')
    expect(roleSelect.innerHTML).not.toContain('Archived Role (archived-role)')

    // Add Team Member form includes Display Name and Model Override fields
    fireEvent.change(screen.getByLabelText('Member handle'), { target: { value: 'impl-2' } })
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Impl Two' } })
    fireEvent.change(screen.getByLabelText('Model Override'), { target: { value: 'deepseek-reasoner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Member' }))
    await waitFor(() =>
      expect(addMember).toHaveBeenCalledWith(
        expect.objectContaining({
          handle: 'impl-2',
          displayName: 'Impl Two',
          modelOverride: 'deepseek-reasoner',
        }),
      ),
    )

    // Rename member display name via modal
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const renameDialogInput = await screen.findByDisplayValue('Reviewer')
    fireEvent.change(renameDialogInput, { target: { value: 'Senior Reviewer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(renameMember).toHaveBeenCalledWith({
        teamId: 'team-1',
        memberId: 'member-1',
        displayName: 'Senior Reviewer',
      }),
    )

    // Delete member shows permanent deletion confirmation warning and invokes deleteMember
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByText(/permanently deleted and cannot be recovered/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Permanently' }))
    await waitFor(() => expect(deleteMember).toHaveBeenCalledWith({ teamId: 'team-1', memberId: 'member-1' }))

    // Navigate to standalone Runs page from left sidebar
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }))
    expect(screen.getByText('No runs recorded yet.')).toBeTruthy()

    // Navigate to Task Board (verify Human option is available in Owner & Reviewer)
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }))
    expect(screen.getByText('Open (0)')).toBeTruthy()
    const ownerSelect = screen.getByLabelText('Task owner') as HTMLSelectElement
    expect(ownerSelect.innerHTML).toContain('User (You)')

    // Navigate to Approvals
    fireEvent.click(screen.getByRole('button', { name: /Approvals/ }))
    expect(screen.getByText('Run pnpm test')).toBeTruthy()

    // Navigate to Settings & Health
    fireEvent.click(screen.getByRole('button', { name: 'Settings & Health' }))
    expect(screen.getByText('Runtime Health')).toBeTruthy()
  })

  it('matches DSH locale: Chinese locales render Chinese, English and other locales render English', async () => {
    expect(resolveUiLanguage('zh')).toBe('zh')
    expect(resolveUiLanguage('zh-CN')).toBe('zh')
    expect(resolveUiLanguage('zh-TW')).toBe('zh')
    expect(resolveUiLanguage('en')).toBe('en')
    expect(resolveUiLanguage('en-US')).toBe('en')
    expect(resolveUiLanguage('ja')).toBe('en')
    expect(resolveUiLanguage('de')).toBe('en')
    expect(resolveUiLanguage('fr')).toBe('en')
    expect(resolveUiLanguage(undefined)).toBe('en')

    const snap = buildFixtureSnapshot()
    const api = makeMockApi(snap)

    const { rerender } = render(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1', locale: 'zh-CN' }))

    await waitFor(() => expect(screen.getByText('Hello @rev')).toBeTruthy())
    expect(screen.getByRole('button', { name: '角色与成员' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '运行日志' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '任务看板' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '设置与健康' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '角色与成员' }))
    expect(screen.getByRole('button', { name: /角色 \(3\)/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '全部停止' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /成员 \(1\)/ }))
    expect(await screen.findByRole('button', { name: '打开原生会话' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '设置与健康' }))
    expect(screen.getByText('运行时健康状态')).toBeTruthy()

    // Switching DSH language to a non-Chinese language (e.g. Japanese) falls back to English immediately
    rerender(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1', locale: 'ja' }))
    expect(screen.getByRole('button', { name: 'Roles & Members' })).toBeTruthy()
    expect(screen.getByText('Runtime Health')).toBeTruthy()
  })
})
