import React, { useEffect, useMemo, useRef, useState } from 'react'
import type {
  RuntimeKind,
  RuntimeModelsSnapshot,
  SharedDirLockMode,
  Team,
  TeamSnapshot,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import { formatRuntime, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface SettingsPageProps {
  readonly teams?: readonly Team[]
  readonly snapshot: TeamSnapshot
  readonly api: TeamBuddyClientApi
  readonly onSelectTeam?: (teamId: string) => void
  readonly onRefresh: (teamId: string) => Promise<void>
}

export function SettingsPage({
  teams,
  snapshot,
  api,
  onSelectTeam,
  onRefresh,
}: SettingsPageProps): React.ReactElement {
  const { t } = useI18n()
  const [maxConcurrentRuns, setMaxConcurrentRuns] = useState(snapshot.settings.maxConcurrentRuns)
  const [defaultRuntime, setDefaultRuntime] = useState<RuntimeKind>(snapshot.settings.defaultRuntime)
  const [idleMinutes, setIdleMinutes] = useState(Math.round(snapshot.settings.idleDisposeMs / 60000))
  const [worktreeRoot, setWorktreeRoot] = useState(snapshot.settings.worktreeRoot)
  const [sharedDirLockMode, setSharedDirLockMode] = useState<SharedDirLockMode>(
    snapshot.settings.sharedDirLockMode ?? 'parallel',
  )
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  const [runtimeModels, setRuntimeModels] = useState<RuntimeModelsSnapshot | null>(null)
  const [loadingModels, setLoadingModels] = useState(false)

  useEffect(() => {
    if (typeof api.listRuntimeModels !== 'function') return
    let cancelled = false
    setLoadingModels(true)
    void api
      .listRuntimeModels()
      .then(modelsSnap => {
        if (!cancelled) setRuntimeModels(modelsSnap)
      })
      .catch(() => {
        // Non-fatal: keep health view usable even if model listing fails
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false)
      })
    return () => {
      cancelled = true
    }
  }, [api])

  const serverSettingsKey = useMemo(
    () =>
      JSON.stringify({
        maxConcurrentRuns: snapshot.settings.maxConcurrentRuns,
        defaultRuntime: snapshot.settings.defaultRuntime,
        idleDisposeMs: snapshot.settings.idleDisposeMs,
        worktreeRoot: snapshot.settings.worktreeRoot,
        sharedDirLockMode: snapshot.settings.sharedDirLockMode ?? 'parallel',
      }),
    [
      snapshot.settings.maxConcurrentRuns,
      snapshot.settings.defaultRuntime,
      snapshot.settings.idleDisposeMs,
      snapshot.settings.worktreeRoot,
      snapshot.settings.sharedDirLockMode,
    ],
  )
  const lastSyncedRef = useRef<{ readonly teamId: string; readonly key: string }>({
    teamId: snapshot.team.id,
    key: serverSettingsKey,
  })

  useEffect(() => {
    const prev = lastSyncedRef.current
    const teamChanged = prev.teamId !== snapshot.team.id
    if (!teamChanged && prev.key === serverSettingsKey) {
      return
    }
    lastSyncedRef.current = { teamId: snapshot.team.id, key: serverSettingsKey }
    setMaxConcurrentRuns(snapshot.settings.maxConcurrentRuns)
    setDefaultRuntime(snapshot.settings.defaultRuntime)
    setIdleMinutes(Math.round(snapshot.settings.idleDisposeMs / 60000))
    setWorktreeRoot(snapshot.settings.worktreeRoot)
    setSharedDirLockMode(snapshot.settings.sharedDirLockMode ?? 'parallel')
    if (teamChanged) {
      setSavedMsg(null)
    }
  }, [snapshot.team.id, serverSettingsKey, snapshot.settings])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    await api.updateSettings(snapshot.team.id, {
      maxConcurrentRuns,
      defaultRuntime,
      idleDisposeMs: Math.max(1, idleMinutes) * 60_000,
      worktreeRoot: worktreeRoot.trim(),
      sharedDirLockMode,
    })
    setSavedMsg(t('settingsSavedMsg'))
    await onRefresh(snapshot.team.id)
  }

  const handleReprobe = async () => {
    setProbing(true)
    if (typeof api.listRuntimeModels === 'function') {
      setLoadingModels(true)
    }
    try {
      const modelsPromise =
        typeof api.listRuntimeModels === 'function'
          ? api
              .listRuntimeModels({ refresh: true })
              .then(modelsSnap => setRuntimeModels(modelsSnap))
              .catch(() => undefined)
          : Promise.resolve()
      await Promise.all([api.probeHealth(), modelsPromise])
      await onRefresh(snapshot.team.id)
    } finally {
      setProbing(false)
      setLoadingModels(false)
    }
  }

  const health = snapshot.health

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <h3 style={{ margin: 0 }}>{t('tabSettings')}</h3>
          {teams && teams.length > 0 && onSelectTeam && (
            <>
              <label htmlFor="tb-settings-project-select" className={styles.muted}>
                {t('projectFilterLabel')}
              </label>
              <select
                id="tb-settings-project-select"
                className={styles.teamSelect}
                value={snapshot.team.id}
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
        </div>
      </header>

      <div className={styles.content}>
        <div className={styles.settingsGrid} data-tb-settings-grid="">
          <form onSubmit={handleSave} className={styles.card}>
            <h4 style={{ margin: '0 0 10px' }}>{t('settingsHeading')}</h4>
            <div style={{ marginBottom: 8 }}>
              <label className={styles.muted}>{t('settingsMaxConcurrent')}</label>
              <input
                type="number"
                min={1}
                max={16}
                className={styles.input}
                value={maxConcurrentRuns}
                onChange={e => setMaxConcurrentRuns(Number(e.target.value))}
              />
            </div>
            <div style={{ marginBottom: 8 }}>
              <label className={styles.muted}>{t('settingsDefaultRuntime')}</label>
              <select
                className={styles.select}
                value={defaultRuntime}
                onChange={e => setDefaultRuntime(e.target.value as RuntimeKind)}
              >
                <option value="dsh">{t('runtimeDsh')}</option>
                <option value="codex">{t('runtimeCodex')}</option>
                <option value="antigravity">{t('runtimeAntigravity')}</option>
                <option value="claude">{t('runtimeClaude')}</option>
                <option value="qoder">{t('runtimeQoder')}</option>
              </select>
            </div>
            <div style={{ marginBottom: 8 }}>
              <label className={styles.muted}>{t('settingsIdleRecycle')}</label>
              <input
                type="number"
                min={1}
                max={120}
                className={styles.input}
                value={idleMinutes}
                onChange={e => setIdleMinutes(Number(e.target.value))}
              />
            </div>
            <div style={{ marginBottom: 10 }}>
              <label className={styles.muted}>{t('settingsWorktreeRoot')}</label>
              <input
                className={styles.input}
                value={worktreeRoot}
                onChange={e => setWorktreeRoot(e.target.value)}
                placeholder={t('settingsWorktreeRootPlaceholder')}
              />
            </div>
            <div style={{ marginBottom: 10 }}>
              <label htmlFor="tb-settings-shared-dir-mode" className={styles.muted}>
                {t('settingsSharedDirLockMode')}
              </label>
              <select
                id="tb-settings-shared-dir-mode"
                className={styles.select}
                value={sharedDirLockMode}
                onChange={e => setSharedDirLockMode(e.target.value as SharedDirLockMode)}
              >
                <option value="parallel">{t('settingsSharedDirLockParallel')}</option>
                <option value="serialized">{t('settingsSharedDirLockSerialized')}</option>
              </select>
              <div className={styles.muted} style={{ fontSize: 11.5, marginTop: 4 }}>
                {t('settingsSharedDirLockHint')}
              </div>
            </div>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`}>
              {t('settingsSaveBtn')}
            </button>
            {savedMsg && (
              <span style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)', marginLeft: 10 }}>
                {savedMsg}
              </span>
            )}
          </form>

          <div className={styles.card}>
            <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h4 style={{ margin: 0 }}>{t('settingsHealthHeading')}</h4>
              <button type="button" className={styles.btn} disabled={probing} onClick={() => void handleReprobe()}>
                {probing ? t('settingsProbing') : t('settingsReprobe')}
              </button>
            </div>

            <div style={{ marginBottom: 8 }}>
              <strong>{t('settingsDshHost')}</strong> {health.dshVersion}{' '}
              <span className={`${styles.badge} ${health.dshCompatible ? styles.badgeSuccess : styles.badgeDanger}`}>
                {health.dshCompatible ? t('settingsCompatible') : t('settingsIncompatible')}
              </span>
            </div>
            <div className={styles.muted} style={{ marginBottom: 4 }}>
              {t('settingsSqliteWal', {
                status: health.sqliteOk ? t('settingsSqliteOk') : t('settingsSqliteError'),
                path: health.sqlitePath,
              })}
            </div>
            <div className={styles.muted} style={{ marginBottom: 10 }}>
              {t('settingsMcpBridge', { endpoint: health.bridgeEndpoint ?? t('settingsNotListening') })}
            </div>

            {(['dsh', 'codex', 'antigravity', 'claude', 'qoder'] as const).map(kind => {
              const probe = health.runtimes[kind]
              if (!probe) return null
              const modelEntry = runtimeModels?.[kind]
              const models = modelEntry?.models ?? []
              return (
                <div key={kind} className={styles.card} data-tb-runtime-health={kind}>
                  <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                    <strong>{formatRuntime(t, kind)}</strong>
                    <span className={`${styles.badge} ${probe.available ? styles.badgeSuccess : styles.badgeDanger}`}>
                      {probe.available ? probe.version ?? t('settingsAvailable') : t('settingsUnavailable')}
                    </span>
                  </div>
                  {probe.mode && <div className={styles.muted}>{t('settingsMode', { mode: probe.mode })}</div>}
                  {probe.guidance && (
                    <div style={{ color: 'var(--dsw-alias-state-warn-primary, #9a6700)', marginTop: 4 }}>
                      {probe.guidance}
                    </div>
                  )}
                  <div className={styles.settingsModelsBlock}>
                    <div className={styles.settingsModelsHeader}>
                      {t('settingsSupportedModelsLabel', { count: models.length })}
                    </div>
                    {loadingModels && !modelEntry ? (
                      <div className={styles.muted} style={{ fontSize: 11.5 }}>
                        {t('settingsModelsLoading')}
                      </div>
                    ) : models.length > 0 ? (
                      <div className={styles.settingsModelsList}>
                        {models.map(m => {
                          const titleParts = [m.id]
                          if (m.supportedReasoningEfforts && m.supportedReasoningEfforts.length > 0) {
                            titleParts.push(
                              t('settingsModelEffortsTooltip', {
                                efforts: m.supportedReasoningEfforts.map(e => e.id).join(' / '),
                              }),
                            )
                          }
                          if (m.description) titleParts.push(m.description)
                          return (
                            <span
                              key={m.id}
                              className={`${styles.settingsModelChip} ${m.isDefault ? styles.settingsModelChipDefault : ''}`}
                              title={titleParts.join(' · ')}
                            >
                              <span>{m.label || m.id}</span>
                              {m.isDefault && (
                                <span className={styles.settingsModelDefaultTag}>{t('settingsModelDefaultTag')}</span>
                              )}
                            </span>
                          )
                        })}
                      </div>
                    ) : modelEntry?.error ? (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--dsw-alias-state-warn-primary, #9a6700)',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {modelEntry.error}
                      </div>
                    ) : (
                      <div className={styles.muted} style={{ fontSize: 11.5 }}>
                        {t('settingsModelsEmpty')}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
