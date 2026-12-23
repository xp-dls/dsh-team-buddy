import React, { useState } from 'react'
import type { PermissionDecision, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import { formatApprovalState, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface ApprovalsPageProps {
  readonly snapshots: readonly TeamSnapshot[]
  readonly activeTeamId?: string
  readonly api: TeamBuddyClientApi
  readonly onRefresh: (teamId: string) => Promise<void>
}

export function ApprovalsPage({ snapshots, activeTeamId, api, onRefresh }: ApprovalsPageProps): React.ReactElement {
  const { t, lang } = useI18n()
  const [filterTeamId, setFilterTeamId] = useState<string>(activeTeamId || '__all__')
  const [collapsedTeamIds, setCollapsedTeamIds] = useState<Readonly<Record<string, boolean>>>({})

  const toggleProjectCollapsed = (teamId: string) => {
    setCollapsedTeamIds(prev => ({ ...prev, [teamId]: !prev[teamId] }))
  }

  const visibleSnapshots =
    filterTeamId === '__all__'
      ? snapshots
      : snapshots.filter(s => s.team.id === filterTeamId)

  const decide = async (teamId: string, approvalId: string, decision: PermissionDecision) => {
    await api.decideApproval({ teamId, approvalId, decision })
    await onRefresh(teamId)
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <h3 style={{ margin: 0 }}>{t('tabApprovals')}</h3>
          <label htmlFor="tb-approvals-project-filter" className={styles.muted}>
            {t('projectFilterLabel')}
          </label>
          <select
            id="tb-approvals-project-filter"
            className={styles.teamSelect}
            value={filterTeamId}
            onChange={e => setFilterTeamId(e.target.value)}
          >
            <option value="__all__">{t('allProjectsOption')} ({snapshots.length})</option>
            {snapshots.map(s => {
              const pCount = s.approvals.filter(a => a.state === 'pending').length
              return (
                <option key={s.team.id} value={s.team.id}>
                  {s.team.name} ({pCount})
                </option>
              )
            })}
          </select>
        </div>
      </header>

      <div className={styles.content}>
        <p className={styles.muted} style={{ marginTop: 0 }}>
          {t('approvalsDescription')}
        </p>

        {visibleSnapshots.map(snap => {
          const memberById = new Map(snap.members.map(m => [m.id, m]))
          const pending = snap.approvals.filter(a => a.state === 'pending')
          const history = snap.approvals.filter(a => a.state !== 'pending')
          const isCollapsed = Boolean(collapsedTeamIds[snap.team.id])

          return (
            <section key={snap.team.id} data-tb-approvals-project={snap.team.id} style={{ marginBottom: 18 }}>
              <div
                className={styles.tbProjectSectionHeader}
                onClick={() => toggleProjectCollapsed(snap.team.id)}
              >
                <button
                  type="button"
                  className={styles.tbProjectSectionToggle}
                  aria-expanded={!isCollapsed}
                  aria-label={t('approvalsProjectToggleAria', { name: snap.team.name })}
                  onClick={e => {
                    e.stopPropagation()
                    toggleProjectCollapsed(snap.team.id)
                  }}
                >
                  <span aria-hidden="true" style={{ fontSize: 12, width: 12, display: 'inline-block' }}>
                    {isCollapsed ? '▸' : '▾'}
                  </span>
                  <h4 style={{ margin: 0, whiteSpace: 'nowrap' }}>📁 {snap.team.name}</h4>
                  <span
                    className={styles.muted}
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {snap.team.workspacePath}
                  </span>
                </button>
                <div className={styles.row} style={{ gap: 6, flexShrink: 0 }}>
                  {isCollapsed && (
                    <>
                      <span className={`${styles.badge} ${pending.length > 0 ? styles.badgeWarn : ''}`}>
                        {t('approvalsPendingHeading', { count: pending.length })}
                      </span>
                      <span className={styles.badge}>
                        {t('approvalsHistoryHeading', { count: history.length })}
                      </span>
                    </>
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
                <>
                  <div className={`${styles.card} ${styles.tbApprovalModule}`} data-tb-approval-module="pending">
                    <h4 className={styles.tbApprovalModuleHeader}>
                      {t('approvalsPendingHeading', { count: pending.length })}
                    </h4>
                    <div className={styles.tbApprovalModuleBody}>
                      {pending.length === 0 ? (
                        <p className={styles.muted} style={{ margin: 0 }}>{t('approvalsEmpty')}</p>
                      ) : (
                        pending.map(a => (
                          <div key={a.id} className={styles.card}>
                            <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                              <strong>
                                @{memberById.get(a.memberId)?.handle ?? a.memberId} · {a.action}
                              </strong>
                              <span className={`${styles.badge} ${styles.badgeWarn}`}>
                                {t('approvalsExpiresAt', {
                                  time: new Date(a.expiresAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US'),
                                })}
                              </span>
                            </div>
                            <p style={{ margin: '6px 0' }}>{a.summary}</p>
                            {a.detail && (
                              <pre className={`${styles.pre} ${styles.mono}`}>{JSON.stringify(a.detail, null, 2)}</pre>
                            )}
                            <div className={styles.row} style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnPrimary}`}
                                onClick={() => void decide(snap.team.id, a.id, 'approved_once')}
                              >
                                {t('approvalsAllowOnce')}
                              </button>
                              <button
                                type="button"
                                className={styles.btn}
                                onClick={() => void decide(snap.team.id, a.id, 'approved_always')}
                              >
                                {t('approvalsAllowAlways')}
                              </button>
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnDanger}`}
                                onClick={() => void decide(snap.team.id, a.id, 'denied')}
                              >
                                {t('approvalsDeny')}
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className={`${styles.card} ${styles.tbApprovalModule}`} data-tb-approval-module="history">
                    <h4 className={styles.tbApprovalModuleHeader}>
                      {t('approvalsHistoryHeading', { count: history.length })}
                    </h4>
                    <div className={styles.tbApprovalModuleBody}>
                      {history.length === 0 ? (
                        <p className={styles.muted} style={{ margin: 0 }}>{t('approvalsHistoryEmpty')}</p>
                      ) : (
                        history.map(a => (
                          <div
                            key={a.id}
                            className={styles.row}
                            style={{
                              justifyContent: 'space-between',
                              padding: '6px 0',
                              borderBottom: '1px solid var(--dsw-alias-border-l2, #eaeef2)',
                            }}
                          >
                            <span>
                              @{memberById.get(a.memberId)?.handle ?? a.memberId} · {a.action}
                            </span>
                            <span className={styles.badge}>
                              {formatApprovalState(t, a.state)} ({a.decidedBy ?? t('system')})
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
