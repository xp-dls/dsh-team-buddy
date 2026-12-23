import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Task, TaskDiffResult, TaskStatus, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID, type TeamBuddyClientApi } from '../types.js'
import { formatTaskStatus, useI18n, type I18nKey } from '../i18n.js'
import {
  EMPTY_PROJECT_TASK_FILTER,
  matchesProjectTaskFilter,
  ProjectTaskFilters,
  type ProjectTaskFilter,
} from './ProjectTaskFilters.js'
import styles from '../styles.module.css'

export interface TasksPageProps {
  readonly snapshots: readonly TeamSnapshot[]
  readonly activeTeamId?: string
  readonly api: TeamBuddyClientApi
  readonly onRefresh: (teamId: string) => Promise<void>
}

const COLUMNS: readonly { status: TaskStatus; labelKey: I18nKey }[] = [
  { status: 'open', labelKey: 'tasksColOpen' },
  { status: 'in_progress', labelKey: 'tasksColInProgress' },
  { status: 'review', labelKey: 'tasksColReview' },
  { status: 'done', labelKey: 'tasksColDone' },
]

function getTaskDisplayBranch(task: Task, workspaceIsGitRepo?: boolean): string | undefined {
  if (workspaceIsGitRepo === false) return undefined
  const raw = (task.sourceBranch ?? task.branch)?.trim()
  if (!raw) return undefined
  const sha = (task.sourceCommitSha ?? task.commitSha)?.trim()
  if (!sha && raw.toUpperCase() === 'HEAD') return undefined
  return raw
}

function isTaskMergeableToMain(task: Task, workspaceIsGitRepo?: boolean): boolean {
  if (workspaceIsGitRepo === false) return false
  if (task.mergeCommitSha) return false
  if (task.workspaceMode === 'shared') return false
  const sha = (task.sourceCommitSha ?? task.commitSha)?.trim()
  if (sha) return true
  const branch = (task.sourceBranch ?? task.branch)?.trim()
  return Boolean(branch && branch.toUpperCase() !== 'HEAD')
}

