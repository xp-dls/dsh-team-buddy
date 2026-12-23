import React from 'react'
import type { Team, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { useI18n } from '../i18n.js'
import type { TeamBuddyClientApi, TeamManagementSubTab } from '../types.js'
import { MembersPage } from './MembersPage.js'
import { RolesPage } from './RolesPage.js'
import styles from '../styles.module.css'

export interface TeamManagementPageProps {
  readonly teams: readonly Team[]
  readonly activeTeamId: string
  readonly snapshot: TeamSnapshot | undefined
  readonly subTab: TeamManagementSubTab
  readonly api: TeamBuddyClientApi
  readonly onSelectTeam: (teamId: string) => void
  readonly onSelectSubTab: (subTab: TeamManagementSubTab) => void
  readonly onOpenNewProject: () => void
  readonly onRefresh: (teamId: string) => Promise<void>
}

export function TeamManagementPage({
  teams,
  activeTeamId,
  snapshot,
  subTab,
  api,
  onSelectTeam,
  onSelectSubTab,
  onOpenNewProject,
  onRefresh,
}: TeamManagementPageProps): React.ReactElement {
  const { t } = useI18n()

  if (!snapshot) {
    return (
      <div className={styles.content}>
        <div className={styles.card}>
          <p className={styles.muted}>{t('sidebarNoProjects')}</p>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onOpenNewProject}>
            {t('sidebarNewProject')}
          </button>
        </div>
      </div>
    )
  }

  const runningCount = snapshot.members.filter(m => m.state === 'running' || m.state === 'waiting_approval').length
  const onlineCount = snapshot.members.filter(m => m.state !== 'archived').length
  const todayTokens =
    snapshot.tokenUsage?.todayTokens ?? snapshot.members.reduce((acc, m) => acc + m.todayTokens, 0)
  const totalTokens =
    snapshot.tokenUsage?.totalTokens ?? snapshot.members.reduce((acc, m) => acc + (m.totalTokens ?? m.todayTokens), 0)

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <label htmlFor="tb-mgmt-project-select" className={styles.muted}>
            {t('projectFilterLabel')}
          </label>
          <select
            id="tb-mgmt-project-select"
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
          <span className={styles.badge}>{t('badgeMembers', { count: onlineCount })}</span>
          <span className={styles.badge}>
            {t('badgeRunning', { running: runningCount, max: snapshot.settings.maxConcurrentRuns })}
          </span>
          <span className={styles.badge}>{t('badgeTodayTokens', { tokens: todayTokens })}</span>
          <span className={styles.badge}>{t('badgeTotalTokens', { tokens: totalTokens })}</span>
        </div>
      </header>

      <nav className={styles.nav} aria-label={t('tabManagement')}>
        <button
          type="button"
          className={`${styles.navBtn} ${subTab === 'roles' ? styles.navBtnActive : ''}`}
          onClick={() => onSelectSubTab('roles')}
        >
          {t('tabRoles')} ({snapshot.roles.length})
        </button>
        <button
          type="button"
          className={`${styles.navBtn} ${subTab === 'members' ? styles.navBtnActive : ''}`}
          onClick={() => onSelectSubTab('members')}
        >
          {t('tabMembers')} ({snapshot.members.length})
        </button>
      </nav>

      <div className={styles.contentSplit}>
        {subTab === 'roles' && (
          <RolesPage snapshot={snapshot} api={api} onRefresh={() => onRefresh(snapshot.team.id)} />
        )}
        {subTab === 'members' && (
          <MembersPage snapshot={snapshot} api={api} onRefresh={() => onRefresh(snapshot.team.id)} />
        )}
      </div>
    </div>
  )
}
