import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Member, Team, Thread } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatMemberState, formatRuntime, formatThreadKind, useI18n } from './i18n.js'
import type { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
import { CreateMemberModal } from './CreateMemberModal.js'
import { EditMemberModal } from './EditMemberModal.js'
import { MemberAvatar, resolveMemberAvatarId } from './MemberAvatar.js'
import { buildMemberColorIndexMap } from './member-colors.js'
import { findConfirmTaskForMessage } from './pages/StreamPage.js'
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

function MoreIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'currentColor' },
    React.createElement('circle', { cx: 3.5, cy: 8, r: 1.25 }),
    React.createElement('circle', { cx: 8, cy: 8, r: 1.25 }),
    React.createElement('circle', { cx: 12.5, cy: 8, r: 1.25 }),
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

function resolveMemberForThread(thread: Thread, members: readonly Member[]): Member | undefined {
  if (thread.kind !== 'dm') return undefined
  const byDm = members.find(m => m.dmThreadId === thread.id)
  if (byDm) return byDm
  // Strictly match Human <-> Member private DM threads only (never member-to-member DMs).
  if (!thread.participants.includes(HUMAN_ACTOR_ID)) return undefined
  const byHandle = members.find(m => m.handle.toLowerCase() === thread.title.toLowerCase())
  if (byHandle) return byHandle
  return members.find(m => thread.participants.includes(m.id))
}

type OpenDropdownState =
  | {
      readonly key: string
      readonly top: number
      readonly left: number
      readonly flipUp: boolean
      readonly kind: 'project'
      readonly team: Team
    }
  | {
      readonly key: string
      readonly top: number
      readonly left: number
      readonly flipUp: boolean
      readonly kind: 'member'
      readonly teamId: string
      readonly threadId: string
      readonly member: Member
    }

