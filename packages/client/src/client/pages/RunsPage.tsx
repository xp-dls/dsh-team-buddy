import React, { useEffect, useState } from 'react'
import type { RunEvent, Team, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import { formatRunStatus, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface RunsPageProps {
  readonly teams?: readonly Team[]
  readonly activeTeamId?: string
  readonly snapshot: TeamSnapshot | undefined
  readonly api: TeamBuddyClientApi
  readonly onSelectTeam?: (teamId: string) => void
  readonly onRefresh: (teamId: string) => Promise<void>
}

export function RunsPage({
  teams,
  activeTeamId,
  snapshot,
  api,
  onSelectTeam,
  onRefresh,
}: RunsPageProps): React.ReactElement {
  const { t, lang } = useI18n()
  const [selectedRunId, setSelectedRunId] = useState<string>(snapshot?.runs[0]?.id ?? '')
  const [events, setEvents] = useState<RunEvent[]>([])
  const selected = snapshot?.runs.find(r => r.id === selectedRunId) ?? snapshot?.runs[0]
  const memberById = new Map((snapshot?.members ?? []).map(m => [m.id, m]))

  useEffect(() => {
    if (!selected) {
      setEvents([])
      return
    }
    let cancelled = false
    void api.listRunEvents(selected.id).then(list => {
      if (!cancelled) setEvents(list)
    })
    return () => {
      cancelled = true
    }
  }, [api, selected?.id])

  if (!snapshot) {
    return (
      <div className={styles.content}>
        <div className={styles.card}>
          <p className={styles.muted}>{t('sidebarNoProjects')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{t('tabRuns')}</h3>
          {teams && teams.length > 0 && onSelectTeam && (
            <>
              <label htmlFor="tb-runs-project-select" className={styles.muted}>
                {t('projectFilterLabel')}
              </label>
              <select
                id="tb-runs-project-select"
                className={styles.teamSelect}
                value={activeTeamId || snapshot.team.id}
                onChange={e => onSelectTeam(e.target.value)}
              >
                {teams.map(team => (
                  <option key={team.id} value={team.id}>
                    {team.name} ({team.workspacePath})
                  </option>
                ))}
              </select>
            </>
          )}
          <span className={styles.badge}>{t('runsHeading', { count: snapshot.runs.length })}</span>
        </div>
      </header>

      <div className={styles.contentSplit}>
        <div className={styles.grid4060}>
          <div className={styles.splitPane}>
            <div className={styles.card}>
              <h4 style={{ margin: '0 0 8px' }}>{t('runsHeading', { count: snapshot.runs.length })}</h4>
              {snapshot.runs.length === 0 ? (
                <p className={styles.muted}>{t('runsEmpty')}</p>
              ) : (
                snapshot.runs.map(run => {
                  const handle = memberById.get(run.memberId)?.handle ?? run.memberId
                  return (
                    <div
                      key={run.id}
                      className={styles.card}
                      style={{
                        borderColor: selected?.id === run.id ? 'var(--dsw-alias-brand-primary, #0969da)' : undefined,
                        cursor: 'pointer',
                      }}
                      onClick={() => setSelectedRunId(run.id)}
                    >
                      <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                        <div className={styles.row}>
                          <strong>@{handle}</strong>
                          <span className={styles.badge}>{formatRunStatus(t, run.status)}</span>
                          <span className={styles.muted}>
                            {t('runsTokens', { tokens: run.usage.inputTokens + run.usage.outputTokens })}
                          </span>
                          {run.postedMessageIds.length === 0 && run.status === 'completed' && (
                            <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('runsNoPostBadge')}</span>
                          )}
                        </div>
                        {(run.status === 'running' || run.status === 'starting') && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnDanger}`}
                            onClick={async e => {
                              e.stopPropagation()
                              await api.cancelRun(snapshot.team.id, run.id)
                              await onRefresh(snapshot.team.id)
                            }}
                          >
                            {t('cancel')}
                          </button>
                        )}
                      </div>
                      <div className={styles.muted} style={{ marginTop: 4 }}>
                        {t('runsStartedAt', {
                          id: run.id,
                          time: new Date(run.startedAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US'),
                        })}
                      </div>
                      {run.error && (
                        <div style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginTop: 4 }}>
                          {run.error.code}: {run.error.message}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <aside className={styles.splitPane}>
            {selected ? (
              <div className={styles.card}>
                <h4 style={{ margin: '0 0 8px' }}>{t('runsDetailHeading')}</h4>
                <div className={styles.mono}>{selected.id}</div>
                <div className={styles.muted}>{t('runsTrigger', { trigger: selected.trigger })}</div>
                <div className={styles.muted}>{t('runsPostedMessages', { count: selected.postedMessageIds.length })}</div>
                <h5>{t('runsFinalOutputHeading')}</h5>
                <pre className={styles.pre}>{selected.finalOutput || t('empty')}</pre>
                <h5>{t('runsEventsHeading', { count: events.length })}</h5>
                {events.map(ev => (
                  <div
                    key={ev.seq}
                    style={{
                      padding: '4px 0',
                      borderBottom: '1px solid var(--dsw-alias-border-l2, #eaeef2)',
                      overflowWrap: 'anywhere',
                      wordBreak: 'break-word',
                    }}
                  >
                    <span className={styles.badge}>{ev.kind}</span>{' '}
                    <span className={styles.mono} style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      {JSON.stringify(ev.payload)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles.card}>
                <p className={styles.muted}>{t('runsSelectHint')}</p>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
