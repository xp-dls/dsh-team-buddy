import React, { useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Thread } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatThreadKind, useI18n } from './i18n.js'
import type { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
import { CreateMemberModal } from './CreateMemberModal.js'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID, type TeamBuddyClientApi, type TeamBuddyPage } from './types.js'
import styles from './styles.module.css'

export interface TeamBuddySidebarProps {
  readonly wide?: boolean
  readonly expandSidebar?: () => void
  readonly navigation: TeamBuddyNavigation
  readonly dataStore: TeamBuddyDataStore
  readonly api: TeamBuddyClientApi
  readonly onOpenConversation: (teamId: string, threadId: string) => void
  readonly onSelectPage: (page: TeamBuddyPage) => void
  readonly onLeaveTeamBuddy?: () => void
}

function PlusIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
    React.createElement('path', { d: 'M8 3v10M3 8h10' }),
  )
}

function TrashIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
    React.createElement('path', { d: 'M2.5 4h11' }),
    React.createElement('path', { d: 'M6 2.5h4' }),
    React.createElement('path', { d: 'M4 4l.7 9a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L12 4' }),
  )
}

function ChevronIcon({ collapsed }: { readonly collapsed: boolean }): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 12,
      height: 12,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      style: { transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)', transition: 'transform 120ms ease' },
    },
    React.createElement('path', { d: 'M4 6l4 4 4-4' }),
  )
}

function sortThreadsMainFirst(threads: readonly Thread[]): Thread[] {
  return [...threads].sort((a, b) => {
    if (a.kind === 'main' && b.kind !== 'main') return -1
    if (b.kind === 'main' && a.kind !== 'main') return 1
    return a.createdAt.localeCompare(b.createdAt)
  })
}

