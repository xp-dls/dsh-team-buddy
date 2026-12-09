import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { DshWorkspaceChoice, TeamBuddyClientApi, TeamBuddyPage } from './types.js'
import { I18nProvider, resolveUiLanguage, useI18n } from './i18n.js'
import { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
import { TeamBuddySidebar } from './TeamBuddySidebar.js'
import { StreamPage } from './pages/StreamPage.js'
import { TeamManagementPage } from './pages/TeamManagementPage.js'
import { RunsPage } from './pages/RunsPage.js'
import { TasksPage } from './pages/TasksPage.js'
import { ApprovalsPage } from './pages/ApprovalsPage.js'
import { SettingsPage } from './pages/SettingsPage.js'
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
  activeWorkspace,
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
  const [initName, setInitName] = useState(activeWorkspace?.name || t('defaultTeamName'))
  const [initPath, setInitPath] = useState(activeWorkspace?.path ?? '')
  const [formError, setFormError] = useState<string | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)

  useEffect(() => {
    if (!initNameEdited && !activeWorkspace?.name && !selectedWsId) {
      setInitName(t('defaultTeamName'))
    }
  }, [activeWorkspace?.name, initNameEdited, selectedWsId, t])

  useEffect(() => {
    void localStore.refreshAll()
  }, [localStore])

  const allSnapshots: TeamSnapshot[] = data.teams
    .map(team => data.snapshots[team.id])
    .filter((s): s is TeamSnapshot => s !== undefined)

  const activeTeamId = nav.activeTeamId || initialTeamId || data.teams[0]?.id || ''
  const activeSnapshot = data.snapshots[activeTeamId] ?? allSnapshots[0]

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

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!initName.trim() || !initPath.trim()) return
    setCreatingProject(true)
    setFormError(null)
    try {
      const created = await api.initTeam({
        workspaceId: selectedWsId || `ws-${Date.now()}`,
        name: initName.trim(),
        workspacePath: initPath.trim(),
      })
      await localStore.refreshAll()
      localNav.setShowNewProjectModal(false)
      setInitName(t('defaultTeamName'))
      setInitNameEdited(false)
      setInitPath('')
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
            <label className={styles.muted}>{t('newProjectPickWorkspace')}</label>
            <select
              className={styles.select}
              value={selectedWsId}
              onChange={e => {
                const wsId = e.target.value
                setSelectedWsId(wsId)
                const ws = availableWorkspaces.find(w => w.id === wsId)
                if (ws) {
                  setInitName(ws.name)
                  setInitNameEdited(true)
                  setInitPath(ws.path)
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
          <label className={styles.muted}>{t('teamNameLabel')}</label>
          <input
            className={styles.input}
            value={initName}
            onChange={e => {
              setInitNameEdited(true)
              setInitName(e.target.value)
            }}
          />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label className={styles.muted}>{t('workspacePathLabel')}</label>
          <input
            className={styles.input}
            value={initPath}
            onChange={e => setInitPath(e.target.value)}
            placeholder={t('workspacePathPlaceholder')}
          />
        </div>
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
