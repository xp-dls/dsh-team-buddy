import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Task, TaskDiffResult, TaskStatus, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID, type TeamBuddyClientApi } from '../types.js'
import { useI18n, type I18nKey } from '../i18n.js'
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
  const [error, setError] = useState<string | null>(null)
  const [inspectTarget, setInspectTarget] = useState<{ readonly teamId: string; readonly taskId: string } | null>(null)
  const [taskDiff, setTaskDiff] = useState<TaskDiffResult | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)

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
    if (typeof api.getTaskDiff !== 'function') return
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
  }, [api, inspectTarget])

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
    try {
      await api.updateTask({ teamId, taskId: task.id, status })
      await onRefresh(teamId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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

        {visibleSnapshots.map(snap => (
          <section key={snap.team.id} style={{ marginBottom: 18 }}>
            <div className={styles.row} style={{ marginBottom: 8 }}>
              <h4 style={{ margin: 0 }}>📁 {snap.team.name}</h4>
              <span className={styles.muted}>{snap.team.workspacePath}</span>
            </div>

            <div className={styles.kanban}>
              {COLUMNS.map(col => {
                const items = snap.tasks.filter(
                  task => task.status === col.status || (col.status === 'in_progress' && task.status === 'blocked'),
                )
                return (
                  <div key={col.status} className={styles.card}>
                    <h4 style={{ margin: '0 0 10px' }}>
                      {t(col.labelKey)} ({items.length})
                    </h4>
                    {items.map(task => {
                      const needsHumanConfirm =
                        task.status === 'review' &&
                        (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID)
                      const ownedByHuman = task.ownerMemberId === HUMAN_ACTOR_ID
                      const hasMergeableGitRef = Boolean(
                        task.sourceCommitSha || task.commitSha || task.sourceBranch || task.branch,
                      )
                      const isTaskBusy = busyTaskId === task.id

                      return (
                        <div
                          key={task.id}
                          className={styles.card}
                          style={{
                            borderColor: needsHumanConfirm
                              ? 'var(--dsw-alias-state-warn-primary, #9a6700)'
                              : undefined,
                          }}
                        >
                          <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                            <strong>{task.title}</strong>
                            <div className={styles.row} style={{ gap: 4 }}>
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
                          <div className={styles.muted}>
                            {t('tasksOwnerLine', { owner: formatActor(snap, task.ownerMemberId) })}
                          </div>
                          <div className={styles.muted}>
                            {t('tasksReviewerLine', { reviewer: formatActor(snap, task.reviewerMemberId) })}
                          </div>
                          {task.dependsOn && task.dependsOn.length > 0 && (
                            <div className={styles.muted}>
                              {t('tasksDepsLine', { deps: task.dependsOn.join(', ') })}
                            </div>
                          )}
                          {task.artifacts && task.artifacts.length > 0 && (
                            <div className={styles.mono}>
                              {t('tasksArtifactsLine', { artifacts: task.artifacts.join(', ') })}
                            </div>
                          )}
                          {(task.sourceBranch || task.branch) && (
                            <div className={styles.mono}>
                              {t('tasksBranchLine', {
                                branch: `${task.sourceBranch ?? task.branch}${
                                  (task.sourceCommitSha ?? task.commitSha)
                                    ? ` @ ${(task.sourceCommitSha ?? task.commitSha)!.slice(0, 10)}`
                                    : ''
                                }`,
                              })}
                            </div>
                          )}
                          {task.mergeCommitSha && (
                            <div className={styles.mono}>
                              {t('tasksMergeCommitLine', { sha: task.mergeCommitSha.slice(0, 10) })}
                            </div>
                          )}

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

                          {(task.verificationEvidence ||
                            ((task.status === 'review' || task.status === 'done') && hasMergeableGitRef)) && (
                            <div className={styles.row} style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className={styles.btn}
                                onClick={() => setInspectTarget({ teamId: snap.team.id, taskId: task.id })}
                              >
                                {t('tasksInspectEvidenceBtn')}
                              </button>
                            </div>
                          )}

                          {ownedByHuman && task.status === 'open' && (
                            <div className={styles.row} style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnPrimary}`}
                                onClick={() => void handleMoveTask(snap.team.id, task, 'in_progress')}
                              >
                                {t('taskStartWork')}
                              </button>
                            </div>
                          )}

                          {ownedByHuman && task.status === 'in_progress' && (
                            <div className={styles.row} style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className={styles.btn}
                                onClick={() => void handleMoveTask(snap.team.id, task, 'review')}
                              >
                                {t('taskSubmitReview')}
                              </button>
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnPrimary}`}
                                onClick={() => void handleMoveTask(snap.team.id, task, 'done')}
                              >
                                {t('taskMarkDone')}
                              </button>
                            </div>
                          )}

                          {task.status === 'review' && (
                            <div className={styles.row} style={{ marginTop: 8 }}>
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
                            </div>
                          )}

                          {task.status === 'done' &&
                            hasMergeableGitRef &&
                            !task.mergeCommitSha &&
                            api.mergeTaskToMain && (
                              <div className={styles.row} style={{ marginTop: 8 }}>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  disabled={isTaskBusy}
                                  onClick={() => void handleMergeToMain(snap.team.id, task.id)}
                                >
                                  {isTaskBusy ? t('tasksMerging') : t('tasksMergeToMain')}
                                </button>
                              </div>
                            )}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>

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
          const hasMergeable = Boolean(
            inspectTask.sourceCommitSha ||
              inspectTask.commitSha ||
              inspectTask.sourceBranch ||
              inspectTask.branch,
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
                  <div>
                    <h3 id="tb-evidence-modal-title" style={{ margin: 0, fontSize: 16 }}>
                      {t('tasksEvidenceModalTitle')}: {inspectTask.title}
                    </h3>
                    <div className={styles.muted} style={{ marginTop: 2 }}>
                      {t('tasksOwnerLine', { owner: formatActor(inspectSnap, inspectTask.ownerMemberId) })} ·{' '}
                      {t('tasksReviewerLine', { reviewer: formatActor(inspectSnap, inspectTask.reviewerMemberId) })}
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
                  {!ev && !hasMergeable && <p className={styles.muted}>{t('tasksEvidenceNoEvidence')}</p>}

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

                <div className={styles.modalFooter}>
                  <button type="button" className={styles.btn} onClick={() => setInspectTarget(null)}>
                    {t('tasksCloseBtn')}
                  </button>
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
                </div>
              </div>
            </div>,
            document.body,
          )
        })()}
    </div>
  )
}