export function TeamBuddySidebar({
  wide = true,
  expandSidebar,
  navigation,
  dataStore,
  api,
  onOpenConversation,
  onSelectPage,
  onLeaveTeamBuddy,
}: TeamBuddySidebarProps): React.ReactElement {
  const { t } = useI18n()
  const nav = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
  const data = useSyncExternalStore(dataStore.subscribe, dataStore.getSnapshot, dataStore.getSnapshot)

  const [projectsCollapsed, setProjectsCollapsed] = useState(false)
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<ReadonlySet<string>>(() => new Set())
  const [createMemberTeamId, setCreateMemberTeamId] = useState<string | null>(null)
  const [deletingThread, setDeletingThread] = useState<{
    readonly teamId: string
    readonly threadId: string
    readonly title: string
  } | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const toggleProjectCollapsed = (teamId: string) => {
    setCollapsedProjectIds(prev => {
      const next = new Set(prev)
      if (next.has(teamId)) next.delete(teamId)
      else next.add(teamId)
      return next
    })
  }

  const confirmDeleteThread = async () => {
    if (!deletingThread) return
    setDeletingBusy(true)
    setDeleteError(null)
    try {
      const { teamId, threadId } = deletingThread
      await api.deleteThread({ teamId, threadId })
      await dataStore.refreshTeam(teamId)
      setDeletingThread(null)
      if (nav.page === 'conversation' && nav.activeTeamId === teamId && nav.activeThreadId === threadId) {
        const snap = dataStore.getSnapshot().snapshots[teamId]
        const mainThread = snap?.threads.find(th => th.kind === 'main') ?? snap?.threads[0]
        if (mainThread) onOpenConversation(teamId, mainThread.id)
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeletingBusy(false)
    }
  }

  const totalPendingApprovals = Object.values(data.snapshots).reduce(
    (sum, snap) => sum + snap.approvals.filter(a => a.state === 'pending').length,
    0,
  )

  const totalHumanConfirmTasks = Object.values(data.snapshots).reduce(
    (sum, snap) =>
      sum +
      snap.tasks.filter(
        task => task.status === 'review' && (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID),
      ).length,
    0,
  )

  if (!wide) {
    return (
      <nav className={styles.tbSidebarRail} aria-label={t('navAriaLabel')}>
        {onLeaveTeamBuddy && (
          <button
            type="button"
            className={styles.tbRailBtn}
            title={t('sidebarBackToDsh')}
            aria-label={t('sidebarBackToDsh')}
            onClick={onLeaveTeamBuddy}
          >
            ←
          </button>
        )}
        <button
          type="button"
          className={`${styles.tbRailBtn} ${nav.page === 'management' ? styles.tbRailBtnActive : ''}`}
          title={t('tabManagement')}
          aria-label={t('tabManagement')}
          onClick={() => {
            onSelectPage('management')
            expandSidebar?.()
          }}
        >
          👥
        </button>
        <button
          type="button"
          className={`${styles.tbRailBtn} ${nav.page === 'runs' ? styles.tbRailBtnActive : ''}`}
          title={t('tabRuns')}
          aria-label={t('tabRuns')}
          onClick={() => {
            onSelectPage('runs')
            expandSidebar?.()
          }}
        >
          📜
        </button>
        <button
          type="button"
          className={`${styles.tbRailBtn} ${nav.page === 'tasks' ? styles.tbRailBtnActive : ''}`}
          title={t('tabTasks')}
          aria-label={t('tabTasks')}
          onClick={() => {
            onSelectPage('tasks')
            expandSidebar?.()
          }}
        >
          ✓
        </button>
        <button
          type="button"
          className={`${styles.tbRailBtn} ${nav.page === 'approvals' ? styles.tbRailBtnActive : ''}`}
          title={t('tabApprovals')}
          aria-label={t('tabApprovals')}
          onClick={() => {
            onSelectPage('approvals')
            expandSidebar?.()
          }}
        >
          🛡
        </button>
        <button
          type="button"
          className={`${styles.tbRailBtn} ${nav.page === 'settings' ? styles.tbRailBtnActive : ''}`}
          title={t('tabSettings')}
          aria-label={t('tabSettings')}
          onClick={() => {
            onSelectPage('settings')
            expandSidebar?.()
          }}
        >
          ⚙
        </button>
      </nav>
    )
  }

  const deleteConfirmModal = deletingThread ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !deletingBusy) setDeletingThread(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={t('deleteThreadModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('deleteThreadModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={deletingBusy}
            onClick={() => setDeletingThread(null)}
          >
            ✕
          </button>
        </div>
        <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
          {t('deleteThreadModalWarning', { title: deletingThread.title })}
        </p>
        {deleteError && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{deleteError}</p>
        )}
        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.btn}
            disabled={deletingBusy}
            onClick={() => setDeletingThread(null)}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={deletingBusy}
            onClick={() => void confirmDeleteThread()}
          >
            {t('deleteThreadConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  return (
    <section className={styles.tbSidebar} aria-label={t('navAriaLabel')}>
      {onLeaveTeamBuddy && (
        <button type="button" className={styles.tbSidebarBack} onClick={onLeaveTeamBuddy}>
          <span aria-hidden="true">←</span>
          <span>{t('sidebarBackToDsh')}</span>
        </button>
      )}

      <nav className={styles.tbSidebarNavGroup} aria-label={t('navAriaLabel')}>
        <button
          type="button"
          className={`${styles.tbSidebarNavBtn} ${nav.page === 'management' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
          onClick={() => onSelectPage('management')}
        >
          <span>{t('tabManagement')}</span>
        </button>
        <button
          type="button"
          className={`${styles.tbSidebarNavBtn} ${nav.page === 'runs' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
          onClick={() => onSelectPage('runs')}
        >
          <span>{t('tabRuns')}</span>
        </button>
        <button
          type="button"
          className={`${styles.tbSidebarNavBtn} ${nav.page === 'tasks' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
          onClick={() => onSelectPage('tasks')}
        >
          <span>{t('tabTasks')}</span>
          {totalHumanConfirmTasks > 0 && (
            <span className={`${styles.badge} ${styles.badgeWarn}`}>{totalHumanConfirmTasks}</span>
          )}
        </button>
        <button
          type="button"
          className={`${styles.tbSidebarNavBtn} ${nav.page === 'approvals' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
          onClick={() => onSelectPage('approvals')}
        >
          <span>{t('tabApprovals')}</span>
          {totalPendingApprovals > 0 && (
            <span className={`${styles.badge} ${styles.badgeDanger}`}>{totalPendingApprovals}</span>
          )}
        </button>
        <button
          type="button"
          className={`${styles.tbSidebarNavBtn} ${nav.page === 'settings' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
          onClick={() => onSelectPage('settings')}
        >
          <span>{t('tabSettings')}</span>
        </button>
      </nav>

      <div className={styles.tbSidebarSectionHead}>
        <button
          type="button"
          className={styles.tbSectionToggleBtn}
          aria-expanded={!projectsCollapsed}
          aria-label={t('sidebarToggleProjects')}
          onClick={() => setProjectsCollapsed(v => !v)}
        >
          <ChevronIcon collapsed={projectsCollapsed} />
          <span>{t('sidebarProjectsHeading')}</span>
        </button>
        <button
          type="button"
          className={styles.tbIconBtn}
          title={t('sidebarNewProject')}
          aria-label={t('sidebarNewProject')}
          onClick={() => {
            onSelectPage('management')
            navigation.setShowNewProjectModal(true)
          }}
        >
          <PlusIcon />
        </button>
      </div>

      {!projectsCollapsed && (
        <div className={styles.tbSidebarProjectsScroll}>
          {data.teams.length === 0 ? (
            <p className={styles.muted} style={{ padding: '4px 6px' }}>
              {t('sidebarNoProjects')}
            </p>
          ) : (
            data.teams.map(team => {
              const snap = data.snapshots[team.id]
              const threads = snap ? sortThreadsMainFirst(snap.threads) : []
              const isProjectCollapsed = collapsedProjectIds.has(team.id)

              return (
                <div key={team.id} className={styles.tbProjectBlock}>
                  <div className={styles.tbProjectHeader}>
                    <button
                      type="button"
                      className={styles.tbProjectTitleBtn}
                      aria-expanded={!isProjectCollapsed}
                      aria-label={t('sidebarToggleProjectCard', { name: team.name })}
                      title={`${team.name} (${team.workspacePath})`}
                      onClick={() => toggleProjectCollapsed(team.id)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      <ChevronIcon collapsed={isProjectCollapsed} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        📁 {team.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={styles.tbIconBtn}
                      title={t('sidebarNewMember')}
                      aria-label={`${t('sidebarNewMember')} (${team.name})`}
                      onClick={() => setCreateMemberTeamId(team.id)}
                    >
                      <PlusIcon />
                    </button>
                  </div>

                  {!isProjectCollapsed && (
                    <>
                      <div className={styles.tbProjectPath} title={team.workspacePath}>
                        {team.workspacePath}
                      </div>

                      <div className={styles.tbThreadList}>
                        {threads.map(th => {
                          const isActive =
                            nav.page === 'conversation' &&
                            !nav.viewingMemberSessionId &&
                            nav.activeTeamId === team.id &&
                            (nav.activeThreadId ? nav.activeThreadId === th.id : th.kind === 'main')

                          const humanMentions = snap
                            ? snap.messages.filter(m => m.threadId === th.id && m.mentions.includes(HUMAN_ACTOR_ID)).length
                            : 0

                          const label = th.kind === 'main' ? t('sidebarMainChat') : th.title
                          const icon = th.kind === 'main' ? '#' : th.kind === 'dm' ? '@' : '💬'

                          return (
                            <div key={th.id} className={styles.tbThreadRow}>
                              <button
                                type="button"
                                className={`${styles.tbThreadBtn} ${isActive ? styles.tbThreadBtnActive : ''}`}
                                onClick={() => onOpenConversation(team.id, th.id)}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {icon} {label}
                                  {th.kind !== 'main' && th.kind !== 'dm' && (
                                    <span className={styles.muted} style={{ marginLeft: 4 }}>
                                      [{formatThreadKind(t, th.kind)}]
                                    </span>
                                  )}
                                </span>
                                {humanMentions > 0 && (
                                  <span className={`${styles.badge} ${styles.badgeWarn}`}>@{humanMentions}</span>
                                )}
                              </button>
                              {th.kind !== 'main' && (
                                <button
                                  type="button"
                                  className={styles.tbThreadDeleteBtn}
                                  title={t('deleteThreadBtn')}
                                  aria-label={t('deleteThreadAria', { title: label })}
                                  onClick={e => {
                                    e.stopPropagation()
                                    setDeleteError(null)
                                    setDeletingThread({ teamId: team.id, threadId: th.id, title: label })
                                  }}
                                >
                                  <TrashIcon />
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      <CreateMemberModal
        open={createMemberTeamId !== null}
        initialTeamId={createMemberTeamId ?? ''}
        teams={data.teams}
        snapshots={data.snapshots}
        api={api}
        onClose={() => setCreateMemberTeamId(null)}
        onCreated={async ({ member, memberScope, teamId }) => {
          setCollapsedProjectIds(prev => {
            if (!prev.has(teamId)) return prev
            const next = new Set(prev)
            next.delete(teamId)
            return next
          })
          if (memberScope === 'global') {
            await dataStore.refreshAll()
          } else {
            await dataStore.refreshTeam(teamId)
          }
          let updatedSnap = dataStore.getSnapshot().snapshots[teamId]
          let targetThreadId =
            member.dmThreadId ??
            updatedSnap?.threads.find(
              th => th.kind === 'dm' && th.title.toLowerCase() === member.handle.toLowerCase(),
            )?.id
          if (!targetThreadId) {
            try {
              const createdThread = await api.createThread({
                teamId,
                title: member.handle,
                kind: 'dm',
              })
              targetThreadId = createdThread.id
              await dataStore.refreshTeam(teamId)
              updatedSnap = dataStore.getSnapshot().snapshots[teamId]
            } catch {
              targetThreadId = updatedSnap?.threads.find(th => th.kind === 'main')?.id
            }
          }
          if (targetThreadId) {
            onOpenConversation(teamId, targetThreadId)
          }
        }}
      />

      {deleteConfirmModal && typeof document !== 'undefined' && document.body
        ? createPortal(deleteConfirmModal, document.body)
        : deleteConfirmModal}
    </section>
  )
}
