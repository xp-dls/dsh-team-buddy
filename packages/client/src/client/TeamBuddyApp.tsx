import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { TeamSnapshot, WorkMode } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { DshWorkspaceChoice, TeamBuddyClientApi, TeamBuddyPage } from './types.js'
import { I18nProvider, resolveUiLanguage, useI18n } from './i18n.js'
import { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
import { TeamBuddySidebar } from './TeamBuddySidebar.js'
import { StreamPage } from './pages/StreamPage.js'
import { TeamManagementPage } from './pages/TeamManagementPage.js'
import { WorkflowPage, formatWorkflowTemplateLabel } from './pages/WorkflowPage.js'
import { RunsPage } from './pages/RunsPage.js'
import { TasksPage } from './pages/TasksPage.js'
import { ApprovalsPage } from './pages/ApprovalsPage.js'
import { SettingsPage } from './pages/SettingsPage.js'
import { CLIENT_BUILTIN_WORKFLOW_RECORDS, filterTemplatesForWorkMode } from './workflow-presets.js'
import styles from './styles.module.css'

export interface TeamBuddyAppProps {
  readonly api: TeamBuddyClientApi
  readonly initialTeamId?: string
  readonly activeWorkspace?: DshWorkspaceChoice
  readonly availableWorkspaces?: readonly DshWorkspaceChoice[]
  /** Active locale id from DSH (e.g. 'zh', 'zh-CN', 'en', 'ja'). Chinese maps to zh; all others map to en. */
  readonly locale?: string
  /** Shared navigation & data stores when mounted inside DSH's multi-slot shell. */
  readonly navigation?: TeamBuddyNavigation
  readonly dataStore?: TeamBuddyDataStore
  /** True when the left sidebar is mounted into DSH's `sidebar.workspaces` slot. */
  readonly embeddedInDshSidebar?: boolean
  readonly rightSidebarOpen?: boolean
  readonly onToggleRightSidebar?: (teamId: string) => void
  readonly onOpenConversation?: (teamId: string, threadId: string) => void
  readonly onSelectPage?: (page: TeamBuddyPage) => void
  readonly onLeaveTeamBuddy?: () => void
}

export function TeamBuddyApp(props: TeamBuddyAppProps): React.ReactElement {
  const lang = resolveUiLanguage(props.locale)
  return (
    <I18nProvider lang={lang}>
      <TeamBuddyAppInner {...props} />
    </I18nProvider>
  )
}

function TeamBuddyAppInner({
  api,
  initialTeamId,
  availableWorkspaces,
  navigation: providedNav,
  dataStore: providedStore,
  embeddedInDshSidebar = false,
  rightSidebarOpen = false,
  onToggleRightSidebar,
  onOpenConversation,
  onSelectPage,
  onLeaveTeamBuddy,
}: TeamBuddyAppProps): React.ReactElement {
  const { t } = useI18n()

  const localNav = useMemo(
    () =>
      providedNav ??
      new TeamBuddyNavigation({
        mode: 'team-buddy',
        page: 'conversation',
        activeTeamId: initialTeamId ?? '',
      }),
    [providedNav, initialTeamId],
  )
  const localStore = useMemo(() => providedStore ?? new TeamBuddyDataStore(api), [providedStore, api])

  const nav = useSyncExternalStore(localNav.subscribe, localNav.getSnapshot, localNav.getSnapshot)
  const data = useSyncExternalStore(localStore.subscribe, localStore.getSnapshot, localStore.getSnapshot)

  const [selectedWsId, setSelectedWsId] = useState<string>('')
  const [initNameEdited, setInitNameEdited] = useState(false)
  const [initName, setInitName] = useState(t('defaultTeamName'))
  const [initPath, setInitPath] = useState('')
  const [initWorkMode, setInitWorkMode] = useState<WorkMode>('code')
  const [initWorkflowTemplate, setInitWorkflowTemplate] = useState('freeform')
  const [initVerificationCommandsText, setInitVerificationCommandsText] = useState('')
  const [initVerificationEdited, setInitVerificationEdited] = useState(false)
  const [initRequireValidatorTests, setInitRequireValidatorTests] = useState(false)
  const [detectingInitCommands, setDetectingInitCommands] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)

  useEffect(() => {
    if (!initNameEdited && !selectedWsId && !initPath) {
      setInitName(t('defaultTeamName'))
    }
  }, [initNameEdited, initPath, selectedWsId, t])

  useEffect(() => {
    if (nav.showNewProjectModal) {
      setSelectedWsId('')
      setInitName(t('defaultTeamName'))
      setInitNameEdited(false)
      setInitPath('')
      setInitWorkMode('code')
      setInitWorkflowTemplate('freeform')
      setInitVerificationCommandsText('')
      setInitVerificationEdited(false)
      setInitRequireValidatorTests(false)
      setFormError(null)
    }
  }, [nav.showNewProjectModal, t])

  useEffect(() => {
    if (initWorkflowTemplate !== 'triad-contract') return
    if (initWorkMode === 'office') return
    if (!initPath.trim() || initVerificationEdited) return
    if (typeof api.detectProjectVerificationCommands !== 'function') return
    let cancelled = false
    setDetectingInitCommands(true)
    void api
      .detectProjectVerificationCommands({ workspacePath: initPath.trim() })
      .then(res => {
        if (cancelled) return
        const cmds = res?.commands ?? []
        setInitVerificationCommandsText(cmds.join('\n'))
        setInitRequireValidatorTests(cmds.length > 0)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setDetectingInitCommands(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, initPath, initWorkMode, initWorkflowTemplate, initVerificationEdited])

  useEffect(() => {
    void localStore.refreshAll()
  }, [localStore])

  const allSnapshots: TeamSnapshot[] = data.teams
    .map(team => data.snapshots[team.id])
    .filter((s): s is TeamSnapshot => s !== undefined)

  const activeTeamId = nav.activeTeamId || initialTeamId || data.teams[0]?.id || ''
  const activeSnapshot = data.snapshots[activeTeamId] ?? allSnapshots[0]
  const allWorkflowTemplates =
    data.workflowTemplates.length > 0
      ? data.workflowTemplates
      : activeSnapshot?.workflowTemplates && activeSnapshot.workflowTemplates.length > 0
        ? activeSnapshot.workflowTemplates
        : CLIENT_BUILTIN_WORKFLOW_RECORDS
  const availableWorkflowTemplates = useMemo(
    () => filterTemplatesForWorkMode(allWorkflowTemplates, initWorkMode),
    [allWorkflowTemplates, initWorkMode],
  )

  useEffect(() => {
    if (!nav.activeTeamId && activeSnapshot) {
      const mainThread = activeSnapshot.threads.find(th => th.kind === 'main') ?? activeSnapshot.threads[0]
      localNav.selectConversation(activeSnapshot.team.id, mainThread?.id ?? '')
    }
  }, [activeSnapshot, localNav, nav.activeTeamId])

  const handleOpenConversation = (teamId: string, threadId: string) => {
    if (onOpenConversation) {
      onOpenConversation(teamId, threadId)
    } else {
      localNav.selectConversation(teamId, threadId)
    }
  }

  const handleSelectPage = (page: TeamBuddyPage) => {
    if (onSelectPage) {
      onSelectPage(page)
    } else {
      localNav.selectPage(page)
    }
  }

  const handlePickDirectory = async () => {
    if (pickingFolder) return
    if (typeof api.pickDirectory !== 'function') {
      setFormError(t('workspacePathPickerUnsupported'))
      return
    }
    setPickingFolder(true)
    setFormError(null)
    try {
      const chosen = await api.pickDirectory()
      if (chosen && chosen.trim()) {
        const trimmed = chosen.trim()
        setInitPath(trimmed)
        if (!initNameEdited) {
          const folderName = trimmed.split(/[\\/]/).filter(Boolean).pop()
          if (folderName) setInitName(folderName)
        }
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setPickingFolder(false)
    }
  }

  const handleDetectInitCommands = async () => {
    if (!initPath.trim() || typeof api.detectProjectVerificationCommands !== 'function') return
    setDetectingInitCommands(true)
    try {
      const res = await api.detectProjectVerificationCommands({ workspacePath: initPath.trim() })
      const cmds = res?.commands ?? []
      setInitVerificationCommandsText(cmds.join('\n'))
      setInitRequireValidatorTests(cmds.length > 0)
      setInitVerificationEdited(true)
    } catch {
      // ignore detection error
    } finally {
      setDetectingInitCommands(false)
    }
  }

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!initName.trim() || !initPath.trim()) return
    setCreatingProject(true)
    setFormError(null)
    try {
      const parsedCommands = initVerificationCommandsText
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
      const created = await api.initTeam({
        workspaceId: selectedWsId || `ws-${Date.now()}`,
        name: initName.trim(),
        workspacePath: initPath.trim(),
        workMode: initWorkMode,
        workflowTemplate: initWorkflowTemplate || 'freeform',
        ...(initWorkflowTemplate === 'triad-contract'
          ? {
              verificationCommands: parsedCommands,
              requireValidatorTests: initRequireValidatorTests,
            }
          : {}),
      })
      await localStore.refreshAll()
      localNav.setShowNewProjectModal(false)
      setInitName(t('defaultTeamName'))
      setInitNameEdited(false)
      setInitPath('')
      setInitWorkMode('code')
      setInitWorkflowTemplate('freeform')
      setInitVerificationCommandsText('')
      setInitVerificationEdited(false)
      setInitRequireValidatorTests(false)
      setSelectedWsId('')
      const createdSnap = localStore.getSnapshot().snapshots[created.id]
      const mainThread = createdSnap?.threads.find(th => th.kind === 'main') ?? createdSnap?.threads[0]
      if (mainThread) {
        handleOpenConversation(created.id, mainThread.id)
      } else {
        localNav.selectPage('management', created.id)
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreatingProject(false)
    }
  }

  const renderNewProjectForm = (canCancel: boolean) => (
    <div className={styles.content}>
      <form onSubmit={handleCreateProject} className={styles.card} style={{ maxWidth: 540, margin: '24px auto' }}>
        <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>{canCancel ? t('newProjectModalTitle') : t('initTitle')}</h3>
          {canCancel && (
            <button type="button" className={styles.btn} onClick={() => localNav.setShowNewProjectModal(false)}>
              {t('cancel')}
            </button>
          )}
        </div>
        <p className={styles.muted}>{t('initDescription')}</p>

        {availableWorkspaces && availableWorkspaces.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <label className={styles.muted} htmlFor="tb-init-workspace-select">
              {t('newProjectPickWorkspace')}
            </label>
            <select
              id="tb-init-workspace-select"
              aria-label={t('newProjectPickWorkspace')}
              className={styles.select}
              value={selectedWsId}
              onChange={e => {
                const wsId = e.target.value
                setSelectedWsId(wsId)
                setFormError(null)
                const ws = availableWorkspaces.find(w => w.id === wsId)
                if (ws) {
                  setInitName(ws.name)
                  setInitNameEdited(true)
                  setInitPath(ws.path)
                } else {
                  setInitPath('')
                  setInitName(t('defaultTeamName'))
                  setInitNameEdited(false)
                }
              }}
            >
              <option value="">{t('newProjectCustomOption')}</option>
              {availableWorkspaces.map(w => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.path})
                </option>
              ))}
            </select>
          </div>
        )}

        <div style={{ marginBottom: 10 }}>
          <label className={styles.muted} htmlFor="tb-init-team-name">
            {t('teamNameLabel')}
          </label>
          <input
            id="tb-init-team-name"
            className={styles.input}
            value={initName}
            onChange={e => {
              setInitNameEdited(true)
              setInitName(e.target.value)
            }}
          />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label className={styles.muted} htmlFor="tb-init-workspace-path">
            {t('workspacePathLabel')}
          </label>
          {selectedWsId === '' ? (
            <button
              id="tb-init-workspace-path"
              type="button"
              aria-label={t('workspacePathLabel')}
              className={styles.tbFolderPickerBtn}
              disabled={pickingFolder || creatingProject}
              onClick={() => void handlePickDirectory()}
            >
              <span aria-hidden="true">📁</span>
              <span
                className={`${styles.tbFolderPickerText} ${!initPath ? styles.tbFolderPickerPlaceholder : styles.mono}`}
              >
                {pickingFolder ? t('workspacePathPickingBtn') : initPath || t('workspacePathPickBtn')}
              </span>
            </button>
          ) : (
            <input
              id="tb-init-workspace-path"
              className={`${styles.input} ${styles.mono}`}
              value={initPath}
              readOnly
            />
          )}
        </div>
        <div style={{ marginBottom: 12 }}>
          <label className={styles.muted} htmlFor="tb-init-work-mode">
            {t('newProjectWorkModeLabel')}
          </label>
          <select
            id="tb-init-work-mode"
            aria-label={t('newProjectWorkModeLabel')}
            className={styles.select}
            style={{ marginTop: 4 }}
            value={initWorkMode}
            onChange={e => {
              const nextMode = e.target.value as WorkMode
              setInitWorkMode(nextMode)
              const nextAllowed = filterTemplatesForWorkMode(allWorkflowTemplates, nextMode)
              if (!nextAllowed.some(tpl => tpl.id === initWorkflowTemplate)) {
                setInitWorkflowTemplate('freeform')
              }
              if (nextMode === 'office') {
                setInitVerificationCommandsText('')
                setInitRequireValidatorTests(false)
                setInitVerificationEdited(false)
              } else {
                setInitVerificationEdited(false)
              }
            }}
          >
            <option value="code">{t('workModeCode')}</option>
            <option value="office">{t('workModeOffice')}</option>
          </select>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label className={styles.muted} htmlFor="tb-init-workflow-template">
            {t('newProjectWorkflowLabel')}
          </label>
          <select
            id="tb-init-workflow-template"
            aria-label={t('newProjectWorkflowLabel')}
            className={styles.select}
            style={{ marginTop: 4 }}
            value={initWorkflowTemplate}
            onChange={e => {
              setInitWorkflowTemplate(e.target.value)
              if (e.target.value === 'triad-contract') {
                setInitVerificationEdited(false)
              }
            }}
          >
            {availableWorkflowTemplates.map(tpl => (
              <option key={tpl.id} value={tpl.id}>
                {formatWorkflowTemplateLabel(t, tpl)}
                {!tpl.builtin ? ` (${t('workflowCustomGlobalBadge')})` : ''}
              </option>
            ))}
          </select>
        </div>
        {initWorkflowTemplate === 'triad-contract' && (
          <div
            className={styles.card}
            style={{
              background: 'var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-2, #f6f8fa))',
              marginBottom: 12,
            }}
          >
            <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <strong style={{ fontSize: 12.5 }}>{t('triadConfigBoxHeading')}</strong>
              {api.detectProjectVerificationCommands && initPath.trim() && (
                <button
                  type="button"
                  className={styles.btn}
                  disabled={detectingInitCommands}
                  onClick={() => void handleDetectInitCommands()}
                >
                  {t('triadDetectCmdsBtn')}
                </button>
              )}
            </div>
            <div style={{ marginBottom: 8 }}>
              <label className={styles.muted} htmlFor="tb-init-verify-commands">
                {t('triadVerifyCmdsLabel')}
              </label>
              <textarea
                id="tb-init-verify-commands"
                aria-label={t('triadVerifyCmdsLabel')}
                className={`${styles.textarea} ${styles.mono}`}
                style={{ marginTop: 4 }}
                rows={3}
                placeholder={t('triadVerifyCmdsPlaceholder')}
                value={initVerificationCommandsText}
                onChange={e => {
                  setInitVerificationEdited(true)
                  setInitVerificationCommandsText(e.target.value)
                }}
              />
            </div>
            <label className={styles.row} style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
              <input
                id="tb-init-require-validator-tests"
                type="checkbox"
                checked={initRequireValidatorTests}
                onChange={e => setInitRequireValidatorTests(e.target.checked)}
              />
              <span>{t('triadRequireValidatorTestsLabel')}</span>
            </label>
          </div>
        )}

        <div className={styles.row}>
          <button
            type="submit"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={creatingProject || !initName.trim() || !initPath.trim()}
          >
            {t('initSubmit')}
          </button>
          {canCancel && (
            <button type="button" className={styles.btn} onClick={() => localNav.setShowNewProjectModal(false)}>
              {t('cancel')}
            </button>
          )}
        </div>
        {(formError || data.error) && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)' }}>{formError || data.error}</p>
        )}
      </form>
    </div>
  )

  const renderMainBody = (): React.ReactElement => {
    if (data.loading) {
      return (
        <div className={styles.shell}>
          <div className={styles.content}>{t('loading')}</div>
        </div>
      )
    }

    if (nav.showNewProjectModal || allSnapshots.length === 0) {
      return <div className={styles.shell}>{renderNewProjectForm(allSnapshots.length > 0)}</div>
    }

    return (
      <div className={styles.shell}>
        {activeSnapshot && !activeSnapshot.health.dshCompatible && (
          <div className={styles.bannerError} role="alert">
            <span>{t('dshIncompatibleBanner', { version: activeSnapshot.health.dshVersion })}</span>
          </div>
        )}
        {data.error && (
          <div className={styles.bannerError} role="alert">
            <span>{data.error}</span>
            <button type="button" className={styles.btn} onClick={() => void localStore.refreshAll()}>
              {t('retry')}
            </button>
          </div>
        )}

        {nav.page === 'conversation' && activeSnapshot && (
          <StreamPage
            snapshot={activeSnapshot}
            activeThreadId={nav.activeThreadId}
            rightSidebarOpen={rightSidebarOpen}
            api={api}
            {...(onToggleRightSidebar ? { onToggleRightSidebar } : {})}
            onRefresh={() => localStore.refreshTeam(activeSnapshot.team.id)}
          />
        )}

        {nav.page === 'management' && (
          <TeamManagementPage
            teams={data.teams}
            activeTeamId={activeTeamId}
            snapshot={activeSnapshot}
            subTab={nav.managementTab}
            api={api}
            onSelectTeam={teamId => localNav.selectProject(teamId)}
            onSelectSubTab={subTab => localNav.selectManagementTab(subTab)}
            onOpenNewProject={() => localNav.setShowNewProjectModal(true)}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
          />
        )}

        {nav.page === 'workflow' && (
          <WorkflowPage
            teams={data.teams}
            snapshot={activeSnapshot}
            subTab={nav.specTab}
            globalTemplates={availableWorkflowTemplates}
            api={api}
            onSelectTeam={teamId => localNav.selectProject(teamId)}
            onSelectSubTab={subTab => localNav.selectSpecTab(subTab)}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
            onRefreshAll={() => localStore.refreshAll()}
          />
        )}

        {nav.page === 'runs' && (
          <RunsPage
            teams={data.teams}
            activeTeamId={activeTeamId}
            snapshot={activeSnapshot}
            api={api}
            onSelectTeam={teamId => localNav.selectProject(teamId)}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
          />
        )}

        {nav.page === 'tasks' && (
          <TasksPage
            snapshots={allSnapshots}
            activeTeamId={activeTeamId}
            api={api}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
          />
        )}

        {nav.page === 'approvals' && (
          <ApprovalsPage
            snapshots={allSnapshots}
            activeTeamId={activeTeamId}
            api={api}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
          />
        )}

        {nav.page === 'settings' && activeSnapshot && (
          <SettingsPage
            teams={data.teams}
            snapshot={activeSnapshot}
            api={api}
            onSelectTeam={teamId => localNav.selectProject(teamId)}
            onRefresh={teamId => localStore.refreshTeam(teamId)}
          />
        )}
      </div>
    )
  }

  if (embeddedInDshSidebar) {
    return renderMainBody()
  }

  return (
    <div className={styles.standaloneFrame}>
      <aside className={styles.standaloneSidebarPane}>
        <TeamBuddySidebar
          navigation={localNav}
          dataStore={localStore}
          api={api}
          onOpenConversation={handleOpenConversation}
          onSelectPage={handleSelectPage}
          {...(onLeaveTeamBuddy ? { onLeaveTeamBuddy } : {})}
        />
      </aside>
      <div style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{renderMainBody()}</div>
    </div>
  )
}