export function TasksPage({ snapshots, activeTeamId, api, onRefresh }: TasksPageProps): React.ReactElement {
  const { t } = useI18n()
  const [filterTeamId, setFilterTeamId] = useState<string>(activeTeamId || '__all__')
  const [createOpen, setCreateOpen] = useState(false)
  const [modalTeamId, setModalTeamId] = useState<string>(activeTeamId || snapshots[0]?.team.id || '')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [acceptance, setAcceptance] = useState('')
  const [ownerId, setOwnerId] = useState('')
  const [reviewerId, setReviewerId] = useState('')
  const [creating, setCreating] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)
  const [removingTask, setRemovingTask] = useState<{ readonly teamId: string; readonly task: Task } | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [inspectTarget, setInspectTarget] = useState<{ readonly teamId: string; readonly taskId: string } | null>(null)
  const [taskDiff, setTaskDiff] = useState<TaskDiffResult | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [collapsedTeamIds, setCollapsedTeamIds] = useState<Readonly<Record<string, boolean>>>({})
  const [filtersByTeamId, setFiltersByTeamId] = useState<Readonly<Record<string, ProjectTaskFilter>>>({})

  const toggleProjectCollapsed = (teamId: string) => {
    setCollapsedTeamIds(prev => ({ ...prev, [teamId]: !prev[teamId] }))
  }

  const setProjectFilter = (teamId: string, next: ProjectTaskFilter) => {
    setFiltersByTeamId(prev => ({ ...prev, [teamId]: next }))
  }

  const visibleSnapshots =
    filterTeamId === '__all__'
      ? snapshots
      : snapshots.filter(s => s.team.id === filterTeamId)

  const defaultCreateTeamId =
    (filterTeamId !== '__all__' ? snapshots.find(s => s.team.id === filterTeamId)?.team.id : undefined) ??
    activeTeamId ??
    snapshots[0]?.team.id ??
    ''

  const createTarget = snapshots.find(s => s.team.id === modalTeamId) ?? snapshots[0]
  const createActiveMembers = createTarget ? createTarget.members.filter(m => m.state !== 'archived') : []

  useEffect(() => {
    if (!createOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) {
        setCreateOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [createOpen, creating])

  useEffect(() => {
    if (!inspectTarget) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectTarget(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [inspectTarget])

  useEffect(() => {
    if (!inspectTarget) {
      setTaskDiff(null)
      setDiffError(null)
      setLoadingDiff(false)
      return
    }
    const targetSnap = snapshots.find(s => s.team.id === inspectTarget.teamId)
    const targetTask = targetSnap?.tasks.find(item => item.id === inspectTarget.taskId)
    const shouldFetchDiff = Boolean(
      targetTask &&
        (targetTask.verificationEvidence ||
          isTaskMergeableToMain(targetTask, targetSnap?.workspaceIsGitRepo) ||
          getTaskDisplayBranch(targetTask, targetSnap?.workspaceIsGitRepo)),
    )
    if (!shouldFetchDiff || typeof api.getTaskDiff !== 'function') {
      setTaskDiff(null)
      setDiffError(null)
      setLoadingDiff(false)
      return
    }
    let cancelled = false
    setLoadingDiff(true)
    setDiffError(null)
    void api
      .getTaskDiff({ teamId: inspectTarget.teamId, taskId: inspectTarget.taskId })
      .then(res => {
        if (!cancelled) setTaskDiff(res)
      })
      .catch(err => {
        if (!cancelled) setDiffError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, inspectTarget, snapshots])

  const openCreateModal = () => {
    setModalTeamId(defaultCreateTeamId)
    setTitle('')
    setDescription('')
    setAcceptance('')
    setOwnerId('')
    setReviewerId('')
    setModalError(null)
    setCreateOpen(true)
  }

  const closeCreateModal = () => {
    if (creating) return
    setCreateOpen(false)
    setModalError(null)
  }

  const formatActor = (snap: TeamSnapshot, actorId?: string): string => {
    if (!actorId) return t('tasksUnassigned')
    if (actorId === HUMAN_ACTOR_ID) return t('humanMemberLabel')
    const m = snap.members.find(item => item.id === actorId)
    return m ? `@${m.handle}` : actorId
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!createTarget || !title.trim() || creating) return
    if (ownerId && reviewerId && ownerId === reviewerId) {
      setModalError(t('tasksSameOwnerReviewerError'))
      return
    }
    setModalError(null)
    setCreating(true)
    try {
      await api.createTask({
        teamId: createTarget.team.id,
        title: title.trim(),
        description: description.trim(),
        acceptance: acceptance.trim(),
        ...(ownerId ? { ownerMemberId: ownerId } : {}),
        ...(reviewerId ? { reviewerMemberId: reviewerId } : {}),
      })
      setCreateOpen(false)
      setTitle('')
      setDescription('')
      setAcceptance('')
      setOwnerId('')
      setReviewerId('')
      await onRefresh(createTarget.team.id)
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const handleMoveTask = async (teamId: string, task: Task, status: TaskStatus) => {
    setError(null)
    setBusyTaskId(task.id)
    try {
      await api.updateTask({ teamId, taskId: task.id, status })
      await onRefresh(teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyTaskId(null)
    }
  }

  const handleWakeTaskOwner = async (teamId: string, task: Task) => {
    setError(null)
    setBusyTaskId(task.id)
    try {
      await api.updateTask({
        teamId,
        taskId: task.id,
        ...(task.status === 'blocked' ? { status: 'in_progress' as TaskStatus } : {}),
        wakeOwner: true,
      })
      await onRefresh(teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyTaskId(null)
    }
  }

  const handleConfirmRemoveTask = async () => {
    if (!removingTask || typeof api.deleteTask !== 'function') return
    setError(null)
    setRemoveBusy(true)
    try {
      await api.deleteTask({ teamId: removingTask.teamId, taskId: removingTask.task.id })
      setRemovingTask(null)
      await onRefresh(removingTask.teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRemoveBusy(false)
    }
  }

  const handleReview = async (teamId: string, taskId: string, approved: boolean, mergeToMain = false) => {
    setError(null)
    setBusyTaskId(taskId)
    try {
      await api.reviewTask({
        teamId,
        taskId,
        approved,
        note: approved ? t('tasksApprovedNote') : t('tasksChangesRequestedNote'),
        ...(mergeToMain ? { mergeToMain: true } : {}),
      })
      await onRefresh(teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyTaskId(null)
    }
  }

  const handleMergeToMain = async (teamId: string, taskId: string) => {
    if (typeof api.mergeTaskToMain !== 'function') return
    setError(null)
    setBusyTaskId(taskId)
    try {
      await api.mergeTaskToMain({ teamId, taskId })
      await onRefresh(teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyTaskId(null)
    }
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <h3 style={{ margin: 0 }}>{t('tabTasks')}</h3>
          <label htmlFor="tb-tasks-project-filter" className={styles.muted}>
            {t('projectFilterLabel')}
          </label>
          <select
            id="tb-tasks-project-filter"
            className={styles.teamSelect}
            value={filterTeamId}
            onChange={e => setFilterTeamId(e.target.value)}
          >
            <option value="__all__">{t('allProjectsOption')} ({snapshots.length})</option>
            {snapshots.map(s => (
              <option key={s.team.id} value={s.team.id}>
                {s.team.name} ({s.tasks.length})
              </option>
            ))}
          </select>
        </div>
        {snapshots.length > 0 && (
          <div className={styles.headerGroup}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={openCreateModal}
            >
              + {t('tasksCreateBtn')}
            </button>
          </div>
        )}
      </header>

      <div className={styles.content}>
        {error && (
          <div className={styles.card} style={{ borderColor: 'var(--dsw-alias-state-error-primary, #cf222e)' }}>
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: 0 }}>{error}</p>
          </div>
        )}

        {visibleSnapshots.map(snap => {
          const isCollapsed = Boolean(collapsedTeamIds[snap.team.id])
          const projectFilter = filtersByTeamId[snap.team.id] ?? EMPTY_PROJECT_TASK_FILTER
          const filteredTasks = snap.tasks.filter(task => matchesProjectTaskFilter(task, projectFilter))
          const colCounts = COLUMNS.map(col => ({
            col,
            items: filteredTasks.filter(
              task =>
                task.status === col.status ||
                (col.status === 'in_progress' && (task.status === 'blocked' || task.status === 'paused')),
            ),
          }))
          return (
          <section key={snap.team.id} data-tb-tasks-project={snap.team.id} style={{ marginBottom: 18 }}>
            <div
              className={styles.tbProjectSectionHeader}
              onClick={() => toggleProjectCollapsed(snap.team.id)}
            >
              <button
                type="button"
                className={styles.tbProjectSectionToggle}
                aria-expanded={!isCollapsed}
                aria-label={t('tasksProjectToggleAria', { name: snap.team.name })}
                onClick={e => {
                  e.stopPropagation()
                  toggleProjectCollapsed(snap.team.id)
                }}
              >
                <span aria-hidden="true" style={{ fontSize: 12, width: 12, display: 'inline-block' }}>
                  {isCollapsed ? '▸' : '▾'}
                </span>
                <h4 style={{ margin: 0, whiteSpace: 'nowrap' }}>📁 {snap.team.name}</h4>
                <span className={styles.muted} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {snap.team.workspacePath}
                </span>
              </button>
              <div className={styles.row} style={{ gap: 6, flexShrink: 0 }}>
                {isCollapsed ? (
                  colCounts.map(({ col, items }) => (
                    <span key={col.status} className={styles.badge}>
                      {t(col.labelKey)} {items.length}
                    </span>
                  ))
                ) : (
                  <ProjectTaskFilters
                    teamId={snap.team.id}
                    teamName={snap.team.name}
                    members={snap.members}
                    filter={projectFilter}
                    onChange={next => setProjectFilter(snap.team.id, next)}
                  />
                )}
                <button
                  type="button"
                  className={styles.btn}
                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                  aria-expanded={!isCollapsed}
                  onClick={e => {
                    e.stopPropagation()
                    toggleProjectCollapsed(snap.team.id)
                  }}
                >
                  {isCollapsed ? t('tasksProjectExpand') : t('tasksProjectCollapse')}
                </button>
              </div>
            </div>

            {!isCollapsed && (
            <div className={styles.kanban}>
              {colCounts.map(({ col, items }) => {
                return (
                  <div key={col.status} className={`${styles.card} ${styles.kanbanCol}`} data-tb-kanban-col={col.status}>
                    <h4 className={styles.kanbanColHeader}>
                      {t(col.labelKey)} ({items.length})
                    </h4>
                    <div className={styles.kanbanColBody}>
                    {items.map(task => {
                      const needsHumanConfirm =
                        task.status === 'review' &&
                        (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID)
                      const ownedByHuman = task.ownerMemberId === HUMAN_ACTOR_ID
                      const ownerMember =
                        task.ownerMemberId && task.ownerMemberId !== HUMAN_ACTOR_ID
                          ? snap.members.find(m => m.id === task.ownerMemberId)
                          : undefined
                      const canWakeIdleOwner = Boolean(
                        ownerMember &&
                          ownerMember.state !== 'running' &&
                          ownerMember.state !== 'provisioning' &&
                          ownerMember.state !== 'waiting_approval' &&
                          ownerMember.state !== 'paused' &&
                          ownerMember.state !== 'archived' &&
                          !ownerMember.activeRunId &&
                          !(ownerMember.pendingQueueCount && ownerMember.pendingQueueCount > 0),
                      )
                      const displayBranch = getTaskDisplayBranch(task, snap.workspaceIsGitRepo)
                      const hasMergeableGitRef = isTaskMergeableToMain(task, snap.workspaceIsGitRepo)
                      const isTaskBusy = busyTaskId === task.id

                      return (
                        <div
                          key={task.id}
                          className={`${styles.card} ${styles.tbTaskCard}`}
                          data-task-card={task.id}
                          style={{
                            borderColor: needsHumanConfirm
                              ? 'var(--dsw-alias-state-warn-primary, #9a6700)'
                              : task.status === 'paused'
                                ? 'var(--dsw-alias-border-l3, #d0d7de)'
                                : undefined,
                            opacity: task.status === 'paused' ? 0.88 : undefined,
                          }}
                          onClick={() => setInspectTarget({ teamId: snap.team.id, taskId: task.id })}
                        >
                          <div className={styles.row} style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                            <strong className={styles.tbTaskCardTitle} title={task.title}>
                              {task.title}
                            </strong>
                            <div className={styles.row} style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {task.kind === 'review_merge' && (
                                <span className={`${styles.badge} ${styles.badgeSuccess}`}>{t('tasksReviewMergeBadge')}</span>
                              )}
                              {task.mergeCommitSha && (
                                <span className={`${styles.badge} ${styles.badgeSuccess}`}>{t('tasksMergedBadge')}</span>
                              )}
                              {task.stage && task.stage !== 'review_merge' && (
                                <span className={styles.badge}>{t('tasksStageBadge', { stage: task.stage })}</span>
                              )}
                              {task.rejectionCount && task.rejectionCount > 0 && (
                                <span className={`${styles.badge} ${styles.badgeWarn}`}>
                                  {t('tasksRejectionsBadge', { count: task.rejectionCount })}
                                </span>
                              )}
                              {task.status === 'paused' && (
                                <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('tasksPausedBadge')}</span>
                              )}
                              {task.status === 'blocked' && (
                                <span className={`${styles.badge} ${styles.badgeDanger}`}>{t('tasksBlockedBadge')}</span>
                              )}
                              {needsHumanConfirm && (
                                <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('taskNeedsHumanConfirm')}</span>
                              )}
                            </div>
                          </div>
                          {task.description && (
                            <p className={`${styles.muted} ${styles.tbTaskCardDesc}`}>
                              {task.description}
                            </p>
                          )}
                          <div className={styles.tbTaskCardMeta}>
                            <span className={styles.muted}>
                              {t('tasksOwnerLine', { owner: formatActor(snap, task.ownerMemberId) })}
                            </span>
                            <span className={styles.muted}>·</span>
                            <span className={styles.muted}>
                              {t('tasksReviewerLine', { reviewer: formatActor(snap, task.reviewerMemberId) })}
                            </span>
                            {task.dependsOn && task.dependsOn.length > 0 && (
                              <span className={styles.badge}>
                                {t('tasksCardDepsCount', { count: task.dependsOn.length })}
                              </span>
                            )}
                            {task.artifacts && task.artifacts.length > 0 && (
                              <span className={styles.badge}>
                                {t('tasksCardArtifactsCount', { count: task.artifacts.length })}
                              </span>
                            )}
                            {displayBranch && (
                              <span className={`${styles.badge} ${styles.mono}`}>
                                {displayBranch}
                                {(task.sourceCommitSha ?? task.commitSha)
                                  ? ` @ ${(task.sourceCommitSha ?? task.commitSha)!.slice(0, 7)}`
                                  : ''}
                              </span>
                            )}
                            {task.mergeCommitSha && (
                              <span className={`${styles.badge} ${styles.mono}`}>
                                {t('tasksMergeCommitLine', { sha: task.mergeCommitSha.slice(0, 8) })}
                              </span>
                            )}
                          </div>

                          {task.verificationEvidence && (
                            <div className={styles.tbTrustBadgeRow}>
                              {task.verificationEvidence.commands && task.verificationEvidence.commands.length > 0 && (
                                <span
                                  className={`${styles.badge} ${
                                    task.verificationEvidence.allPassed ? styles.badgeSuccess : styles.badgeDanger
                                  }`}
                                >
                                  {t(
                                    task.verificationEvidence.allPassed
                                      ? 'tasksEvidenceBadgePass'
                                      : 'tasksEvidenceBadgeFail',
                                    {
                                      passed: task.verificationEvidence.commands.filter(c => c.passed).length,
                                      total: task.verificationEvidence.commands.length,
                                    },
                                  )}
                                </span>
                              )}
                              {task.verificationEvidence.diffStat && (
                                <span
                                  className={`${styles.badge} ${
                                    task.verificationEvidence.diffStat.insertions +
                                      task.verificationEvidence.diffStat.deletions >
                                    500
                                      ? styles.badgeWarn
                                      : ''
                                  }`}
                                >
                                  {t('tasksEvidenceBadgeDiff', {
                                    files: task.verificationEvidence.diffStat.filesChanged,
                                    ins: task.verificationEvidence.diffStat.insertions,
                                    del: task.verificationEvidence.diffStat.deletions,
                                  })}
                                </span>
                              )}
                              {task.verificationEvidence.checklist && task.verificationEvidence.checklist.length > 0 && (
                                <span
                                  className={`${styles.badge} ${
                                    task.verificationEvidence.checklist.some(i => i.status === 'fail')
                                      ? styles.badgeDanger
                                      : task.verificationEvidence.checklist.some(i => i.status === 'warn')
                                        ? styles.badgeWarn
                                        : styles.badgeSuccess
                                  }`}
                                >
                                  {t('tasksEvidenceBadgeChecklist', {
                                    passed: task.verificationEvidence.checklist.filter(i => i.status === 'pass').length,
                                    total: task.verificationEvidence.checklist.length,
                                  })}
                                </span>
                              )}
                              {task.verificationEvidence.validatorTestFiles &&
                                task.verificationEvidence.validatorTestFiles.length > 0 && (
                                  <span className={styles.badge}>
                                    {t('tasksEvidenceBadgeTests', {
                                      count: task.verificationEvidence.validatorTestFiles.length,
                                    })}
                                  </span>
                                )}
                            </div>
                          )}

                          <div
                            className={styles.row}
                            style={{ marginTop: 8, flexWrap: 'wrap', gap: 6 }}
                            onClick={e => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className={styles.btn}
                              onClick={() => setInspectTarget({ teamId: snap.team.id, taskId: task.id })}
                            >
                              {task.verificationEvidence ||
                              ((task.status === 'review' || task.status === 'done') && hasMergeableGitRef)
                                ? t('tasksInspectEvidenceBtn')
                                : t('tasksViewDetailBtn')}
                            </button>

                            {ownedByHuman && task.status === 'open' && (
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnPrimary}`}
                                onClick={() => void handleMoveTask(snap.team.id, task, 'in_progress')}
                              >
                                {t('taskStartWork')}
                              </button>
                            )}

                            {(task.status === 'in_progress' || task.status === 'blocked') && (
                              <>
                                <button
                                  type="button"
                                  className={styles.btn}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleMoveTask(snap.team.id, task, 'paused')}
                                >
                                  {t('tasksPauseBtn')}
                                </button>
                                {ownedByHuman ? (
                                  <>
                                    <button
                                      type="button"
                                      className={styles.btn}
                                      disabled={isTaskBusy}
                                      onClick={() => void handleMoveTask(snap.team.id, task, 'review')}
                                    >
                                      {t('taskSubmitReview')}
                                    </button>
                                    <button
                                      type="button"
                                      className={`${styles.btn} ${styles.btnPrimary}`}
                                      disabled={isTaskBusy}
                                      onClick={() => void handleMoveTask(snap.team.id, task, 'done')}
                                    >
                                      {t('taskMarkDone')}
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {canWakeIdleOwner && (
                                      <button
                                        type="button"
                                        className={styles.btn}
                                        disabled={isTaskBusy}
                                        onClick={() => void handleWakeTaskOwner(snap.team.id, task)}
                                      >
                                        {t('tasksWakeOwnerBtn')}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className={`${styles.btn} ${styles.btnPrimary}`}
                                      disabled={isTaskBusy}
                                      onClick={() => void handleMoveTask(snap.team.id, task, 'done')}
                                    >
                                      {t('taskMarkDone')}
                                    </button>
                                  </>
                                )}
                              </>
                            )}

                            {task.status === 'paused' && (
                              <>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleMoveTask(snap.team.id, task, 'in_progress')}
                                >
                                  {t('tasksResumeBtn')}
                                </button>
                                {api.deleteTask && (
                                  <button
                                    type="button"
                                    className={`${styles.btn} ${styles.btnDanger}`}
                                    disabled={isTaskBusy}
                                    onClick={() => setRemovingTask({ teamId: snap.team.id, task })}
                                  >
                                    {t('tasksRemoveBtn')}
                                  </button>
                                )}
                              </>
                            )}

                            {task.status === 'review' && (
                              <>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleReview(snap.team.id, task.id, true, false)}
                                >
                                  {t('tasksApprove')}
                                </button>
                                {hasMergeableGitRef && !task.mergeCommitSha && (
                                  <button
                                    type="button"
                                    className={`${styles.btn} ${styles.btnPrimary}`}
                                    disabled={isTaskBusy}
                                    onClick={() => void handleReview(snap.team.id, task.id, true, true)}
                                  >
                                    {isTaskBusy ? t('tasksMerging') : t('tasksApproveAndMerge')}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.btn}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleReview(snap.team.id, task.id, false, false)}
                                >
                                  {t('tasksRequestChanges')}
                                </button>
                              </>
                            )}

                            {task.status === 'done' &&
                              hasMergeableGitRef &&
                              !task.mergeCommitSha &&
                              api.mergeTaskToMain && (
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleMergeToMain(snap.team.id, task.id)}
                                >
                                  {isTaskBusy ? t('tasksMerging') : t('tasksMergeToMain')}
                                </button>
                              )}
                          </div>
                        </div>
                      )
                    })}
                    </div>
                  </div>
                )
              })}
            </div>
            )}
          </section>
          )
        })}
      </div>

      {removingTask &&
        createPortal(
          <div
            className={styles.modalBackdrop}
            role="presentation"
            onClick={e => {
              if (e.target === e.currentTarget && !removeBusy) setRemovingTask(null)
            }}
          >
            <div
              className={styles.modalDialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="tb-remove-task-modal-title"
            >
              <div className={styles.modalHeader}>
                <h3 id="tb-remove-task-modal-title" style={{ margin: 0, fontSize: 16 }}>
                  {t('tasksRemoveModalTitle')}
                </h3>
              </div>
              <p className={styles.muted} style={{ margin: '0 0 14px', lineHeight: 1.55 }}>
                {t('tasksRemoveModalWarning', { title: removingTask.task.title })}
              </p>
              <div className={styles.modalFooter}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={removeBusy}
                  onClick={() => setRemovingTask(null)}
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  disabled={removeBusy}
                  onClick={() => void handleConfirmRemoveTask()}
                >
                  {t('tasksRemoveConfirmBtn')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {createOpen &&
        createTarget &&
        createPortal(
          <div
            className={styles.modalBackdrop}
            role="presentation"
            onClick={e => {
              if (e.target === e.currentTarget) closeCreateModal()
            }}
          >
            <div
              className={`${styles.modalDialog} ${styles.tbTaskModalDialog}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby="tb-create-task-modal-title"
            >
              <div className={styles.modalHeader}>
                <h3 id="tb-create-task-modal-title" style={{ margin: 0, fontSize: 16 }}>
                  {t('tasksCreateHeading')}
                </h3>
                <button
                  type="button"
                  className={styles.tbIconBtn}
                  aria-label={t('cancel')}
                  disabled={creating}
                  onClick={closeCreateModal}
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleCreate}>
                {snapshots.length > 1 ? (
                  <div className={styles.modalField}>
                    <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-project">
                      {t('tasksProjectLabel')}
                    </label>
                    <select
                      id="tb-task-modal-project"
                      aria-label={t('tasksProjectLabel')}
                      className={styles.tbTaskSelect}
                      value={createTarget.team.id}
                      onChange={e => {
                        setModalTeamId(e.target.value)
                        setOwnerId('')
                        setReviewerId('')
                        setModalError(null)
                      }}
                    >
                      {snapshots.map(s => (
                        <option key={s.team.id} value={s.team.id}>
                          {s.team.name} ({s.team.workspacePath})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className={styles.modalField}>
                    <span className={styles.tbTaskFieldLabel}>{t('tasksProjectLabel')}</span>
                    <div className={styles.row} style={{ gap: 8 }}>
                      <span className={styles.badge}>{createTarget.team.name}</span>
                      <span className={styles.muted}>{createTarget.team.workspacePath}</span>
                    </div>
                  </div>
                )}

                <div className={styles.modalField}>
                  <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-title">
                    {t('tasksTitleAria')} *
                  </label>
                  <input
                    id="tb-task-modal-title"
                    aria-label={t('tasksTitleAria')}
                    className={styles.tbTaskInput}
                    placeholder={t('tasksTitlePlaceholder')}
                    value={title}
                    onChange={e => {
                      setTitle(e.target.value)
                      setModalError(null)
                    }}
                    autoFocus
                  />
                </div>

                <div className={styles.tbTaskModalGrid2}>
                  <div className={styles.modalField}>
                    <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-owner">
                      {t('tasksOwnerAria')}
                    </label>
                    <select
                      id="tb-task-modal-owner"
                      aria-label={t('tasksOwnerAria')}
                      className={styles.tbTaskSelect}
                      value={ownerId}
                      onChange={e => {
                        setOwnerId(e.target.value)
                        setModalError(null)
                      }}
                    >
                      <option value="">{t('tasksOwnerOptional')}</option>
                      <option value={HUMAN_ACTOR_ID}>{t('humanMemberLabel')}</option>
                      {createActiveMembers.map(m => (
                        <option key={m.id} value={m.id}>
                          @{m.handle}
                          {m.displayName && m.displayName !== m.handle ? ` (${m.displayName})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className={styles.modalField}>
                    <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-reviewer">
                      {t('tasksReviewerAria')}
                    </label>
                    <select
                      id="tb-task-modal-reviewer"
                      aria-label={t('tasksReviewerAria')}
                      className={styles.tbTaskSelect}
                      value={reviewerId}
                      onChange={e => {
                        setReviewerId(e.target.value)
                        setModalError(null)
                      }}
                    >
                      <option value="">{t('tasksReviewerOptional')}</option>
                      <option value={HUMAN_ACTOR_ID}>{t('humanMemberLabel')}</option>
                      {createActiveMembers.map(m => (
                        <option key={m.id} value={m.id}>
                          @{m.handle}
                          {m.displayName && m.displayName !== m.handle ? ` (${m.displayName})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className={styles.modalField}>
                  <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-desc">
                    {t('tasksDescAria')}
                  </label>
                  <textarea
                    id="tb-task-modal-desc"
                    aria-label={t('tasksDescAria')}
                    className={styles.tbTaskTextarea}
                    rows={5}
                    placeholder={t('tasksDescPlaceholder')}
                    value={description}
                    onChange={e => setDescription(e.target.value)}
                  />
                </div>

                <div className={styles.modalField}>
                  <label className={styles.tbTaskFieldLabel} htmlFor="tb-task-modal-acceptance">
                    {t('tasksAcceptanceAria')}
                  </label>
                  <textarea
                    id="tb-task-modal-acceptance"
                    aria-label={t('tasksAcceptanceAria')}
                    className={`${styles.tbTaskTextarea} ${styles.tbTaskTextareaCompact}`}
                    rows={4}
                    placeholder={t('tasksAcceptancePlaceholder')}
                    value={acceptance}
                    onChange={e => setAcceptance(e.target.value)}
                  />
                </div>

                {modalError && (
                  <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>
                    {modalError}
                  </p>
                )}

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={creating}
                    onClick={closeCreateModal}
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={!title.trim() || creating}
                  >
                    {creating ? t('tasksCreatingBtn') : t('tasksCreateBtn')}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}

      {inspectTarget &&
        (() => {
          const inspectSnap = snapshots.find(s => s.team.id === inspectTarget.teamId)
          const inspectTask = inspectSnap?.tasks.find(item => item.id === inspectTarget.taskId)
          if (!inspectSnap || !inspectTask) return null
          const ev = inspectTask.verificationEvidence
          const commands = ev?.commands ?? []
          const passedCmds = commands.filter(c => c.passed).length
          const checklist = ev?.checklist ?? []
          const passedChecklist = checklist.filter(c => c.status === 'pass').length
          const effectiveDiffStat = taskDiff?.diffStat ?? ev?.diffStat
          const totalDiffLines = effectiveDiffStat
            ? effectiveDiffStat.insertions + effectiveDiffStat.deletions
            : 0
          const inspectDisplayBranch = getTaskDisplayBranch(inspectTask, inspectSnap.workspaceIsGitRepo)
          const hasMergeable = isTaskMergeableToMain(inspectTask, inspectSnap.workspaceIsGitRepo)
          const inspectOwnedByHuman = inspectTask.ownerMemberId === HUMAN_ACTOR_ID
          const inspectOwnerMember =
            inspectTask.ownerMemberId && inspectTask.ownerMemberId !== HUMAN_ACTOR_ID
              ? inspectSnap.members.find(m => m.id === inspectTask.ownerMemberId)
              : undefined
          const inspectCanWakeIdleOwner = Boolean(
            inspectOwnerMember &&
              inspectOwnerMember.state !== 'running' &&
              inspectOwnerMember.state !== 'provisioning' &&
              inspectOwnerMember.state !== 'waiting_approval' &&
              inspectOwnerMember.state !== 'paused' &&
              inspectOwnerMember.state !== 'archived' &&
              !inspectOwnerMember.activeRunId &&
              !(inspectOwnerMember.pendingQueueCount && inspectOwnerMember.pendingQueueCount > 0),
          )
          const isInspectBusy = busyTaskId === inspectTask.id

          return createPortal(
            <div
              className={styles.modalBackdrop}
              role="presentation"
              onClick={e => {
                if (e.target === e.currentTarget) setInspectTarget(null)
              }}
            >
              <div
                className={`${styles.modalDialog} ${styles.tbEvidenceModalDialog}`}
                role="dialog"
                aria-modal="true"
                aria-labelledby="tb-evidence-modal-title"
              >
                <div className={styles.modalHeader}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h3 id="tb-evidence-modal-title" style={{ margin: 0, fontSize: 16, wordBreak: 'break-word' }}>
                      {ev ? `${t('tasksEvidenceModalTitle')}: ` : `${t('tasksDetailModalTitle')}: `}
                      {inspectTask.title}
                    </h3>
                    <div className={styles.row} style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
                      <span
                        className={`${styles.badge} ${
                          inspectTask.status === 'done'
                            ? styles.badgeSuccess
                            : inspectTask.status === 'blocked'
                              ? styles.badgeDanger
                              : inspectTask.status === 'paused' || inspectTask.status === 'review'
                                ? styles.badgeWarn
                                : ''
                        }`}
                      >
                        {formatTaskStatus(t, inspectTask.status)}
                      </span>
                      {inspectTask.kind === 'review_merge' && (
                        <span className={`${styles.badge} ${styles.badgeSuccess}`}>{t('tasksReviewMergeBadge')}</span>
                      )}
                      {inspectTask.stage && inspectTask.stage !== 'review_merge' && (
                        <span className={styles.badge}>{t('tasksStageBadge', { stage: inspectTask.stage })}</span>
                      )}
                      {inspectTask.mergeCommitSha && (
                        <span className={`${styles.badge} ${styles.badgeSuccess}`}>{t('tasksMergedBadge')}</span>
                      )}
                      {inspectTask.rejectionCount && inspectTask.rejectionCount > 0 && (
                        <span className={`${styles.badge} ${styles.badgeWarn}`}>
                          {t('tasksRejectionsBadge', { count: inspectTask.rejectionCount })}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.tbIconBtn}
                    aria-label={t('tasksCloseBtn')}
                    onClick={() => setInspectTarget(null)}
                  >
                    ✕
                  </button>
                </div>

                <div className={styles.tbEvidenceModalBody}>
                  <div className={styles.tbEvidenceSection}>
                    <div className={styles.tbTaskDetailMetaGrid}>
                      <div className={styles.muted}>
                        {t('tasksOwnerLine', { owner: formatActor(inspectSnap, inspectTask.ownerMemberId) })}
                      </div>
                      <div className={styles.muted}>
                        {t('tasksReviewerLine', { reviewer: formatActor(inspectSnap, inspectTask.reviewerMemberId) })}
                      </div>
                      <div className={styles.muted}>
                        {t('tasksDetailMetaMode', { mode: inspectTask.workspaceMode })}
                      </div>
                      <div className={styles.muted}>
                        {t('tasksDetailMetaUpdated', {
                          time: new Date(inspectTask.updatedAt).toLocaleString(),
                        })}
                      </div>
                      {inspectDisplayBranch && (
                        <div className={styles.mono}>
                          {t('tasksBranchLine', {
                            branch: `${inspectDisplayBranch}${
                              (inspectTask.sourceCommitSha ?? inspectTask.commitSha)
                                ? ` @ ${(inspectTask.sourceCommitSha ?? inspectTask.commitSha)!.slice(0, 10)}`
                                : ''
                            }`,
                          })}
                        </div>
                      )}
                      {inspectTask.mergeCommitSha && (
                        <div className={styles.mono}>
                          {t('tasksMergeCommitLine', { sha: inspectTask.mergeCommitSha.slice(0, 10) })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className={styles.tbEvidenceSection}>
                    <h4 className={styles.tbEvidenceSectionTitle}>{t('tasksDetailDescHeading')}</h4>
                    {inspectTask.description ? (
                      <div className={styles.tbTaskDetailPre}>{inspectTask.description}</div>
                    ) : (
                      <p className={styles.muted} style={{ margin: 0 }}>
                        {t('tasksDetailNoDesc')}
                      </p>
                    )}
                  </div>

                  {inspectTask.acceptance && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>{t('tasksDetailAcceptanceHeading')}</h4>
                      <div className={styles.tbTaskDetailPre}>{inspectTask.acceptance}</div>
                    </div>
                  )}

                  {inspectTask.dependsOn && inspectTask.dependsOn.length > 0 && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>
                        {t('tasksCardDepsCount', { count: inspectTask.dependsOn.length })}
                      </h4>
                      <ul className={styles.tbTaskArtifactList}>
                        {inspectTask.dependsOn.map(depId => {
                          const depTask = inspectSnap.tasks.find(tk => tk.id === depId)
                          return (
                            <li key={depId} className={styles.mono}>
                              {depTask ? `${depTask.title} (${depId})` : depId}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )}

                  {inspectTask.artifacts && inspectTask.artifacts.length > 0 && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>
                        {t('tasksCardArtifactsCount', { count: inspectTask.artifacts.length })}
                      </h4>
                      <ul className={`${styles.tbTaskArtifactList} ${styles.mono}`}>
                        {inspectTask.artifacts.map(art => (
                          <li key={art}>{art}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {ev?.auditSummary && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>{t('tasksEvidenceSummaryHeading')}</h4>
                      <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{ev.auditSummary}</div>
                    </div>
                  )}

                  {ev?.risks && ev.risks.length > 0 && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>{t('tasksEvidenceRisksHeading')}</h4>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                        {ev.risks.map((risk, idx) => (
                          <li key={idx}>{risk}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {checklist.length > 0 && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>
                        {t('tasksEvidenceChecklistHeading', { passed: passedChecklist, total: checklist.length })}
                      </h4>
                      {checklist.map((entry, idx) => (
                        <div key={idx} className={styles.tbChecklistRow}>
                          <span aria-hidden="true">
                            {entry.status === 'pass' ? '✅' : entry.status === 'warn' ? '⚠️' : '❌'}
                          </span>
                          <div style={{ flex: 1 }}>
                            <div>
                              <strong>{entry.item}</strong>
                            </div>
                            {entry.evidence && <div className={styles.muted}>{entry.evidence}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(commands.length > 0 || (ev?.validatorTestFiles && ev.validatorTestFiles.length > 0)) && (
                    <div className={styles.tbEvidenceSection}>
                      <h4 className={styles.tbEvidenceSectionTitle}>
                        {t('tasksEvidenceCommandsHeading', { passed: passedCmds, total: commands.length })}
                      </h4>
                      {ev?.validatorTestFiles && ev.validatorTestFiles.length > 0 && (
                        <div className={styles.mono} style={{ marginBottom: 8 }}>
                          {t('tasksEvidenceValidatorTests', { files: ev.validatorTestFiles.join(', ') })}
                        </div>
                      )}
                      {commands.map((cmd, idx) => (
                        <div key={idx} className={styles.tbVerifyCmdItem}>
                          <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                            <code className={styles.mono}>{cmd.command}</code>
                            <div className={styles.row} style={{ gap: 6 }}>
                              <span
                                className={`${styles.badge} ${cmd.passed ? styles.badgeSuccess : styles.badgeDanger}`}
                              >
                                exit {cmd.exitCode}
                              </span>
                              <span className={styles.muted}>{cmd.durationMs}ms</span>
                            </div>
                          </div>
                          {cmd.outputTail && (
                            <details style={{ marginTop: 6 }}>
                              <summary className={styles.muted} style={{ cursor: 'pointer' }}>
                                output tail
                              </summary>
                              <pre className={`${styles.pre} ${styles.mono}`} style={{ marginTop: 4 }}>
                                {cmd.outputTail}
                              </pre>
                            </details>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {(hasMergeable || effectiveDiffStat) && (
                    <div className={styles.tbEvidenceSection}>
                      <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                        <h4 className={styles.tbEvidenceSectionTitle} style={{ margin: 0 }}>
                          {effectiveDiffStat
                            ? t('tasksEvidenceDiffHeading', {
                                files: effectiveDiffStat.filesChanged,
                                ins: effectiveDiffStat.insertions,
                                del: effectiveDiffStat.deletions,
                              })
                            : t('tasksEvidenceDiffGenericHeading')}
                        </h4>
                        {totalDiffLines > 500 && (
                          <span className={`${styles.badge} ${styles.badgeWarn}`}>
                            {t('tasksEvidenceDiffLargeWarn', { lines: totalDiffLines })}
                          </span>
                        )}
                      </div>
                      {effectiveDiffStat && effectiveDiffStat.files.length > 0 && (
                        <div className={styles.mono} style={{ marginBottom: 8, fontSize: 11.5 }}>
                          {effectiveDiffStat.files.slice(0, 15).map(f => (
                            <div key={f.path}>
                              {f.path} (+{f.insertions} / -{f.deletions})
                            </div>
                          ))}
                        </div>
                      )}
                      {loadingDiff ? (
                        <p className={styles.muted}>{t('tasksEvidenceDiffLoading')}</p>
                      ) : diffError ? (
                        <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: 0 }}>
                          {diffError}
                        </p>
                      ) : taskDiff?.diffText ? (
                        <pre className={styles.tbDiffPre}>{taskDiff.diffText}</pre>
                      ) : (
                        <p className={styles.muted} style={{ margin: 0 }}>
                          {t('tasksEvidenceDiffEmpty')}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className={styles.modalFooter} style={{ flexWrap: 'wrap' }}>
                  <button type="button" className={styles.btn} onClick={() => setInspectTarget(null)}>
                    {t('tasksCloseBtn')}
                  </button>

                  {inspectOwnedByHuman && inspectTask.status === 'open' && (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={isInspectBusy}
                      onClick={() => {
                        void handleMoveTask(inspectSnap.team.id, inspectTask, 'in_progress').then(() =>
                          setInspectTarget(null),
                        )
                      }}
                    >
                      {t('taskStartWork')}
                    </button>
                  )}

                  {(inspectTask.status === 'in_progress' || inspectTask.status === 'blocked') && (
                    <>
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={isInspectBusy}
                        onClick={() => {
                          void handleMoveTask(inspectSnap.team.id, inspectTask, 'paused').then(() =>
                            setInspectTarget(null),
                          )
                        }}
                      >
                        {t('tasksPauseBtn')}
                      </button>
                      {inspectOwnedByHuman ? (
                        <>
                          <button
                            type="button"
                            className={styles.btn}
                            disabled={isInspectBusy}
                            onClick={() => {
                              void handleMoveTask(inspectSnap.team.id, inspectTask, 'review').then(() =>
                                setInspectTarget(null),
                              )
                            }}
                          >
                            {t('taskSubmitReview')}
                          </button>
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnPrimary}`}
                            disabled={isInspectBusy}
                            onClick={() => {
                              void handleMoveTask(inspectSnap.team.id, inspectTask, 'done').then(() =>
                                setInspectTarget(null),
                              )
                            }}
                          >
                            {t('taskMarkDone')}
                          </button>
                        </>
                      ) : (
                        <>
                          {inspectCanWakeIdleOwner && (
                            <button
                              type="button"
                              className={styles.btn}
                              disabled={isInspectBusy}
                              onClick={() => {
                                void handleWakeTaskOwner(inspectSnap.team.id, inspectTask).then(() =>
                                  setInspectTarget(null),
                                )
                              }}
                            >
                              {t('tasksWakeOwnerBtn')}
                            </button>
                          )}
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnPrimary}`}
                            disabled={isInspectBusy}
                            onClick={() => {
                              void handleMoveTask(inspectSnap.team.id, inspectTask, 'done').then(() =>
                                setInspectTarget(null),
                              )
                            }}
                          >
                            {t('taskMarkDone')}
                          </button>
                        </>
                      )}
                    </>
                  )}

                  {inspectTask.status === 'paused' && (
                    <>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={isInspectBusy}
                        onClick={() => {
                          void handleMoveTask(inspectSnap.team.id, inspectTask, 'in_progress').then(() =>
                            setInspectTarget(null),
                          )
                        }}
                      >
                        {t('tasksResumeBtn')}
                      </button>
                      {api.deleteTask && (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnDanger}`}
                          disabled={isInspectBusy}
                          onClick={() => {
                            setInspectTarget(null)
                            setRemovingTask({ teamId: inspectSnap.team.id, task: inspectTask })
                          }}
                        >
                          {t('tasksRemoveBtn')}
                        </button>
                      )}
                    </>
                  )}

                  {inspectTask.status === 'review' && (
                    <>
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={isInspectBusy}
                        onClick={() => {
                          void handleReview(inspectSnap.team.id, inspectTask.id, false, false).then(() =>
                            setInspectTarget(null),
                          )
                        }}
                      >
                        {t('tasksRequestChanges')}
                      </button>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={isInspectBusy}
                        onClick={() => {
                          void handleReview(inspectSnap.team.id, inspectTask.id, true, false).then(() =>
                            setInspectTarget(null),
                          )
                        }}
                      >
                        {t('tasksApprove')}
                      </button>
                      {hasMergeable && !inspectTask.mergeCommitSha && (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnPrimary}`}
                          disabled={isInspectBusy}
                          onClick={() => {
                            void handleReview(inspectSnap.team.id, inspectTask.id, true, true).then(() =>
                              setInspectTarget(null),
                            )
                          }}
                        >
                          {isInspectBusy ? t('tasksMerging') : t('tasksApproveAndMerge')}
                        </button>
                      )}
                    </>
                  )}

                  {inspectTask.status === 'done' &&
                    hasMergeable &&
                    !inspectTask.mergeCommitSha &&
                    api.mergeTaskToMain && (
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={isInspectBusy}
                        onClick={() => {
                          void handleMergeToMain(inspectSnap.team.id, inspectTask.id).then(() =>
                            setInspectTarget(null),
                          )
                        }}
                      >
                        {isInspectBusy ? t('tasksMerging') : t('tasksMergeToMain')}
                      </button>
                    )}
                </div>
              </div>
            </div>,
            document.body,
          )
        })()}
    </div>
  )
}
