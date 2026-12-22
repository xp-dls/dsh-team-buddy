import React, { useEffect, useMemo, useRef, useState } from 'react'
import type {
  HumanGateMode,
  Team,
  TeamSnapshot,
  WorkMode,
  WorkflowTemplateId,
  WorkflowTemplateRecord,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { ProjectSpecSubTab, TeamBuddyClientApi } from '../types.js'
import { useI18n, type TranslateFn } from '../i18n.js'
import {
  CLIENT_BUILTIN_WORKFLOW_RECORDS,
  CLIENT_WORKFLOW_PRESETS,
  filterTemplatesForWorkMode,
  resolveProjectWorkMode,
} from '../workflow-presets.js'
import styles from '../styles.module.css'

export interface WorkflowPageProps {
  readonly teams?: readonly Team[]
  readonly snapshot?: TeamSnapshot
  readonly subTab: ProjectSpecSubTab
  readonly globalTemplates?: readonly WorkflowTemplateRecord[]
  readonly api: TeamBuddyClientApi
  readonly onSelectTeam?: (teamId: string) => void
  readonly onSelectSubTab: (subTab: ProjectSpecSubTab) => void
  readonly onRefresh: (teamId: string) => Promise<void>
  readonly onRefreshAll?: () => Promise<void>
}

export function formatWorkflowTemplateLabel(t: TranslateFn, tpl: WorkflowTemplateRecord): string {
  if (tpl.id === 'freeform') return t('settingsWorkflowTemplateFreeform')
  if (tpl.id === 'software-delivery') return t('settingsWorkflowTemplateSoftware')
  if (tpl.id === 'parallel-research') return t('settingsWorkflowTemplateResearch')
  if (tpl.id === 'triad-contract') return t('settingsWorkflowTemplateTriad')
  return tpl.name
}

export function WorkflowPage({
  teams,
  snapshot,
  subTab,
  globalTemplates,
  api,
  onSelectTeam,
  onSelectSubTab,
  onRefresh,
  onRefreshAll,
}: WorkflowPageProps): React.ReactElement {
  const { t } = useI18n()

  const templates: readonly WorkflowTemplateRecord[] = useMemo(() => {
    const src = snapshot?.workflowTemplates ?? globalTemplates
    return src && src.length > 0 ? src : CLIENT_BUILTIN_WORKFLOW_RECORDS
  }, [snapshot?.workflowTemplates, globalTemplates])

  // Sub-tab 1: Project Specification (.team-buddy/PROJECT.md)
  const [editingSpec, setEditingSpec] = useState(false)
  const [projectSpecContent, setProjectSpecContent] = useState(snapshot?.projectSpecContent ?? '')
  const [savingSpec, setSavingSpec] = useState(false)
  const [scanningSpec, setScanningSpec] = useState(false)
  const [specStatusMsg, setSpecStatusMsg] = useState<string | null>(null)
  const [specError, setSpecError] = useState<string | null>(null)

  // Sub-tab 2: Collaboration Specification (.team-buddy/WORKFLOW.md + Human Gate)
  const [editingWorkflow, setEditingWorkflow] = useState(false)
  const [workMode, setWorkMode] = useState<WorkMode>(() => resolveProjectWorkMode(snapshot?.settings))
  const [workflowTemplate, setWorkflowTemplate] = useState<WorkflowTemplateId>(
    snapshot?.settings.workflowTemplate ?? 'freeform',
  )
  const [humanGateMode, setHumanGateMode] = useState<HumanGateMode>(snapshot?.settings.humanGateMode ?? 'milestones')
  const [humanGateDescription, setHumanGateDescription] = useState(snapshot?.settings.humanGateDescription ?? '')
  const [maxAutoHandoffHops, setMaxAutoHandoffHops] = useState(snapshot?.settings.maxAutoHandoffHops ?? 8)
  const [maxTaskRejections, setMaxTaskRejections] = useState(snapshot?.settings.maxTaskRejections ?? 3)
  const [verificationCommandsText, setVerificationCommandsText] = useState(
    (snapshot?.settings.verificationCommands ?? []).join('\n'),
  )
  const [requireValidatorTests, setRequireValidatorTests] = useState(
    Boolean(snapshot?.settings.requireValidatorTests),
  )
  const [maxDebateRounds, setMaxDebateRounds] = useState(snapshot?.settings.maxDebateRounds ?? 2)
  const [detectingCommands, setDetectingCommands] = useState(false)
  const [workflowContent, setWorkflowContent] = useState(
    snapshot?.workflowContent ?? snapshot?.settings.workflowContent ?? CLIENT_WORKFLOW_PRESETS.freeform,
  )
  const [savingWorkflow, setSavingWorkflow] = useState(false)
  const [workflowSavedMsg, setWorkflowSavedMsg] = useState<string | null>(null)
  const [workflowError, setWorkflowError] = useState<string | null>(null)

  // Save as global workflow template state
  const [tplName, setTplName] = useState('')
  const [tplDesc, setTplDesc] = useState('')
  const [savingTpl, setSavingTpl] = useState(false)
  const [tplStatusMsg, setTplStatusMsg] = useState<string | null>(null)
  const [tplError, setTplError] = useState<string | null>(null)

  const filteredTemplates = useMemo(
    () => filterTemplatesForWorkMode(templates, workMode),
    [templates, workMode],
  )

  const serverProjectSpecContent = snapshot?.projectSpecContent ?? ''
  const serverWorkflowSyncKey = useMemo(() => {
    if (!snapshot) return ''
    return JSON.stringify({
      workMode: resolveProjectWorkMode(snapshot.settings),
      workflowTemplate: snapshot.settings.workflowTemplate ?? 'freeform',
      humanGateMode: snapshot.settings.humanGateMode ?? 'milestones',
      humanGateDescription: snapshot.settings.humanGateDescription ?? '',
      maxAutoHandoffHops: snapshot.settings.maxAutoHandoffHops ?? 8,
      maxTaskRejections: snapshot.settings.maxTaskRejections ?? 3,
      verificationCommands: snapshot.settings.verificationCommands ?? [],
      requireValidatorTests: Boolean(snapshot.settings.requireValidatorTests),
      maxDebateRounds: snapshot.settings.maxDebateRounds ?? 2,
      workflowContent: snapshot.workflowContent ?? snapshot.settings.workflowContent ?? '',
    })
  }, [snapshot])

  const lastSyncedProjectSpecRef = useRef<{ readonly teamId: string; readonly content: string } | null>(
    snapshot ? { teamId: snapshot.team.id, content: serverProjectSpecContent } : null,
  )
  const lastSyncedWorkflowRef = useRef<{ readonly teamId: string; readonly key: string } | null>(
    snapshot ? { teamId: snapshot.team.id, key: serverWorkflowSyncKey } : null,
  )

  const resetWorkflowFieldsFromSnapshot = () => {
    if (!snapshot) return
    setWorkMode(resolveProjectWorkMode(snapshot.settings))
    const tplId = snapshot.settings.workflowTemplate ?? 'freeform'
    setWorkflowTemplate(tplId)
    setHumanGateMode(snapshot.settings.humanGateMode ?? 'milestones')
    setHumanGateDescription(snapshot.settings.humanGateDescription ?? '')
    setMaxAutoHandoffHops(snapshot.settings.maxAutoHandoffHops ?? 8)
    setMaxTaskRejections(snapshot.settings.maxTaskRejections ?? 3)
    setVerificationCommandsText((snapshot.settings.verificationCommands ?? []).join('\n'))
    setRequireValidatorTests(Boolean(snapshot.settings.requireValidatorTests))
    setMaxDebateRounds(snapshot.settings.maxDebateRounds ?? 2)
    const matched = templates.find(item => item.id === tplId)
    setWorkflowContent(
      snapshot.workflowContent ??
        snapshot.settings.workflowContent ??
        matched?.content ??
        CLIENT_WORKFLOW_PRESETS.freeform,
    )
  }

  useEffect(() => {
    if (!snapshot) return
    const prev = lastSyncedProjectSpecRef.current
    const teamChanged = prev?.teamId !== snapshot.team.id
    if (!teamChanged && prev?.content === serverProjectSpecContent) {
      return
    }
    lastSyncedProjectSpecRef.current = { teamId: snapshot.team.id, content: serverProjectSpecContent }
    setProjectSpecContent(serverProjectSpecContent)
    if (teamChanged) {
      setEditingSpec(false)
      setSpecStatusMsg(null)
      setSpecError(null)
    }
  }, [snapshot?.team.id, serverProjectSpecContent])

  useEffect(() => {
    if (!snapshot) return
    const prev = lastSyncedWorkflowRef.current
    const teamChanged = prev?.teamId !== snapshot.team.id
    if (!teamChanged && prev?.key === serverWorkflowSyncKey) {
      return
    }
    lastSyncedWorkflowRef.current = { teamId: snapshot.team.id, key: serverWorkflowSyncKey }
    resetWorkflowFieldsFromSnapshot()
    if (teamChanged) {
      setEditingWorkflow(false)
      setWorkflowSavedMsg(null)
      setWorkflowError(null)
    }
  }, [snapshot?.team.id, serverWorkflowSyncKey, templates])

  const handleCancelEditSpec = () => {
    setProjectSpecContent(serverProjectSpecContent)
    setSpecStatusMsg(null)
    setSpecError(null)
    setEditingSpec(false)
  }

  const handleCancelEditWorkflow = () => {
    resetWorkflowFieldsFromSnapshot()
    setWorkflowSavedMsg(null)
    setWorkflowError(null)
    setEditingWorkflow(false)
  }

  const handleSaveProjectSpec = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!snapshot || !editingSpec || typeof api.saveProjectSpec !== 'function') return
    setSavingSpec(true)
    setSpecStatusMsg(null)
    setSpecError(null)
    try {
      await api.saveProjectSpec({ teamId: snapshot.team.id, content: projectSpecContent })
      setEditingSpec(false)
      setSpecStatusMsg(t('projectSpecSavedMsg'))
      await onRefresh(snapshot.team.id)
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingSpec(false)
    }
  }

  const handleScanProjectSpec = async () => {
    if (!snapshot || typeof api.scanProjectSpec !== 'function') return
    setScanningSpec(true)
    setSpecStatusMsg(null)
    setSpecError(null)
    try {
      const res = await api.scanProjectSpec({ teamId: snapshot.team.id, persist: false })
      setProjectSpecContent(res.content)
      setSpecStatusMsg(
        t('projectSpecScannedMsg', {
          dirs: res.summary.dirCount,
          files: res.summary.fileCount,
        }),
      )
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : String(err))
    } finally {
      setScanningSpec(false)
    }
  }

  const applyTemplateToEditor = (tpl: WorkflowTemplateRecord) => {
    setWorkflowTemplate(tpl.id)
    setWorkflowContent(tpl.content)
    if (tpl.defaultHumanGateMode) {
      setHumanGateMode(tpl.defaultHumanGateMode)
    }
    if (tpl.defaultHumanGateDescription !== undefined) {
      setHumanGateDescription(tpl.defaultHumanGateDescription)
    }
    setWorkflowSavedMsg(null)
  }

  const handleSelectTemplate = (nextId: WorkflowTemplateId) => {
    setWorkflowTemplate(nextId)
    if (nextId === 'custom') {
      setWorkflowContent('')
      setWorkflowSavedMsg(null)
      return
    }
    const matched = templates.find(item => item.id === nextId)
    if (matched) {
      applyTemplateToEditor(matched)
    } else if (
      nextId === 'freeform' ||
      nextId === 'software-delivery' ||
      nextId === 'parallel-research' ||
      nextId === 'triad-contract'
    ) {
      setWorkflowContent(CLIENT_WORKFLOW_PRESETS[nextId])
      setWorkflowSavedMsg(null)
    }
    if (
      nextId === 'triad-contract' &&
      workMode !== 'office' &&
      !verificationCommandsText.trim() &&
      snapshot?.team.workspacePath &&
      typeof api.detectProjectVerificationCommands === 'function'
    ) {
      void api
        .detectProjectVerificationCommands({ workspacePath: snapshot.team.workspacePath })
        .then(res => {
          const cmds = res?.commands ?? []
          if (cmds.length > 0) {
            setVerificationCommandsText(cmds.join('\n'))
            setRequireValidatorTests(true)
          }
        })
        .catch(() => undefined)
    }
  }

  const handleDetectCommands = async () => {
    if (!snapshot || typeof api.detectProjectVerificationCommands !== 'function') return
    setDetectingCommands(true)
    try {
      const res = await api.detectProjectVerificationCommands({ workspacePath: snapshot.team.workspacePath })
      const cmds = res?.commands ?? []
      setVerificationCommandsText(cmds.join('\n'))
      if (cmds.length > 0) setRequireValidatorTests(true)
    } catch {
      // ignore detection error
    } finally {
      setDetectingCommands(false)
    }
  }

  const handleSelectWorkMode = (nextMode: WorkMode) => {
    setWorkMode(nextMode)
    if (workflowTemplate !== 'custom') {
      const nextAllowed = filterTemplatesForWorkMode(templates, nextMode)
      if (!nextAllowed.some(tpl => tpl.id === workflowTemplate)) {
        const freeform = nextAllowed.find(tpl => tpl.id === 'freeform')
        if (freeform) {
          applyTemplateToEditor(freeform)
        } else {
          setWorkflowTemplate('freeform')
          setWorkflowContent(CLIENT_WORKFLOW_PRESETS.freeform)
        }
      }
    }
    setWorkflowSavedMsg(null)
  }

  const handleSaveCollaborationWorkflow = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!snapshot || !editingWorkflow) return
    setSavingWorkflow(true)
    setWorkflowSavedMsg(null)
    setWorkflowError(null)
    try {
      const parsedCommands = verificationCommandsText
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
      await api.updateSettings(snapshot.team.id, {
        workMode,
        workflowTemplate,
        humanGateMode,
        humanGateDescription: humanGateDescription.trim(),
        maxAutoHandoffHops: Math.max(1, maxAutoHandoffHops),
        maxTaskRejections: Math.max(1, maxTaskRejections),
        workflowContent,
        verificationCommands: parsedCommands,
        requireValidatorTests,
        maxDebateRounds: Math.max(1, Math.min(10, maxDebateRounds)),
      })
      setEditingWorkflow(false)
      setWorkflowSavedMsg(t('workflowPageSavedMsg'))
      await onRefresh(snapshot.team.id)
    } catch (err) {
      setWorkflowError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingWorkflow(false)
    }
  }

  const handleSaveGlobalTemplate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!tplName.trim() || !workflowContent.trim()) return
    if (typeof api.saveWorkflowTemplate !== 'function') return
    setSavingTpl(true)
    setTplStatusMsg(null)
    setTplError(null)
    try {
      const saved = await api.saveWorkflowTemplate({
        name: tplName.trim(),
        description: tplDesc.trim(),
        content: workflowContent,
        defaultHumanGateMode: humanGateMode,
        defaultHumanGateDescription: humanGateDescription.trim(),
      })
      setWorkflowTemplate(saved.id)
      setTplName('')
      setTplDesc('')
      setTplStatusMsg(t('workflowTemplateSavedMsg', { name: saved.name }))
      if (onRefreshAll) {
        await onRefreshAll()
      } else if (snapshot) {
        await onRefresh(snapshot.team.id)
      }
    } catch (err) {
      setTplError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingTpl(false)
    }
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerGroup}>
          <h3 style={{ margin: 0 }}>{t('tabWorkflow')}</h3>
          {teams && teams.length > 0 && onSelectTeam && snapshot && (
            <>
              <label htmlFor="tb-workflow-project-select" className={styles.muted}>
                {t('projectFilterLabel')}
              </label>
              <select
                id="tb-workflow-project-select"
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

      <nav className={styles.nav} aria-label={t('tabWorkflow')}>
        <button
          type="button"
          className={`${styles.navBtn} ${subTab === 'project' ? styles.navBtnActive : ''}`}
          onClick={() => onSelectSubTab('project')}
        >
          {t('specSubTabProject')}
        </button>
        <button
          type="button"
          className={`${styles.navBtn} ${subTab === 'collaboration' ? styles.navBtnActive : ''}`}
          onClick={() => onSelectSubTab('collaboration')}
        >
          {t('specSubTabCollaboration')}
        </button>
      </nav>

      <div className={styles.content}>
        {!snapshot ? (
          <div className={styles.card}>
            <p className={styles.muted}>{t('workflowNoProjects')}</p>
          </div>
        ) : subTab === 'project' ? (
          <form onSubmit={handleSaveProjectSpec} className={styles.card}>
            <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <h4 style={{ margin: 0 }}>{t('projectSpecHeading')}</h4>
              <div className={styles.row}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={!editingSpec || scanningSpec || !api.scanProjectSpec}
                  onClick={() => void handleScanProjectSpec()}
                >
                  {scanningSpec ? t('projectSpecScanningBtn') : t('projectSpecScanBtn')}
                </button>
                {!editingSpec && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => {
                      setSpecStatusMsg(null)
                      setSpecError(null)
                      setEditingSpec(true)
                    }}
                  >
                    {t('workflowEditBtn')}
                  </button>
                )}
              </div>
            </div>
            <p className={styles.muted} style={{ margin: '0 0 10px' }}>
              {t('projectSpecHint')}
            </p>
            <div style={{ marginBottom: 10 }}>
              <textarea
                id="tb-project-spec-content"
                aria-label={t('projectSpecHeading')}
                className={`${styles.textarea} ${styles.mono}`}
                rows={22}
                disabled={!editingSpec}
                value={projectSpecContent}
                placeholder={t('projectSpecPlaceholder')}
                onChange={e => setProjectSpecContent(e.target.value)}
              />
            </div>
            {(editingSpec || specStatusMsg) && (
              <div className={styles.row}>
                {editingSpec && (
                  <>
                    <button
                      type="submit"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={savingSpec || !api.saveProjectSpec}
                    >
                      {t('projectSpecSaveBtn')}
                    </button>
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={savingSpec}
                      onClick={handleCancelEditSpec}
                    >
                      {t('cancel')}
                    </button>
                  </>
                )}
                {specStatusMsg && (
                  <span style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)' }}>{specStatusMsg}</span>
                )}
              </div>
            )}
            {specError && (
              <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginBottom: 0 }}>{specError}</p>
            )}
          </form>
        ) : (
          <div className={styles.grid2}>
            <form onSubmit={handleSaveCollaborationWorkflow} className={styles.card}>
              <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <h4 style={{ margin: 0 }}>{t('settingsWorkflowHeading')}</h4>
                {!editingWorkflow && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => {
                      setWorkflowSavedMsg(null)
                      setWorkflowError(null)
                      setEditingWorkflow(true)
                    }}
                  >
                    {t('workflowEditBtn')}
                  </button>
                )}
              </div>

              <div style={{ marginBottom: 10 }}>
                <label htmlFor="tb-workflow-work-mode" className={styles.muted}>
                  {t('settingsWorkModeLabel')}
                </label>
                <select
                  id="tb-workflow-work-mode"
                  aria-label={t('settingsWorkModeLabel')}
                  className={styles.select}
                  style={{ marginTop: 4 }}
                  disabled={!editingWorkflow}
                  value={workMode}
                  onChange={e => handleSelectWorkMode(e.target.value as WorkMode)}
                >
                  <option value="code">{t('workModeCode')}</option>
                  <option value="office">{t('workModeOffice')}</option>
                </select>
              </div>

              <div style={{ marginBottom: 10 }}>
                <label htmlFor="tb-workflow-template-select" className={styles.muted}>
                  {t('settingsWorkflowTemplateLabel')}
                </label>
                <select
                  id="tb-workflow-template-select"
                  className={styles.select}
                  style={{ marginTop: 4 }}
                  disabled={!editingWorkflow}
                  value={workflowTemplate}
                  onChange={e => handleSelectTemplate(e.target.value)}
                >
                  {filteredTemplates.map(tpl => (
                    <option key={tpl.id} value={tpl.id}>
                      {formatWorkflowTemplateLabel(t, tpl)}
                      {!tpl.builtin ? ` (${t('workflowCustomGlobalBadge')})` : ''}
                    </option>
                  ))}
                  <option value="custom">{t('settingsWorkflowTemplateCustom')}</option>
                </select>
              </div>

              <div style={{ marginBottom: 12 }}>
                <label htmlFor="tb-workflow-content" className={styles.muted}>
                  {t('settingsWorkflowContentLabel')}
                </label>
                <textarea
                  id="tb-workflow-content"
                  className={`${styles.textarea} ${styles.mono}`}
                  style={{ marginTop: 4 }}
                  rows={14}
                  disabled={!editingWorkflow}
                  value={workflowContent}
                  onChange={e => setWorkflowContent(e.target.value)}
                />
              </div>

              {workflowTemplate === 'triad-contract' && (
                <div
                  className={styles.card}
                  style={{
                    background: 'var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-2, #f6f8fa))',
                    marginBottom: 12,
                  }}
                >
                  <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <h5 style={{ margin: 0, fontSize: 13 }}>{t('triadConfigBoxHeading')}</h5>
                    {api.detectProjectVerificationCommands && (
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={!editingWorkflow || detectingCommands}
                        onClick={() => void handleDetectCommands()}
                      >
                        {t('triadDetectCmdsBtn')}
                      </button>
                    )}
                  </div>

                  <div style={{ marginBottom: 8 }}>
                    <label htmlFor="tb-workflow-verify-commands" className={styles.muted}>
                      {t('triadVerifyCmdsLabel')}
                    </label>
                    <textarea
                      id="tb-workflow-verify-commands"
                      aria-label={t('triadVerifyCmdsLabel')}
                      className={`${styles.textarea} ${styles.mono}`}
                      style={{ marginTop: 4 }}
                      rows={3}
                      disabled={!editingWorkflow}
                      value={verificationCommandsText}
                      onChange={e => setVerificationCommandsText(e.target.value)}
                      placeholder={t('triadVerifyCmdsPlaceholder')}
                    />
                  </div>

                  <div style={{ marginBottom: 8 }}>
                    <label
                      className={styles.row}
                      style={{
                        gap: 6,
                        cursor: editingWorkflow ? 'pointer' : 'not-allowed',
                        opacity: editingWorkflow ? 1 : 0.65,
                        fontSize: 12.5,
                      }}
                    >
                      <input
                        id="tb-workflow-require-validator-tests"
                        type="checkbox"
                        disabled={!editingWorkflow}
                        checked={requireValidatorTests}
                        onChange={e => setRequireValidatorTests(e.target.checked)}
                      />
                      <span>{t('triadRequireValidatorTestsLabel')}</span>
                    </label>
                  </div>

                  <div>
                    <label htmlFor="tb-workflow-max-debate-rounds" className={styles.muted}>
                      {t('triadMaxDebateRoundsLabel')}
                    </label>
                    <input
                      id="tb-workflow-max-debate-rounds"
                      type="number"
                      min={1}
                      max={10}
                      className={styles.input}
                      style={{ marginTop: 4, maxWidth: 160 }}
                      disabled={!editingWorkflow}
                      value={maxDebateRounds}
                      onChange={e => setMaxDebateRounds(Number(e.target.value))}
                    />
                  </div>
                </div>
              )}

              <div
                className={styles.card}
                style={{
                  background: 'var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-2, #f6f8fa))',
                  marginBottom: 12,
                }}
              >
                <h5 style={{ margin: '0 0 10px', fontSize: 13 }}>{t('settingsHumanGateBoxHeading')}</h5>

                <div style={{ marginBottom: 8 }}>
                  <label htmlFor="tb-workflow-human-gate-mode" className={styles.muted}>
                    {t('settingsHumanGateModeLabel')}
                  </label>
                  <select
                    id="tb-workflow-human-gate-mode"
                    className={styles.select}
                    style={{ marginTop: 4 }}
                    disabled={!editingWorkflow}
                    value={humanGateMode}
                    onChange={e => setHumanGateMode(e.target.value as HumanGateMode)}
                  >
                    <option value="milestones">{t('settingsHumanGateMilestones')}</option>
                    <option value="exceptions_only">{t('settingsHumanGateExceptions')}</option>
                    <option value="custom">{t('settingsHumanGateCustom')}</option>
                  </select>
                </div>

                <div style={{ marginBottom: 8 }}>
                  <label htmlFor="tb-workflow-human-gate-desc" className={styles.muted}>
                    {t('settingsHumanGateDescLabel')}
                  </label>
                  <textarea
                    id="tb-workflow-human-gate-desc"
                    className={styles.textarea}
                    style={{ marginTop: 4 }}
                    rows={3}
                    disabled={!editingWorkflow}
                    value={humanGateDescription}
                    onChange={e => setHumanGateDescription(e.target.value)}
                    placeholder={t('settingsHumanGateDescPlaceholder')}
                  />
                  {humanGateMode === 'custom' && !humanGateDescription.trim() && (
                    <div
                      data-tb-human-gate-empty-hint=""
                      style={{
                        marginTop: 6,
                        fontSize: 12,
                        color: 'var(--dsw-alias-state-warning-primary, #9a6700)',
                      }}
                    >
                      {t('settingsHumanGateCustomEmptyHint')}
                    </div>
                  )}
                </div>

                <div className={styles.row}>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <label htmlFor="tb-workflow-max-hops" className={styles.muted}>
                      {t('settingsMaxAutoHandoffHops')}
                    </label>
                    <input
                      id="tb-workflow-max-hops"
                      type="number"
                      min={1}
                      max={50}
                      className={styles.input}
                      disabled={!editingWorkflow}
                      value={maxAutoHandoffHops}
                      onChange={e => setMaxAutoHandoffHops(Number(e.target.value))}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <label htmlFor="tb-workflow-max-rejections" className={styles.muted}>
                      {t('settingsMaxTaskRejections')}
                    </label>
                    <input
                      id="tb-workflow-max-rejections"
                      type="number"
                      min={1}
                      max={20}
                      className={styles.input}
                      disabled={!editingWorkflow}
                      value={maxTaskRejections}
                      onChange={e => setMaxTaskRejections(Number(e.target.value))}
                    />
                  </div>
                </div>
              </div>

              {(editingWorkflow || workflowSavedMsg) && (
                <div className={styles.row}>
                  {editingWorkflow && (
                    <>
                      <button
                        type="submit"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={savingWorkflow}
                      >
                        {t('workflowPageSaveProjectBtn')}
                      </button>
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={savingWorkflow}
                        onClick={handleCancelEditWorkflow}
                      >
                        {t('cancel')}
                      </button>
                    </>
                  )}
                  {workflowSavedMsg && (
                    <span style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)' }}>
                      {workflowSavedMsg}
                    </span>
                  )}
                </div>
              )}
              {workflowError && (
                <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginBottom: 0 }}>
                  {workflowError}
                </p>
              )}
            </form>

            <aside>
              <form onSubmit={handleSaveGlobalTemplate} className={styles.card}>
                <h4 style={{ margin: '0 0 6px' }}>{t('workflowSaveTemplateHeading')}</h4>
                <p className={styles.muted} style={{ margin: '0 0 8px' }}>
                  {t('workflowGlobalTemplatesHint')}
                </p>
                <div style={{ marginBottom: 8 }}>
                  <label htmlFor="tb-global-tpl-name" className={styles.muted}>
                    {t('workflowTemplateNameLabel')}
                  </label>
                  <input
                    id="tb-global-tpl-name"
                    className={styles.input}
                    style={{ marginTop: 4 }}
                    value={tplName}
                    onChange={e => setTplName(e.target.value)}
                    placeholder={t('workflowTemplateNamePlaceholder')}
                  />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label htmlFor="tb-global-tpl-desc" className={styles.muted}>
                    {t('workflowTemplateDescLabel')}
                  </label>
                  <input
                    id="tb-global-tpl-desc"
                    className={styles.input}
                    style={{ marginTop: 4 }}
                    value={tplDesc}
                    onChange={e => setTplDesc(e.target.value)}
                    placeholder={t('workflowTemplateDescPlaceholder')}
                  />
                </div>
                <button
                  type="submit"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={savingTpl || !tplName.trim() || !workflowContent.trim() || !api.saveWorkflowTemplate}
                >
                  {t('workflowSaveTemplateBtn')}
                </button>
                {tplStatusMsg && (
                  <p style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)', marginBottom: 0 }}>
                    {tplStatusMsg}
                  </p>
                )}
                {tplError && (
                  <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginBottom: 0 }}>{tplError}</p>
                )}
              </form>
            </aside>
          </div>
        )}
      </div>
    </div>
  )
}
