import React, { useState } from 'react'
import type { Task, TaskStatus, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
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
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [acceptance, setAcceptance] = useState('')
  const [ownerId, setOwnerId] = useState('')
  const [reviewerId, setReviewerId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const visibleSnapshots =
    filterTeamId === '__all__'
      ? snapshots
      : snapshots.filter(s => s.team.id === filterTeamId)

  const createTarget =
    (filterTeamId !== '__all__' ? snapshots.find(s => s.team.id === filterTeamId) : undefined) ?? snapshots[0]

  const createActiveMembers = createTarget ? createTarget.members.filter(m => m.state !== 'archived') : []

  const formatActor = (snap: TeamSnapshot, actorId?: string): string => {
    if (!actorId) return t('tasksUnassigned')
    if (actorId === HUMAN_ACTOR_ID) return t('humanMemberLabel')
    const m = snap.members.find(item => item.id === actorId)
    return m ? `@${m.handle}` : actorId
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!createTarget || !title.trim()) return
    if (ownerId && reviewerId && ownerId === reviewerId) {
      setError(t('tasksSameOwnerReviewerError'))
      return
    }
    setError(null)
    try {
      await api.createTask({
        teamId: createTarget.team.id,
        title: title.trim(),
        description: description.trim(),
        acceptance: acceptance.trim(),
        ...(ownerId ? { ownerMemberId: ownerId } : {}),
        ...(reviewerId ? { reviewerMemberId: reviewerId } : {}),
      })
      setTitle('')
      setDescription('')
      setAcceptance('')
      await onRefresh(createTarget.team.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
      </header>

      <div className={styles.content}>
        {createTarget && (
          <form onSubmit={handleCreate} className={styles.card}>
            <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h4 style={{ margin: 0 }}>{t('tasksCreateHeading')}</h4>
              <span className={styles.badge}>{createTarget.team.name}</span>
            </div>
            <div className={styles.row} style={{ marginBottom: 8 }}>
              <input
                aria-label={t('tasksTitleAria')}
                className={styles.input}
                style={{ flex: 2, minWidth: 160 }}
                placeholder={t('tasksTitlePlaceholder')}
                value={title}
                onChange={e => setTitle(e.target.value)}
              />
              <select
                aria-label={t('tasksOwnerAria')}
                className={styles.select}
                style={{ flex: 1 }}
                value={ownerId}
                onChange={e => setOwnerId(e.target.value)}
              >
                <option value="">{t('tasksOwnerOptional')}</option>
                <option value={HUMAN_ACTOR_ID}>{t('humanMemberLabel')}</option>
                {createActiveMembers.map(m => (
                  <option key={m.id} value={m.id}>
                    @{m.handle}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('tasksReviewerAria')}
                className={styles.select}
                style={{ flex: 1 }}
                value={reviewerId}
                onChange={e => setReviewerId(e.target.value)}
              >
                <option value="">{t('tasksReviewerOptional')}</option>
                <option value={HUMAN_ACTOR_ID}>{t('humanMemberLabel')}</option>
                {createActiveMembers.map(m => (
                  <option key={m.id} value={m.id}>
                    @{m.handle}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.row} style={{ marginBottom: 8 }}>
              <input
                aria-label={t('tasksDescAria')}
                className={styles.input}
                style={{ flex: 1 }}
                placeholder={t('tasksDescPlaceholder')}
                value={description}
                onChange={e => setDescription(e.target.value)}
              />
              <input
                aria-label={t('tasksAcceptanceAria')}
                className={styles.input}
                style={{ flex: 1 }}
                placeholder={t('tasksAcceptancePlaceholder')}
                value={acceptance}
                onChange={e => setAcceptance(e.target.value)}
              />
              <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={!title.trim()}>
                {t('tasksCreateBtn')}
              </button>
            </div>
            {error && (
              <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: 0 }}>{error}</p>
            )}
          </form>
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
                            {task.status === 'blocked' && (
                              <span className={`${styles.badge} ${styles.badgeDanger}`}>{t('tasksBlockedBadge')}</span>
                            )}
                            {needsHumanConfirm && (
                              <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('taskNeedsHumanConfirm')}</span>
                            )}
                          </div>
                          {task.description && (
                            <p className={styles.muted} style={{ margin: '4px 0' }}>
                              {task.description}
                            </p>
                          )}
                          <div className={styles.muted}>
                            {t('tasksOwnerLine', { owner: formatActor(snap, task.ownerMemberId) })}
                          </div>
                          <div className={styles.muted}>
                            {t('tasksReviewerLine', { reviewer: formatActor(snap, task.reviewerMemberId) })}
                          </div>
                          {task.branch && <div className={styles.mono}>{t('tasksBranchLine', { branch: task.branch })}</div>}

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
                                onClick={async () => {
                                  await api.reviewTask({
                                    teamId: snap.team.id,
                                    taskId: task.id,
                                    approved: true,
                                    note: t('tasksApprovedNote'),
                                  })
                                  await onRefresh(snap.team.id)
                                }}
                              >
                                {t('tasksApprove')}
                              </button>
                              <button
                                type="button"
                                className={styles.btn}
                                onClick={async () => {
                                  await api.reviewTask({
                                    teamId: snap.team.id,
                                    taskId: task.id,
                                    approved: false,
                                    note: t('tasksChangesRequestedNote'),
                                  })
                                  await onRefresh(snap.team.id)
                                }}
                              >
                                {t('tasksRequestChanges')}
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
    </div>
  )
}
