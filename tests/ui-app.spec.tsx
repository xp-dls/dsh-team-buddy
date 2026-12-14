// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
        dmThreadId: 'th-dm-1',
        consecutiveFailures: 0,
        todayTokens: 500,
        totalTokens: 1850,
        createdAt: now,
        updatedAt: now,
      },
    ],
    threads: [
      { id: 'th-main', teamId: 'team-1', kind: 'main', title: 'Main Stream', participants: [], closed: false, createdAt: now, updatedAt: now },
      { id: 'th-dm-1', teamId: 'team-1', kind: 'dm', title: 'rev', participants: ['human', 'member-1'], closed: false, createdAt: now, updatedAt: now },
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
          skills: { roots: ['./skills'], inheritWorkspaceSkills: true },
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
            skillDir: 'F:\\repo\\.team-buddy\\roles\\reviewer\\skills\\project-guide',
            skillFile: 'F:\\repo\\.team-buddy\\roles\\reviewer\\skills\\project-guide\\SKILL.md',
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
          skills: { roots: ['./skills'], inheritWorkspaceSkills: true },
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
          skills: { roots: ['./skills'], inheritWorkspaceSkills: true },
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
    tokenUsage: { todayTokens: 500, totalTokens: 2400 },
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
    removeTeam: async () => {},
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
    previewRolePack: async (_teamId, roleId, scope) => ({
      roleId,
      scope,
      dshPresetYaml: `id: tb-preview-${roleId}`,
      codexConfigPreview: `sandbox = "read-only"`,
      antigravityAgentMd: `name: tb-preview-${roleId}`,
      antigravityExcludeEntries: [],
      warnings: [],
    }),
    listRunEvents: async () => [],
    cancelRun: async () => {},
    decideApproval: async () => snap.approvals[0]!,
    emergencyStop: async () => {},
    resumeScheduling: async () => {},
    updateSettings: async () => snap.settings,
    getTaskDiff: async req => ({ taskId: req.taskId, diffText: '', truncated: false }),
    detectProjectVerificationCommands: async () => ({ commands: [] }),
    probeHealth: async () => snap.health,
    pickDirectory: async () => null,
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
    const createTask = vi.fn(async req => ({
      id: 'task-created-1',
      teamId: req.teamId,
      title: req.title,
      description: req.description,
      acceptance: req.acceptance,
      status: 'open' as const,
      ownerMemberId: req.ownerMemberId,
      reviewerMemberId: req.reviewerMemberId,
      workspaceMode: 'worktree' as const,
      threadId: 'th-task-created-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }))
    const setMemberState = vi.fn(async req => ({ ...snap.members[0]!, state: req.state }))
    const rebuildMemberSession = vi.fn(async () => snap.members[0]!)
    const removeTeam = vi.fn(async () => {})
    const updateSettings = vi.fn(async (_teamId: string, patch: Partial<TeamSnapshot['settings']>) => ({
      ...snap.settings,
      ...patch,
    }))
    const saveWorkflowTemplate = vi.fn(async req => ({
      id: 'tpl-mobile-agile',
      name: req.name,
      description: req.description ?? '',
      builtin: false,
      content: req.content,
      defaultHumanGateMode: req.defaultHumanGateMode,
      defaultHumanGateDescription: req.defaultHumanGateDescription,
      updatedAt: new Date().toISOString(),
    }))
    const deleteWorkflowTemplate = vi.fn(async () => {})
    const saveProjectSpec = vi.fn(async req => ({ content: req.content }))
    const scanProjectSpec = vi.fn(async () => ({
      content: '# Project Specification: Core Repo Team\n\n- src/\n- docs/\n',
      summary: {
        dirCount: 2,
        fileCount: 5,
        isGitRepo: true,
        detectedStack: ['Node.js / TypeScript'],
        detectedCommands: ['`npm test` — vitest run'],
      },
    }))
    const previewRolePack = vi.fn(async (_teamId: string, roleId: string, scope: 'project' | 'global') => ({
      roleId,
      scope,
      dshPresetYaml: `id: tb-preview-${roleId}`,
      codexConfigPreview: `sandbox = "read-only"`,
      antigravityAgentMd: `name: tb-preview-${roleId}`,
      antigravityExcludeEntries: [],
      warnings: [],
    }))
    const onLeaveTeamBuddy = vi.fn()
    const onToggleRightSidebar = vi.fn()
    const reviewTask = vi.fn(async req => ({
      id: req.taskId,
      teamId: req.teamId,
      title: 'Review & merge: Spec',
      description: 'Spec committed',
      acceptance: 'Verify',
      status: (req.approved ? 'done' : 'in_progress') as 'done' | 'in_progress',
      workspaceMode: 'worktree' as const,
      threadId: 'th-task-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }))
    const mergeTaskToMain = vi.fn(async req => ({
      id: req.taskId,
      teamId: req.teamId,
      title: 'Done Ready to Merge',
      description: 'Already approved',
      acceptance: 'Verify',
      status: 'done' as const,
      workspaceMode: 'worktree' as const,
      threadId: 'th-task-2',
      mergeCommitSha: 'abcdef123456',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }))
    const snapWithTasks: TeamSnapshot = {
      ...snap,
      tasks: [
        {
          id: 'task-review-1',
          teamId: 'team-1',
          title: 'Review & merge: Spec',
          description: 'Spec committed',
          acceptance: 'Verify',
          kind: 'review_merge',
          stage: 'review_merge',
          status: 'review',
          ownerMemberId: 'member-1',
          reviewerMemberId: 'human',
          sourceBranch: 'tb/team-1/member-1',
          sourceCommitSha: '1234567890abcdef',
          artifacts: ['docs/spec.md'],
          workspaceMode: 'worktree',
          threadId: 'th-task-1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'task-done-unmerged',
          teamId: 'team-1',
          title: 'Approved Feature Branch',
          description: 'Ready to merge',
          acceptance: 'Verify',
          kind: 'review_merge',
          status: 'done',
          ownerMemberId: 'member-1',
          reviewerMemberId: 'human',
          sourceBranch: 'tb/team-1/member-1',
          sourceCommitSha: 'fedcba0987654321',
          workspaceMode: 'worktree',
          threadId: 'th-task-2',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }
    const api = makeMockApi(snapWithTasks, {
      openNativeSession,
      addMember,
      renameMember,
      deleteMember,
      createTask,
      setMemberState,
      rebuildMemberSession,
      removeTeam,
      reviewTask,
      mergeTaskToMain,
      updateSettings,
      saveWorkflowTemplate,
      deleteWorkflowTemplate,
      saveProjectSpec,
      scanProjectSpec,
      previewRolePack,
    })

    render(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1', onLeaveTeamBuddy, onToggleRightSidebar }))

    // Default conversation view shows Main Team Chat message, Back button, collapsible Projects section, and sub-conversation
    await waitFor(() => expect(screen.getByText('Hello @rev')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(screen.getAllByText(/Architecture Sync/).length).toBeGreaterThanOrEqual(1)

    // Left sidebar navigation order places Project Specs below Roles & Members and above Tasks
    const nav = screen.getByRole('navigation', { name: 'Team Buddy navigation' })
    const navButtons = Array.from(nav.querySelectorAll('button')).map(btn => btn.textContent?.replace(/\d+$/, '').trim())
    expect(navButtons).toEqual(['Roles & Members', 'Project Specs', 'Tasks', 'Approvals', 'Runs', 'Settings & Health'])

    // Conversation header has NO thread switcher, NO New Chat, NO Refresh, and HAS Right Sidebar toggle button
    expect(screen.queryByLabelText('Thread:')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ New Chat' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Right Sidebar' }))
    expect(onToggleRightSidebar).toHaveBeenCalledWith('team-1')

    // Sidebar conversations have no Delete button; member DM thread exposes '...' menu with Pause, Rebuild Session, Rename, Archive
    expect(screen.queryByRole('button', { name: /Delete conversation/ })).toBeNull()
    const memberMenuBtn = screen.getByRole('button', { name: 'Member conversation actions for rev' })

    fireEvent.click(memberMenuBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }))
    await waitFor(() =>
      expect(setMemberState).toHaveBeenCalledWith({ teamId: 'team-1', memberId: 'member-1', state: 'paused' }),
    )

    fireEvent.click(memberMenuBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rebuild Session' }))
    await waitFor(() => expect(rebuildMemberSession).toHaveBeenCalledWith('team-1', 'member-1'))

    fireEvent.click(memberMenuBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const sidebarRenameInput = await screen.findByDisplayValue('Reviewer')
    fireEvent.change(sidebarRenameInput, { target: { value: 'Lead Reviewer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(renameMember).toHaveBeenCalledWith({
        teamId: 'team-1',
        memberId: 'member-1',
        displayName: 'Lead Reviewer',
      }),
    )

    fireEvent.click(memberMenuBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }))
    expect(screen.getByText(/restore it later via "Rebuild Session" in Roles & Members/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Archive Member' }))
    await waitFor(() =>
      expect(setMemberState).toHaveBeenCalledWith({ teamId: 'team-1', memberId: 'member-1', state: 'archived' }),
    )

    // Project header '...' menu exposes non-destructive Remove Project action with confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Project actions for Core Repo Team' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove Project' }))
    expect(screen.getByText(/only unlinks the working directory from Team Buddy metadata/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Project' }))
    await waitFor(() => expect(removeTeam).toHaveBeenCalledWith({ teamId: 'team-1' }))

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
    expect(screen.getByText('Today Tokens: 500')).toBeTruthy()
    expect(screen.getByText('Total Tokens: 2400')).toBeTruthy()
    expect(screen.getByText('Runtime Materialization Preview')).toBeTruthy()
    // Preview button removed; clicking the role row selects it and loads runtime materialization preview
    expect(screen.queryByRole('button', { name: 'Preview Materialization' })).toBeNull()
    const reviewerRow = screen.getByRole('button', { name: 'Reviewer (reviewer)' })
    fireEvent.click(reviewerRow)
    await waitFor(() => expect(previewRolePack).toHaveBeenCalledWith('team-1', 'reviewer', 'project'))
    expect(await screen.findByText('id: tb-preview-reviewer')).toBeTruthy()
    expect(reviewerRow.getAttribute('aria-pressed')).toBe('true')
    // Create RolePack is now opened via modal rather than rendered inline at the bottom
    expect(screen.queryByRole('form', { name: 'Create RolePack' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /\+ Create RolePack/ }))
    const createRoleDialog = screen.getByRole('dialog', { name: 'Create RolePack' })
    const yamlEditor = within(createRoleDialog).getByLabelText('role.yaml') as HTMLTextAreaElement
    const charterEditor = within(createRoleDialog).getByLabelText('AGENTS.md (Charter)') as HTMLTextAreaElement
    expect(yamlEditor.rows).toBe(16)
    expect(charterEditor.rows).toBe(16)
    expect(within(createRoleDialog).getByText('Role Skills (skills/<name>/SKILL.md)')).toBeTruthy()
    const createRoleIdInput = within(createRoleDialog).getByLabelText('Role ID') as HTMLInputElement
    expect(createRoleIdInput.disabled).toBe(false)
    expect(createRoleIdInput.value).toBe('custom-role')
    fireEvent.click(within(createRoleDialog).getByText('Cancel'))
    expect(screen.queryByRole('dialog', { name: 'Create RolePack' })).toBeNull()

    const archiveBtns = screen.getAllByRole('button', { name: 'Archive' }) as HTMLButtonElement[]
    expect(archiveBtns[0]?.disabled).toBe(true)
    expect(archiveBtns[1]?.disabled).toBe(false)
    // Clicking Edit opens an inline edit form directly beneath that role row
    const reviewerEditBtn = screen.getAllByRole('button', { name: 'Edit' })[0]!
    fireEvent.click(reviewerEditBtn)
    const inlineEditForm = screen.getByRole('form', { name: 'Edit RolePack: reviewer' })
    expect(reviewerRow.nextElementSibling).toBe(inlineEditForm)
    const editRoleIdInput = within(inlineEditForm).getByLabelText('Role ID') as HTMLInputElement
    expect(editRoleIdInput.disabled).toBe(true)
    expect(editRoleIdInput.value).toBe('reviewer')
    expect((within(inlineEditForm).getByLabelText('role.yaml') as HTMLTextAreaElement).rows).toBe(16)
    expect((within(inlineEditForm).getByLabelText('AGENTS.md (Charter)') as HTMLTextAreaElement).rows).toBe(16)

    fireEvent.click(within(inlineEditForm).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Edit RolePack: reviewer' })).toBeNull()

    // Switch to Members sub-tab inside Roles & Members
    fireEvent.click(screen.getByRole('button', { name: /Members \(1\)/ }))
    expect(screen.getByText('Today: 500 tokens')).toBeTruthy()
    expect(screen.getByText('Total: 1850 tokens')).toBeTruthy()
    expect(screen.getByText('Total Tokens: 1850')).toBeTruthy()
    const openBtn = await screen.findByRole('button', { name: 'Open Native Session' })
    fireEvent.click(openBtn)
    expect(openNativeSession).toHaveBeenCalledWith('dsh-sess-1')

    // Add Team Member form is now opened via modal rather than rendered inline
    expect(screen.queryByLabelText('Member handle')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Member/ }))
    const addMemberDialog = screen.getByRole('dialog', { name: 'Add Team Member' })

    // Archived role is hidden from Members RolePack searchable dropdown
    const roleTrigger = within(addMemberDialog).getByRole('combobox', { name: 'RolePack' })
    fireEvent.click(roleTrigger)
    const roleListbox = screen.getByRole('listbox', { name: 'RolePack' })
    expect(roleListbox.textContent).toContain('Reviewer')
    expect(roleListbox.textContent).not.toContain('Archived Role')
    fireEvent.click(within(roleListbox).getByRole('option', { name: /Reviewer/ }))

    // Add Team Member modal includes Display Name and Model Override fields
    fireEvent.change(within(addMemberDialog).getByLabelText('Member handle'), { target: { value: 'impl-2' } })
    fireEvent.change(within(addMemberDialog).getByLabelText('Display Name'), { target: { value: 'Impl Two' } })
    fireEvent.change(within(addMemberDialog).getByLabelText('Model Override'), { target: { value: 'deepseek-reasoner' } })
    fireEvent.click(within(addMemberDialog).getByRole('button', { name: 'Add Member' }))
    await waitFor(() =>
      expect(addMember).toHaveBeenCalledWith(
        expect.objectContaining({
          handle: 'impl-2',
          displayName: 'Impl Two',
          modelOverride: 'deepseek-reasoner',
        }),
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add Team Member' })).toBeNull())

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

    // Navigate to Task Board (verify Human option, Approve & Merge to Main, and Merge to Main actions)
    fireEvent.click(screen.getByRole('button', { name: /Tasks/ }))
    expect(screen.getByText('Open (0)')).toBeTruthy()
    // Create Task form is now presented via modal rather than inline
    expect(screen.queryByLabelText('Task owner')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /\+ Create Task/ }))
    const taskDialog = screen.getByRole('dialog', { name: 'Create Task' })
    const ownerSelect = within(taskDialog).getByLabelText('Task owner') as HTMLSelectElement
    expect(ownerSelect.innerHTML).toContain('User (You)')
    const descField = within(taskDialog).getByLabelText('Task description')
    const acceptanceField = within(taskDialog).getByLabelText('Acceptance criteria')
    expect(descField.tagName).toBe('TEXTAREA')
    expect(acceptanceField.tagName).toBe('TEXTAREA')
    fireEvent.change(within(taskDialog).getByLabelText('Task title'), { target: { value: 'Design Auth API' } })
    fireEvent.change(descField, { target: { value: 'Line 1\nLine 2 details' } })
    fireEvent.change(acceptanceField, { target: { value: '- Unit tests pass\n- Docs updated' } })
    fireEvent.click(within(taskDialog).getByRole('button', { name: 'Create Task' }))
    await waitFor(() =>
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: 'team-1',
          title: 'Design Auth API',
          description: 'Line 1\nLine 2 details',
          acceptance: '- Unit tests pass\n- Docs updated',
        }),
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Task' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Merge to Main' }))
    await waitFor(() =>
      expect(reviewTask).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: 'team-1',
          taskId: 'task-review-1',
          approved: true,
          mergeToMain: true,
        }),
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Merge to Main' }))
    await waitFor(() =>
      expect(mergeTaskToMain).toHaveBeenCalledWith({
        teamId: 'team-1',
        taskId: 'task-done-unmerged',
      }),
    )

    // Navigate to Approvals
    fireEvent.click(screen.getByRole('button', { name: /Approvals/ }))
    expect(screen.getByText('Run pnpm test')).toBeTruthy()

    // Navigate to Project Specs page: defaults to Project Spec tab (with rescan & save), second tab is Collaboration Spec
    fireEvent.click(screen.getByRole('button', { name: 'Project Specs' }))
    expect(screen.getByText('Project Specification (.team-buddy/PROJECT.md)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Rescan Workspace & Regenerate' }))
    await waitFor(() => expect(scanProjectSpec).toHaveBeenCalledWith({ teamId: 'team-1', persist: false }))
    const projectSpecEditor = screen.getByLabelText(
      'Project Specification (.team-buddy/PROJECT.md)',
    ) as HTMLTextAreaElement
    await waitFor(() => expect(projectSpecEditor.value).toContain('# Project Specification: Core Repo Team'))
    fireEvent.click(screen.getByRole('button', { name: 'Save Project Spec' }))
    await waitFor(() =>
      expect(saveProjectSpec).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: 'team-1',
          content: expect.stringContaining('# Project Specification: Core Repo Team'),
        }),
      ),
    )

    // Switch to Collaboration Spec sub-tab: switching template auto-updates playbook content,
    // selecting Custom clears playbook content, Global Workflow Templates board is removed,
    // and Human Confirmation Gate renders in its own inner card below the playbook
    fireEvent.click(screen.getByRole('button', { name: 'Collaboration Spec' }))
    expect(screen.getByText('Team Collaboration Workflow')).toBeTruthy()
    expect(screen.queryByText('Global Workflow Templates')).toBeNull()
    const templateSelect = screen.getByLabelText('Workflow Playbook Template') as HTMLSelectElement
    const playbookTextarea = screen.getByLabelText('Project Playbook (.team-buddy/WORKFLOW.md)') as HTMLTextAreaElement
    const humanGateHeading = screen.getByRole('heading', { name: 'Human Confirmation Gate' })
    expect(templateSelect.compareDocumentPosition(playbookTextarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(playbookTextarea.compareDocumentPosition(humanGateHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.change(templateSelect, { target: { value: 'custom' } })
    expect(playbookTextarea.value).toBe('')

    fireEvent.change(templateSelect, { target: { value: 'software-delivery' } })
    expect(playbookTextarea.value).toContain('Software Delivery Collaboration Playbook')

    fireEvent.change(screen.getByLabelText('Human Confirmation Gate'), { target: { value: 'custom' } })
    fireEvent.change(screen.getByLabelText('Natural-Language Human Confirmation Rules (optional in any mode)'), {
      target: { value: 'Confirm DB migrations and release merges with @human' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Collaboration Spec' }))
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        'team-1',
        expect.objectContaining({
          workflowTemplate: 'software-delivery',
          humanGateMode: 'custom',
          humanGateDescription: 'Confirm DB migrations and release merges with @human',
        }),
      ),
    )

    fireEvent.change(screen.getByLabelText('Template Name'), { target: { value: 'Mobile Agile Flow' } })
    fireEvent.change(screen.getByLabelText('Template Description (optional)'), {
      target: { value: 'Reusable mobile delivery checklist' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save as Global Template' }))
    await waitFor(() =>
      expect(saveWorkflowTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Mobile Agile Flow',
          description: 'Reusable mobile delivery checklist',
          defaultHumanGateMode: 'custom',
          defaultHumanGateDescription: 'Confirm DB migrations and release merges with @human',
        }),
      ),
    )

    // Navigate to Settings & Health: verify runtime settings & health only (specs live on Project Specs page)
    fireEvent.click(screen.getByRole('button', { name: 'Settings & Health' }))
    expect(screen.getByText('Runtime Health')).toBeTruthy()
    expect(screen.queryByText('Team Collaboration Workflow')).toBeNull()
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
    expect(screen.getByRole('button', { name: '项目规范' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '运行日志' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '任务看板' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '设置与健康' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '角色与成员' }))
    expect(screen.getByText('今日 Token：500')).toBeTruthy()
    expect(screen.getByText('总 Token：2400')).toBeTruthy()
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

  it('hides archived member DM sub-conversations from the left sidebar', async () => {
    const base = buildFixtureSnapshot()
    const snap: TeamSnapshot = {
      ...base,
      members: [{ ...base.members[0]!, state: 'archived' }],
    }
    const api = makeMockApi(snap)

    render(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1' }))
    await waitFor(() => expect(screen.getByText('Hello @rev')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Member conversation actions for rev' })).toBeNull()
    expect(screen.queryByRole('button', { name: /@ rev/ })).toBeNull()
  })

  it('uses native folder picker button with no default path when Add Working Directory Path is selected', async () => {
    const base = buildFixtureSnapshot()
    const pickDirectory = vi.fn(async () => 'F:\\picked-project')
    const initTeam = vi.fn(async req => ({
      id: 'team-picked',
      workspaceId: req.workspaceId,
      name: req.name,
      workspacePath: req.workspacePath,
      createdAt: new Date().toISOString(),
    }))
    const api = makeMockApi(base, {
      listTeams: async () => [],
      listWorkflowTemplates: async () => [
        {
          id: 'freeform',
          name: 'Freeform Collaboration',
          description: '',
          builtin: true,
          content: '# Freeform',
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'tpl-custom-agile',
          name: '公司标准敏捷流',
          description: '跨项目自定义模板',
          builtin: false,
          content: '# Agile',
          updatedAt: new Date().toISOString(),
        },
      ],
      pickDirectory,
      initTeam,
    })

    render(
      React.createElement(TeamBuddyApp, {
        api,
        locale: 'zh-CN',
        activeWorkspace: { id: 'ws-active', name: 'Active Repo', path: 'F:\\active-repo' },
        availableWorkspaces: [{ id: 'ws-active', name: 'Active Repo', path: 'F:\\active-repo' }],
      }),
    )

    // Wait for Init Workspace Team form
    await waitFor(() => expect(screen.getByText('初始化工作区团队')).toBeTruthy())

    // Workflow selector defaults to 'freeform' and also lists custom global templates
    const wfSelect = screen.getByLabelText('协作规范（初始化后可随时在「项目规范 → 协作规范」页修改）') as HTMLSelectElement
    expect(wfSelect.value).toBe('freeform')
    expect(wfSelect.innerHTML).toContain('公司标准敏捷流')

    // Label has no "（可选）" and custom option reads "添加工作目录路径"
    const wsSelect = screen.getByLabelText('快速选择 DSH 工作区') as HTMLSelectElement
    expect(screen.queryByText(/（可选）/)).toBeNull()
    expect(wsSelect.options[0]?.text).toBe('添加工作目录路径')
    expect(wsSelect.value).toBe('')

    // No default path prefilled; Workspace Path is rendered as a clickable folder picker button
    const pickerBtn = screen.getByRole('button', { name: '工作区路径' }) as HTMLButtonElement
    expect(pickerBtn.textContent).toContain('点击选择工作目录文件夹')
    expect(pickerBtn.textContent).not.toContain('F:\\active-repo')

    // Picking a DSH workspace shows its path, switching back to "添加工作目录路径" clears path & restores picker button
    fireEvent.change(wsSelect, { target: { value: 'ws-active' } })
    expect((screen.getByDisplayValue('F:\\active-repo') as HTMLInputElement).readOnly).toBe(true)
    fireEvent.change(wsSelect, { target: { value: '' } })
    const restoredPickerBtn = screen.getByRole('button', { name: '工作区路径' }) as HTMLButtonElement
    expect(restoredPickerBtn.textContent).toContain('点击选择工作目录文件夹')

    // Clicking the folder picker button invokes OS chooser, fills path & team name, chooses global template, and submits
    fireEvent.click(restoredPickerBtn)
    await waitFor(() => expect(pickDirectory).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(restoredPickerBtn.textContent).toContain('F:\\picked-project'))
    fireEvent.change(wfSelect, { target: { value: 'tpl-custom-agile' } })
    fireEvent.click(screen.getByRole('button', { name: '初始化团队' }))
    await waitFor(() =>
      expect(initTeam).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'picked-project',
          workspacePath: 'F:\\picked-project',
          workflowTemplate: 'tpl-custom-agile',
        }),
      ),
    )
  })

  it('supports Triad Contract verification settings in WorkflowPage and Evidence Review modal in TasksPage', async () => {
    const base = buildFixtureSnapshot()
    const now = new Date().toISOString()
    const updateSettings = vi.fn(async (_teamId: string, patch: Partial<TeamSnapshot['settings']>) => ({
      ...base.settings,
      ...patch,
    }))
    const getTaskDiff = vi.fn(async (req: { teamId: string; taskId: string }) => ({
      taskId: req.taskId,
      baseRef: 'main',
      targetRef: 'abc123456789',
      diffStat: {
        filesChanged: 2,
        insertions: 42,
        deletions: 5,
        files: [
          { path: 'src/auth.ts', insertions: 30, deletions: 5 },
          { path: 'tests/validator-auth.spec.ts', insertions: 12, deletions: 0 },
        ],
      },
      diffText: 'diff --git a/src/auth.ts b/src/auth.ts\n+export const verifyToken = () => true\n',
      truncated: false,
    }))
    const detectProjectVerificationCommands = vi.fn(async () => ({
      commands: ['npm run build', 'npm test'],
    }))

    const snapWithEvidence: TeamSnapshot = {
      ...base,
      tasks: [
        {
          id: 'task-triad-final',
          teamId: 'team-1',
          title: 'Final Audit: Auth Token Helper',
          description: 'Submit auth helper for human acceptance',
          acceptance: '1. verifyToken works\n2. Independent tests pass',
          kind: 'review_merge',
          stage: 'final_audit',
          status: 'review',
          ownerMemberId: 'member-1',
          reviewerMemberId: 'human',
          sourceBranch: 'tb/team-1/validator-1',
          sourceCommitSha: 'abc1234567890',
          workspaceMode: 'worktree',
          threadId: 'th-task-triad',
          verificationEvidence: {
            verifiedAt: now,
            verifiedBy: 'member-1',
            verifiedByHandle: 'validator-1',
            commitSha: 'abc1234567890',
            allPassed: true,
            commands: [
              { command: 'npm run build', exitCode: 0, passed: true, durationMs: 320, outputTail: 'build ok' },
              { command: 'npm test', exitCode: 0, passed: true, durationMs: 840, outputTail: '42 tests passed' },
            ],
            diffStat: {
              filesChanged: 2,
              insertions: 42,
              deletions: 5,
              files: [
                { path: 'src/auth.ts', insertions: 30, deletions: 5 },
                { path: 'tests/validator-auth.spec.ts', insertions: 12, deletions: 0 },
              ],
            },
            validatorTestFiles: ['tests/validator-auth.spec.ts'],
            checklist: [
              { item: 'verifyToken handles valid JWT', status: 'pass', evidence: 'tested in validator-auth.spec.ts' },
              { item: 'rejects expired token', status: 'pass', evidence: 'returns false on exp < now' },
            ],
            auditSummary: 'Implementation matches contract with zero scope drift; all Host verification checks passed.',
            risks: ['Clock skew tolerance currently fixed at 30s'],
          },
          createdAt: now,
          updatedAt: now,
        },
      ],
    }

    const api = makeMockApi(snapWithEvidence, {
      updateSettings,
      getTaskDiff,
      detectProjectVerificationCommands,
    })

    render(React.createElement(TeamBuddyApp, { api, initialTeamId: 'team-1' }))
    await waitFor(() => expect(screen.getByText('Hello @rev')).toBeTruthy())

    // 1. Open Project Specs -> Collaboration Spec, switch to Triad Contract, configure commands + checkbox + debate rounds
    fireEvent.click(screen.getByRole('button', { name: 'Project Specs' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Collaboration Spec' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Collaboration Spec' }))

    const tplSelect = screen.getByLabelText('Workflow Playbook Template') as HTMLSelectElement
    fireEvent.change(tplSelect, { target: { value: 'triad-contract' } })

    await waitFor(() => expect(screen.getByLabelText(/Objective Verification Commands/)).toBeTruthy())
    const cmdsArea = screen.getByLabelText(/Objective Verification Commands/) as HTMLTextAreaElement
    await waitFor(() => expect(cmdsArea.value).toContain('npm run build'))
    fireEvent.change(cmdsArea, { target: { value: 'npm run typecheck\nnpm test' } })
    const reqTestsCheckbox = screen.getByLabelText(/Require independent Validator test files/) as HTMLInputElement
    expect(reqTestsCheckbox.checked).toBe(true)
    const maxDebateInput = screen.getByLabelText(/Max Intra-Role Debate Rounds/) as HTMLInputElement
    fireEvent.change(maxDebateInput, { target: { value: '3' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save Collaboration Spec' }))
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        'team-1',
        expect.objectContaining({
          workflowTemplate: 'triad-contract',
          verificationCommands: ['npm run typecheck', 'npm test'],
          requireValidatorTests: true,
          maxDebateRounds: 3,
        }),
      ),
    )

    // 2. Open Tasks Board -> verify trust badges and Evidence Review modal
    fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }))
    await waitFor(() => expect(screen.getByText('Final Audit: Auth Token Helper')).toBeTruthy())
    expect(screen.getByText('Verify PASS (2/2)')).toBeTruthy()
    expect(screen.getByText('2 files +42/-5')).toBeTruthy()
    expect(screen.getByText('Checklist 2/2')).toBeTruthy()
    expect(screen.getByText('1 validator test(s)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Inspect Evidence / Diff' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Implementation matches contract/)).toBeTruthy()
    expect(within(dialog).getByText(/Clock skew tolerance currently fixed at 30s/)).toBeTruthy()
    expect(within(dialog).getByText('verifyToken handles valid JWT')).toBeTruthy()
    expect(within(dialog).getByText('npm run build')).toBeTruthy()
    expect(within(dialog).getByText('Independent Validator Tests: tests/validator-auth.spec.ts')).toBeTruthy()
    await waitFor(() => expect(getTaskDiff).toHaveBeenCalledWith({ teamId: 'team-1', taskId: 'task-triad-final' }))
    await waitFor(() => expect(within(dialog).getByText(/verifyToken = \(\) => true/)).toBeTruthy())
  })
})