function computeMenuAnchor(trigger: HTMLElement, estimatedHeight: number): { top: number; left: number; flipUp: boolean } {
  const rect = trigger.getBoundingClientRect()
  const menuWidth = 144
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280
  const flipUp = rect.bottom + estimatedHeight + 12 > viewportH && rect.top > estimatedHeight + 12
  const left = Math.max(8, Math.min(rect.right - menuWidth, viewportW - menuWidth - 8))
  const top = flipUp ? Math.max(8, rect.top - 4) : rect.bottom + 4
  return { top, left, flipUp }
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
  const [moreNavExpanded, setMoreNavExpanded] = useState(false)
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<ReadonlySet<string>>(() => new Set())
  const [createMemberTeamId, setCreateMemberTeamId] = useState<string | null>(null)
  const [openMenu, setOpenMenu] = useState<OpenDropdownState | null>(null)
  const [actionBusy, setActionBusy] = useState(false)

  const [renamingMember, setRenamingMember] = useState<{
    readonly teamId: string
    readonly member: Member
  } | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

  const [editingMember, setEditingMember] = useState<{
    readonly teamId: string
    readonly member: Member
  } | null>(null)

  const [archivingMember, setArchivingMember] = useState<{
    readonly teamId: string
    readonly threadId: string
    readonly member: Member
  } | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const [clearingQueueMember, setClearingQueueMember] = useState<{
    readonly teamId: string
    readonly member: Member
    readonly count: number
  } | null>(null)
  const [clearQueueBusy, setClearQueueBusy] = useState(false)
  const [clearQueueError, setClearQueueError] = useState<string | null>(null)

  const [inspectingQueueMember, setInspectingQueueMember] = useState<{
    readonly teamId: string
    readonly memberId: string
  } | null>(null)

  const [removingProject, setRemovingProject] = useState<Team | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const hasActiveMemberWork = Object.values(data.snapshots).some(snap =>
    snap.members.some(
      m => m.state === 'running' || m.state === 'waiting_approval' || (m.pendingQueueCount ?? 0) > 0,
    ),
  )

  useEffect(() => {
    if (nav.mode !== 'team-buddy' || data.teams.length === 0) return
    const intervalMs = hasActiveMemberWork ? 2000 : 5000
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void dataStore.refreshAll()
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [nav.mode, data.teams.length, hasActiveMemberWork, dataStore])

  useEffect(() => {
    if (!openMenu) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-tb-dropdown]')) return
      setOpenMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    const onResize = () => setOpenMenu(null)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [openMenu])

  const toggleProjectCollapsed = (teamId: string) => {
    setCollapsedProjectIds(prev => {
      const next = new Set(prev)
      if (next.has(teamId)) next.delete(teamId)
      else next.add(teamId)
      return next
    })
  }

  const runMemberQuickAction = async (teamId: string, fn: () => Promise<void>) => {
    setOpenMenu(null)
    setActionBusy(true)
    try {
      await fn()
      await dataStore.refreshTeam(teamId)
    } finally {
      setActionBusy(false)
    }
  }

  const submitRenameMember = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renamingMember) return
    const trimmed = renameValue.trim()
    if (!trimmed) return
    setRenameBusy(true)
    setRenameError(null)
    try {
      await api.renameMember({
        teamId: renamingMember.teamId,
        memberId: renamingMember.member.id,
        displayName: trimmed,
      })
      await dataStore.refreshTeam(renamingMember.teamId)
      setRenamingMember(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err))
    } finally {
      setRenameBusy(false)
    }
  }

  const confirmClearMemberQueue = async () => {
    if (!clearingQueueMember || typeof api.clearMemberQueue !== 'function') return
    setClearQueueBusy(true)
    setClearQueueError(null)
    try {
      const { teamId, member } = clearingQueueMember
      await api.clearMemberQueue({ teamId, memberId: member.id })
      await dataStore.refreshTeam(teamId)
      setClearingQueueMember(null)
    } catch (err) {
      setClearQueueError(err instanceof Error ? err.message : String(err))
    } finally {
      setClearQueueBusy(false)
    }
  }

  const confirmArchiveMember = async () => {
    if (!archivingMember) return
    setArchiveBusy(true)
    setArchiveError(null)
    try {
      const { teamId, threadId, member } = archivingMember
      await api.setMemberState({ teamId, memberId: member.id, state: 'archived' })
      await dataStore.refreshTeam(teamId)
      setArchivingMember(null)
      if (nav.page === 'conversation' && nav.activeTeamId === teamId && nav.activeThreadId === threadId) {
        const snap = dataStore.getSnapshot().snapshots[teamId]
        const mainThread = snap?.threads.find(th => th.kind === 'main') ?? snap?.threads[0]
        if (mainThread) onOpenConversation(teamId, mainThread.id)
      }
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : String(err))
    } finally {
      setArchiveBusy(false)
    }
  }

  const confirmRemoveProject = async () => {
    if (!removingProject) return
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const removedId = removingProject.id
      await api.removeTeam({ teamId: removedId })
      await dataStore.refreshAll()
      setRemovingProject(null)
      if (nav.activeTeamId === removedId) {
        const nextState = dataStore.getSnapshot()
        const nextTeam = nextState.teams[0]
        if (nextTeam) {
          const nextSnap = nextState.snapshots[nextTeam.id]
          const nextMain = nextSnap?.threads.find(th => th.kind === 'main') ?? nextSnap?.threads[0]
          if (nav.page === 'conversation' && nextMain) {
            onOpenConversation(nextTeam.id, nextMain.id)
          } else {
            navigation.selectProject(nextTeam.id)
          }
        } else {
          navigation.selectProject('')
        }
      }
    } catch (err) {
      setRemoveError(err instanceof Error ? err.message : String(err))
    } finally {
      setRemoveBusy(false)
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

  const isMoreNavPageActive =
    !nav.viewingMemberSessionId &&
    (nav.page === 'management' || nav.page === 'workflow' || nav.page === 'runs' || nav.page === 'settings')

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
          className={`${styles.tbRailBtn} ${isMoreNavPageActive ? styles.tbRailBtnActive : ''}`}
          title={t('tabMore')}
          aria-label={t('tabMore')}
          onClick={() => {
            setMoreNavExpanded(true)
            expandSidebar?.()
          }}
        >
          ⋯
        </button>
      </nav>
    )
  }

  const renameModal = renamingMember ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !renameBusy) setRenamingMember(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('membersRenameModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {t('membersRenameModalTitle')} (@{renamingMember.member.handle})
          </h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={renameBusy}
            onClick={() => setRenamingMember(null)}
          >
            ✕
          </button>
        </div>
        <form onSubmit={e => void submitRenameMember(e)}>
          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-sidebar-rename-member">
              {t('membersDisplayNameAria')}
            </label>
            <input
              id="tb-sidebar-rename-member"
              aria-label={t('membersDisplayNameAria')}
              className={styles.input}
              placeholder={t('memberDisplayNamePlaceholder')}
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              autoFocus
            />
          </div>
          {renameError && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{renameError}</p>
          )}
          <div className={styles.modalFooter}>
            <button type="button" className={styles.btn} disabled={renameBusy} onClick={() => setRenamingMember(null)}>
              {t('cancel')}
            </button>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={renameBusy || !renameValue.trim()}
            >
              {t('membersRenameSaveBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null

  const clearQueueModal = clearingQueueMember ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !clearQueueBusy) setClearingQueueMember(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={t('clearQueueModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('clearQueueModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={clearQueueBusy}
            onClick={() => setClearingQueueMember(null)}
          >
            ✕
          </button>
        </div>
        <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
          {t('clearQueueModalWarning', {
            handle: clearingQueueMember.member.handle,
            count: clearingQueueMember.count,
          })}
        </p>
        {clearQueueError && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>
            {clearQueueError}
          </p>
        )}
        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.btn}
            disabled={clearQueueBusy}
            onClick={() => setClearingQueueMember(null)}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={clearQueueBusy}
            onClick={() => void confirmClearMemberQueue()}
          >
            {t('clearQueueConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const archiveConfirmModal = archivingMember ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !archiveBusy) setArchivingMember(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={t('archiveMemberModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('archiveMemberModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={archiveBusy}
            onClick={() => setArchivingMember(null)}
          >
            ✕
          </button>
        </div>
        <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
          {t('archiveMemberModalWarning', { handle: archivingMember.member.handle })}
        </p>
        {archiveError && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{archiveError}</p>
        )}
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} disabled={archiveBusy} onClick={() => setArchivingMember(null)}>
            {t('cancel')}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={archiveBusy}
            onClick={() => void confirmArchiveMember()}
          >
            {t('archiveMemberConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const removeProjectModal = removingProject ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !removeBusy) setRemovingProject(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={t('removeProjectModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('removeProjectModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={removeBusy}
            onClick={() => setRemovingProject(null)}
          >
            ✕
          </button>
        </div>
        <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
          {t('removeProjectModalNotice', { name: removingProject.name })}
        </p>
        {removeError && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{removeError}</p>
        )}
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} disabled={removeBusy} onClick={() => setRemovingProject(null)}>
            {t('cancel')}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={removeBusy}
            onClick={() => void confirmRemoveProject()}
          >
            {t('removeProjectConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const inspectQueueSnap = inspectingQueueMember ? data.snapshots[inspectingQueueMember.teamId] : undefined
  const inspectQueueMemberObj = inspectingQueueMember
    ? inspectQueueSnap?.members.find(m => m.id === inspectingQueueMember.memberId)
    : undefined
  const inspectQueueBuckets = inspectQueueMemberObj?.pendingBuckets ?? []

  const inspectQueueModal =
    inspectingQueueMember && inspectQueueMemberObj ? (
      <div
        className={styles.modalBackdrop}
        role="presentation"
        onClick={e => {
          if (e.target === e.currentTarget) setInspectingQueueMember(null)
        }}
      >
        <div
          className={`${styles.modalDialog} ${styles.tbMemberModalDialog}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="tb-sidebar-queue-modal-title"
        >
          <div className={styles.modalHeader}>
            <h3 id="tb-sidebar-queue-modal-title" style={{ margin: 0, fontSize: 16 }}>
              {t('queueModalTitle', { handle: inspectQueueMemberObj.handle })}
            </h3>
            <button
              type="button"
              className={styles.tbIconBtn}
              aria-label={t('tasksCloseBtn')}
              onClick={() => setInspectingQueueMember(null)}
            >
              ✕
            </button>
          </div>
          {inspectQueueMemberObj.waitingDirLockBy && (
            <div style={{ marginBottom: 10 }}>
              <span className={`${styles.badge} ${styles.badgeWarn}`}>
                {t('membersWaitingDirLock', { holders: inspectQueueMemberObj.waitingDirLockBy })}
              </span>
            </div>
          )}
          <div className={styles.tbEvidenceModalBody} style={{ maxHeight: '56vh' }}>
            {inspectQueueBuckets.length === 0 ? (
              <p className={styles.muted}>{t('queueModalEmpty')}</p>
            ) : (
              inspectQueueBuckets.map(bucket => {
                const linkedTask = bucket.taskId
                  ? inspectQueueSnap?.tasks.find(tk => tk.id === bucket.taskId)
                  : undefined
                return (
                  <div key={bucket.queueId} className={styles.tbQueueBucketCard}>
                    <div className={styles.row} style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <div className={styles.row} style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`${styles.badge} ${
                            bucket.priority === 0
                              ? styles.tbQueueP0
                              : bucket.priority === 1
                                ? styles.tbQueueP1
                                : styles.tbQueueP2
                          }`}
                        >
                          {bucket.priorityLabel}
                        </span>
                        <span className={styles.muted}>
                          {t('queueBucketFrom', { from: bucket.fromHandles.map(h => `@${h}`).join(', ') })}
                        </span>
                        <span className={styles.badge}>
                          {t('queueBucketMsgs', { count: bucket.messageCount })}
                        </span>
                      </div>
                      <span className={styles.muted} style={{ fontSize: 11 }}>
                        {new Date(bucket.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    {bucket.taskId && (
                      <div className={`${styles.muted} ${styles.mono}`} style={{ marginTop: 3, fontSize: 11.5 }}>
                        {t('queueBucketTask', {
                          taskId: linkedTask ? `${linkedTask.title} (${bucket.taskId.slice(0, 12)})` : bucket.taskId,
                        })}
                      </div>
                    )}
                    <div className={styles.tbQueueBucketPreview}>{bucket.preview}</div>
                  </div>
                )
              })
            )}
          </div>
          <div className={styles.modalFooter}>
            {(inspectQueueMemberObj.pendingQueueCount ?? 0) > 0 && api.clearMemberQueue && (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnDanger}`}
                onClick={() => {
                  const teamId = inspectingQueueMember.teamId
                  const member = inspectQueueMemberObj
                  setInspectingQueueMember(null)
                  setClearQueueError(null)
                  setClearingQueueMember({
                    teamId,
                    member,
                    count: member.pendingQueueCount ?? 0,
                  })
                }}
              >
                {t('sidebarClearQueueBtn', { count: inspectQueueMemberObj.pendingQueueCount ?? 0 })}
              </button>
            )}
            <button type="button" className={styles.btn} onClick={() => setInspectingQueueMember(null)}>
              {t('tasksCloseBtn')}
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
          className={`${styles.tbSidebarNavBtn} ${!moreNavExpanded && isMoreNavPageActive ? styles.tbSidebarNavBtnActive : ''}`}
          aria-expanded={moreNavExpanded}
          onClick={() => setMoreNavExpanded(v => !v)}
        >
          <span>{t('tabMore')}</span>
          <ChevronIcon collapsed={!moreNavExpanded} />
        </button>
        {moreNavExpanded && (
          <div className={styles.tbSidebarMoreGroup}>
            <button
              type="button"
              className={`${styles.tbSidebarNavBtn} ${nav.page === 'management' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
              onClick={() => onSelectPage('management')}
            >
              <span>{t('tabManagement')}</span>
            </button>
            <button
              type="button"
              className={`${styles.tbSidebarNavBtn} ${nav.page === 'workflow' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
              onClick={() => onSelectPage('workflow')}
            >
              <span>{t('tabWorkflow')}</span>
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
              className={`${styles.tbSidebarNavBtn} ${nav.page === 'settings' && !nav.viewingMemberSessionId ? styles.tbSidebarNavBtnActive : ''}`}
              onClick={() => onSelectPage('settings')}
            >
              <span>{t('tabSettings')}</span>
            </button>
          </div>
        )}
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
        <div className={styles.tbSidebarProjectsScroll} onScroll={() => openMenu && setOpenMenu(null)}>
          {data.teams.length === 0 ? (
            <p className={styles.muted} style={{ padding: '4px 6px' }}>
              {t('sidebarNoProjects')}
            </p>
          ) : (
            data.teams.map(team => {
              const snap = data.snapshots[team.id]
              const allThreads = snap ? sortThreadsMainFirst(snap.threads) : []
              const members = snap?.members ?? []
              const memberColorByHandle = buildMemberColorIndexMap(members)
              // Show Project Main Chat, active members' Human <-> Member private DMs, and explicit discussion threads.
              // Hide legacy auto-created task threads and member-to-member DM threads (all teammate chatter belongs in Main Chat;
              // a member's executed tasks appear inside that member's private conversation).
              const visibleThreads = allThreads.filter(th => {
                if (th.kind === 'task') return false
                if (th.kind !== 'dm') return true
                const m = resolveMemberForThread(th, members)
                return m !== undefined && m.state !== 'archived'
              })
              const isProjectCollapsed = collapsedProjectIds.has(team.id)
              const projectMenuId = `project:${team.id}`
              const projectMenuOpen = openMenu?.key === projectMenuId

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
                    <div className={styles.tbProjectHeaderActions}>
                      <button
                        type="button"
                        className={styles.tbIconBtn}
                        title={t('sidebarNewMember')}
                        aria-label={`${t('sidebarNewMember')} (${team.name})`}
                        onClick={() => {
                          setOpenMenu(null)
                          setCreateMemberTeamId(team.id)
                        }}
                      >
                        <PlusIcon />
                      </button>
                      <div className={styles.tbActionAnchor} data-tb-dropdown="">
                        <button
                          type="button"
                          className={styles.tbIconBtn}
                          title={t('projectMenuAria', { name: team.name })}
                          aria-label={t('projectMenuAria', { name: team.name })}
                          aria-expanded={projectMenuOpen}
                          aria-haspopup="menu"
                          onClick={e => {
                            e.stopPropagation()
                            if (projectMenuOpen) {
                              setOpenMenu(null)
                            } else {
                              const anchor = computeMenuAnchor(e.currentTarget, 48)
                              setOpenMenu({ key: projectMenuId, ...anchor, kind: 'project', team })
                            }
                          }}
                        >
                          <MoreIcon />
                        </button>
                      </div>
                    </div>
                  </div>

                  {!isProjectCollapsed && (
                    <>
                      <div className={styles.tbProjectPath} title={team.workspacePath}>
                        {team.workspacePath}
                      </div>

                      <div className={styles.tbThreadList}>
                        {visibleThreads.map((th, thIdx) => {
                          const isActive =
                            nav.page === 'conversation' &&
                            !nav.viewingMemberSessionId &&
                            nav.activeTeamId === team.id &&
                            (nav.activeThreadId ? nav.activeThreadId === th.id : th.kind === 'main')

                          const unhandledHumanMentions = snap
                            ? snap.messages.filter(
                                m =>
                                  m.threadId === th.id &&
                                  m.author !== HUMAN_ACTOR_ID &&
                                  m.mentions.includes(HUMAN_ACTOR_ID) &&
                                  !findConfirmTaskForMessage(m, snap.tasks),
                              ).length
                            : 0
                          const pendingHumanConfirmTasks = snap
                            ? snap.tasks.filter(
                                task =>
                                  task.status === 'review' &&
                                  (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID) &&
                                  (th.kind === 'main' || task.threadId === th.id),
                              ).length
                            : 0
                          const humanAttentionCount = unhandledHumanMentions + pendingHumanConfirmTasks

                          const member = resolveMemberForThread(th, members)
                          const prevTh = thIdx > 0 ? visibleThreads[thIdx - 1] : undefined
                          const showDividerBefore = Boolean(member && prevTh && !resolveMemberForThread(prevTh, members))
                          const memberToneIdx = member ? memberColorByHandle.get(member.handle.toLowerCase()) : undefined
                          const label = th.kind === 'main' ? t('sidebarMainChat') : th.title
                          const hasDistinctDisplayName = Boolean(
                            member && member.displayName && member.displayName.trim() && member.displayName.trim() !== member.handle,
                          )
                          const nonMemberIcon = th.kind === 'main' ? '#' : th.kind === 'dm' ? '@' : '💬'
                          const threadMenuId = `thread:${team.id}:${th.id}`
                          const threadMenuOpen = openMenu?.key === threadMenuId
                          const isMemberActive =
                            member?.state === 'running' || member?.state === 'waiting_approval'
                          const isMemberPausedOrError = member?.state === 'paused' || member?.state === 'error'
                          const pendingQueueCount = member?.pendingQueueCount ?? 0

                          return (
                            <React.Fragment key={th.id}>
                              {showDividerBefore && <div className={styles.tbThreadDivider} />}
                              <div className={styles.tbThreadRow}>
                                <button
                                  type="button"
                                  className={`${styles.tbThreadBtn} ${member ? styles.tbThreadBtnMember : ''} ${isActive ? styles.tbThreadBtnActive : ''}`}
                                  onClick={() => onOpenConversation(team.id, th.id)}
                                >
                                  <span className={styles.tbThreadLabelWrap}>
                                    {member ? (
                                      <MemberAvatar
                                        kind="member"
                                        avatarId={resolveMemberAvatarId(member, memberToneIdx)}
                                        runtime={member.runtime}
                                        size={28}
                                        toneIdx={memberToneIdx}
                                        title={formatRuntime(t, member.runtime)}
                                      />
                                    ) : (
                                      <span aria-hidden="true" style={{ flex: 'none' }}>
                                        {nonMemberIcon}
                                      </span>
                                    )}
                                    {member ? (
                                      <span className={styles.tbMemberNameStack}>
                                        <span
                                          className={styles.tbMemberPrimaryName}
                                          title={hasDistinctDisplayName ? `${member.displayName} (${member.handle})` : member.handle}
                                        >
                                          {hasDistinctDisplayName ? member.displayName : member.handle}
                                        </span>
                                        {hasDistinctDisplayName && (
                                          <span className={styles.tbMemberSecondaryId}>{member.handle}</span>
                                        )}
                                      </span>
                                    ) : (
                                      <span className={styles.tbThreadTitleText}>
                                        {label}
                                        {th.kind !== 'main' && th.kind !== 'dm' && (
                                          <span className={styles.muted} style={{ marginLeft: 4 }}>
                                            [{formatThreadKind(t, th.kind)}]
                                          </span>
                                        )}
                                      </span>
                                    )}
                                  </span>
                                  {humanAttentionCount > 0 && (
                                    <span className={`${styles.badge} ${styles.badgeWarn}`}>@{humanAttentionCount}</span>
                                  )}
                                </button>
                              {member && (isMemberActive || isMemberPausedOrError || pendingQueueCount > 0) && (
                                <div className={styles.tbThreadStatusCluster} data-member-status={member.handle}>
                                  {isMemberActive && (
                                    <span
                                      role="status"
                                      className={`${styles.tbRunningSpinner} ${
                                        member.state === 'waiting_approval' ? styles.tbRunningSpinnerWaiting : ''
                                      }`}
                                      title={
                                        member.state === 'waiting_approval'
                                          ? t('sidebarMemberWaitingApprovalAria', { handle: member.handle })
                                          : t('sidebarMemberRunningAria', { handle: member.handle })
                                      }
                                      aria-label={
                                        member.state === 'waiting_approval'
                                          ? t('sidebarMemberWaitingApprovalAria', { handle: member.handle })
                                          : t('sidebarMemberRunningAria', { handle: member.handle })
                                      }
                                    />
                                  )}
                                  {isMemberPausedOrError && (
                                    <span
                                      className={`${styles.tbPausedHintBadge} ${
                                        member.state === 'error' ? styles.tbErrorHintBadge : ''
                                      }`}
                                      title={
                                        member.state === 'error'
                                          ? member.lastError
                                            ? t('sidebarMemberErrorReasonTooltip', { reason: member.lastError })
                                            : formatMemberState(t, member.state)
                                          : member.lastError
                                            ? t('sidebarMemberPausedReasonTooltip', { reason: member.lastError })
                                            : t('sidebarMemberPausedTooltip')
                                      }
                                    >
                                      {formatMemberState(t, member.state)}
                                    </span>
                                  )}
                                  {pendingQueueCount > 0 && (
                                    <button
                                      type="button"
                                      className={styles.tbQueueCountBadge}
                                      data-queue-count={pendingQueueCount}
                                      title={t('sidebarPendingQueueTitle', { count: pendingQueueCount })}
                                      aria-label={t('sidebarPendingQueueTitle', { count: pendingQueueCount })}
                                      onClick={e => {
                                        e.stopPropagation()
                                        setInspectingQueueMember({ teamId: team.id, memberId: member.id })
                                      }}
                                    >
                                      {pendingQueueCount}
                                    </button>
                                  )}
                                </div>
                              )}
                              {member && (
                                <div className={styles.tbActionAnchor} data-tb-dropdown="">
                                  <button
                                    type="button"
                                    className={`${styles.tbThreadMoreBtn} ${threadMenuOpen ? styles.tbThreadMoreBtnOpen : ''}`}
                                    title={t('memberThreadMenuAria', { handle: member.handle })}
                                    aria-label={t('memberThreadMenuAria', { handle: member.handle })}
                                    aria-expanded={threadMenuOpen}
                                    aria-haspopup="menu"
                                    disabled={actionBusy}
                                    onClick={e => {
                                      e.stopPropagation()
                                      if (threadMenuOpen) {
                                        setOpenMenu(null)
                                      } else {
                                        const anchor = computeMenuAnchor(e.currentTarget, 184)
                                        setOpenMenu({
                                          key: threadMenuId,
                                          ...anchor,
                                          kind: 'member',
                                          teamId: team.id,
                                          threadId: th.id,
                                          member,
                                        })
                                      }
                                    }}
                                  >
                                    <MoreIcon />
                                  </button>
                                </div>
                              )}
                              </div>
                            </React.Fragment>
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

      {openMenu &&
        (() => {
          const menuStyle: React.CSSProperties = {
            top: openMenu.top,
            left: openMenu.left,
            ...(openMenu.flipUp ? { transform: 'translateY(-100%)' } : {}),
          }
          const menuNode =
            openMenu.kind === 'project' ? (
              <div className={styles.tbDropdownMenu} style={menuStyle} role="menu" data-tb-dropdown="">
                <button
                  type="button"
                  role="menuitem"
                  className={`${styles.tbDropdownItem} ${styles.tbDropdownItemDanger}`}
                  onClick={e => {
                    e.stopPropagation()
                    const targetTeam = openMenu.team
                    setOpenMenu(null)
                    setRemoveError(null)
                    setRemovingProject(targetTeam)
                  }}
                >
                  {t('removeProjectBtn')}
                </button>
              </div>
            ) : (
              <div className={styles.tbDropdownMenu} style={menuStyle} role="menu" data-tb-dropdown="">
                {openMenu.member.state === 'paused' || openMenu.member.state === 'error' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.tbDropdownItem}
                    onClick={e => {
                      e.stopPropagation()
                      const { teamId, member } = openMenu
                      void runMemberQuickAction(teamId, async () => {
                        await api.setMemberState({ teamId, memberId: member.id, state: 'idle' })
                      })
                    }}
                  >
                    {t('membersResume')}
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.tbDropdownItem}
                    onClick={e => {
                      e.stopPropagation()
                      const { teamId, member } = openMenu
                      void runMemberQuickAction(teamId, async () => {
                        await api.setMemberState({ teamId, memberId: member.id, state: 'paused' })
                      })
                    }}
                  >
                    {t('membersPause')}
                  </button>
                )}
                {(openMenu.member.pendingQueueCount ?? 0) > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.tbDropdownItem}
                    onClick={e => {
                      e.stopPropagation()
                      const { teamId, member } = openMenu
                      setOpenMenu(null)
                      setInspectingQueueMember({ teamId, memberId: member.id })
                    }}
                  >
                    {t('sidebarViewQueueBtn', { count: openMenu.member.pendingQueueCount ?? 0 })}
                  </button>
                )}
                {(openMenu.member.pendingQueueCount ?? 0) > 0 && api.clearMemberQueue && (
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.tbDropdownItem}
                    onClick={e => {
                      e.stopPropagation()
                      const { teamId, member } = openMenu
                      setOpenMenu(null)
                      setClearQueueError(null)
                      setClearingQueueMember({
                        teamId,
                        member,
                        count: member.pendingQueueCount ?? 0,
                      })
                    }}
                  >
                    {t('sidebarClearQueueBtn', { count: openMenu.member.pendingQueueCount ?? 0 })}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={styles.tbDropdownItem}
                  onClick={e => {
                    e.stopPropagation()
                    const { teamId, member } = openMenu
                    void runMemberQuickAction(teamId, async () => {
                      await api.rebuildMemberSession(teamId, member.id)
                    })
                  }}
                >
                  {t('membersRebuildSession')}
                </button>
                {openMenu.member.state === 'paused' && api.updateMember && (
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.tbDropdownItem}
                    onClick={e => {
                      e.stopPropagation()
                      const { teamId, member } = openMenu
                      setOpenMenu(null)
                      setEditingMember({ teamId, member })
                    }}
                  >
                    {t('membersEditBtn')}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={styles.tbDropdownItem}
                  onClick={e => {
                    e.stopPropagation()
                    const { teamId, member } = openMenu
                    setOpenMenu(null)
                    setRenameError(null)
                    setRenameValue(member.displayName || member.handle)
                    setRenamingMember({ teamId, member })
                  }}
                >
                  {t('membersRenameBtn')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`${styles.tbDropdownItem} ${styles.tbDropdownItemDanger}`}
                  onClick={e => {
                    e.stopPropagation()
                    const { teamId, threadId, member } = openMenu
                    setOpenMenu(null)
                    setArchiveError(null)
                    setArchivingMember({ teamId, threadId, member })
                  }}
                >
                  {t('membersArchive')}
                </button>
              </div>
            )
          return typeof document !== 'undefined' && document.body ? createPortal(menuNode, document.body) : menuNode
        })()}

      <EditMemberModal
        open={editingMember !== null}
        member={editingMember?.member ?? null}
        toneIdx={
          editingMember
            ? buildMemberColorIndexMap(data.snapshots[editingMember.teamId]?.members ?? []).get(
                editingMember.member.handle.toLowerCase(),
              )
            : undefined
        }
        team={
          editingMember
            ? data.teams.find(tm => tm.id === editingMember.teamId) ??
              data.snapshots[editingMember.teamId]?.team ??
              null
            : null
        }
        roles={editingMember ? (data.snapshots[editingMember.teamId]?.roles ?? []) : []}
        api={api}
        onClose={() => setEditingMember(null)}
        onSaved={async () => {
          if (editingMember) {
            await dataStore.refreshTeam(editingMember.teamId)
          }
        }}
      />

      {renameModal && typeof document !== 'undefined' && document.body
        ? createPortal(renameModal, document.body)
        : renameModal}
      {inspectQueueModal && typeof document !== 'undefined' && document.body
        ? createPortal(inspectQueueModal, document.body)
        : inspectQueueModal}
      {clearQueueModal && typeof document !== 'undefined' && document.body
        ? createPortal(clearQueueModal, document.body)
        : clearQueueModal}
      {archiveConfirmModal && typeof document !== 'undefined' && document.body
        ? createPortal(archiveConfirmModal, document.body)
        : archiveConfirmModal}
      {removeProjectModal && typeof document !== 'undefined' && document.body
        ? createPortal(removeProjectModal, document.body)
        : removeProjectModal}
    </section>
  )
}
