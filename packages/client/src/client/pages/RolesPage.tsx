import React, { useState } from 'react'
import type { LoadedRolePack, MaterializationPreview, RoleScope, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import { formatRuntime, formatScope, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface RolesPageProps {
  readonly snapshot: TeamSnapshot
  readonly api: TeamBuddyClientApi
  readonly onRefresh: () => Promise<void>
}

interface EditableSkill {
  readonly name: string
  readonly content: string
}

const ROLE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

function buildDefaultRoleYaml(id: string): string {
  return `apiVersion: team-buddy/v1
kind: Role
id: ${id}
name: Project Specialist
description: Project-specific role with custom skills and AGENTS.md
charter: ./AGENTS.md
runtime:
  default: dsh
  allowed: [dsh, codex, antigravity]
capabilities:
  fs: read
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./.agents/skills]
  inheritWorkspaceSkills: true
workspace:
  mode: worktree
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 12
  maxTokensPerDay: 200000
`
}

function buildFallbackRoleYaml(pack: LoadedRolePack): string {
  return [
    'apiVersion: team-buddy/v1',
    'kind: Role',
    `id: ${pack.config.id}`,
    `name: ${pack.config.name}`,
    `description: ${pack.config.description}`,
    `charter: ${pack.config.charter}`,
    'runtime:',
    `  default: ${pack.config.runtime.default}`,
    `  allowed: [${pack.config.runtime.allowed.join(', ')}]`,
    'capabilities:',
    `  fs: ${pack.config.capabilities.fs}`,
    `  shell: ${pack.config.capabilities.shell}`,
    `  network: ${pack.config.capabilities.network}`,
    `  mcp: [${pack.config.capabilities.mcp.join(', ')}]`,
    'skills:',
    `  roots: [${pack.config.skills.roots.join(', ')}]`,
    `  inheritWorkspaceSkills: ${pack.config.skills.inheritWorkspaceSkills}`,
    'workspace:',
    `  mode: ${pack.config.workspace.mode}`,
    `  branchPrefix: ${pack.config.workspace.branchPrefix}`,
    `  cleanup: ${pack.config.workspace.cleanup}`,
    'budget:',
    `  maxTurnsPerRun: ${pack.config.budget.maxTurnsPerRun}`,
    `  maxTokensPerDay: ${pack.config.budget.maxTokensPerDay}`,
    '',
  ].join('\n')
}

const DEFAULT_CHARTER = '# Role Charter\n\nDescribe responsibilities and boundaries here.\n'
const DEFAULT_MCP_JSON = '{\n  "mcpServers": {}\n}\n'
const DEFAULT_SKILL: EditableSkill = {
  name: 'project-guide',
  content: '---\nname: project-guide\ndescription: Project-specific workflow guidance\n---\n\n# Steps\n1. Inspect repository conventions.\n',
}

function extractYamlId(yamlText: string): string | undefined {
  const match = /^id:\s*["']?([^\s"'#]+)["']?\s*$/m.exec(yamlText)
  return match?.[1]
}

function syncYamlId(yamlText: string, nextId: string): string {
  if (/^id:\s*.*$/m.test(yamlText)) {
    return yamlText.replace(/^id:\s*.*$/m, `id: ${nextId}`)
  }
  return yamlText
}

export function RolesPage({ snapshot, api, onRefresh }: RolesPageProps): React.ReactElement {
  const { t } = useI18n()
  const [editingTarget, setEditingTarget] = useState<{ readonly id: string; readonly scope: RoleScope } | null>(null)
  const [roleId, setRoleId] = useState('custom-role')
  const [scope, setScope] = useState<RoleScope>('project')
  const [roleYamlText, setRoleYamlText] = useState(buildDefaultRoleYaml('custom-role'))
  const [charterText, setCharterText] = useState(DEFAULT_CHARTER)
  const [mcpJsonText, setMcpJsonText] = useState(DEFAULT_MCP_JSON)
  const [skills, setSkills] = useState<EditableSkill[]>([DEFAULT_SKILL])
  const [preview, setPreview] = useState<MaterializationPreview | null>(null)
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const resetToCreateMode = () => {
    setEditingTarget(null)
    setRoleId('custom-role')
    setScope('project')
    setRoleYamlText(buildDefaultRoleYaml('custom-role'))
    setCharterText(DEFAULT_CHARTER)
    setMcpJsonText(DEFAULT_MCP_JSON)
    setSkills([DEFAULT_SKILL])
    setError(null)
    setStatusMsg(null)
  }

  const startEditRole = (pack: LoadedRolePack) => {
    setEditingTarget({ id: pack.id, scope: pack.scope })
    setRoleId(pack.id)
    setScope(pack.scope)
    setRoleYamlText(pack.roleYamlText ?? buildFallbackRoleYaml(pack))
    setCharterText(pack.charterContent)
    setMcpJsonText(pack.mcpJsonText ?? `${JSON.stringify(pack.mcp, null, 2)}\n`)
    const roleSkills = pack.skills
      .filter(s => s.source === 'role')
      .map(s => ({
        name: s.name,
        content: s.content ?? `---\nname: ${s.name}\ndescription: ${s.description}\n---\n`,
      }))
    setSkills(roleSkills)
    setError(null)
    setStatusMsg(null)
  }

  const countAssociatedMembers = (pack: LoadedRolePack): number =>
    snapshot.members.filter(m => m.state !== 'archived' && m.roleId === pack.id && m.roleScope === pack.scope).length

  const handleRoleIdChange = (nextValue: string) => {
    if (editingTarget) return
    setRoleId(nextValue)
    const trimmed = nextValue.trim()
    if (trimmed) {
      setRoleYamlText(prev => syncYamlId(prev, trimmed))
    }
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setStatusMsg(null)

    const targetId = editingTarget ? editingTarget.id : roleId.trim()
    const targetScope = editingTarget ? editingTarget.scope : scope

    if (!ROLE_ID_PATTERN.test(targetId)) {
      setError(t('rolesIdInvalidError'))
      return
    }

    const yamlId = extractYamlId(roleYamlText)
    if (editingTarget && yamlId && yamlId !== editingTarget.id) {
      setError(t('rolesIdMismatchError', { id: editingTarget.id }))
      return
    }

    const cleanedSkills = skills
      .filter(s => s.name.trim().length > 0)
      .map(s => ({ name: s.name.trim(), content: s.content }))

    setBusy(true)
    try {
      const saved = await api.saveRolePack({
        teamId: snapshot.team.id,
        roleId: targetId,
        scope: targetScope,
        roleYamlText,
        charterText,
        mcpJsonText,
        skills: cleanedSkills,
        replaceSkills: true,
        mode: editingTarget ? 'edit' : 'create',
      })
      setEditingTarget({ id: saved.id, scope: saved.scope })
      setRoleId(saved.id)
      setScope(saved.scope)
      setStatusMsg(
        t('rolesSavedMsg', {
          id: saved.id,
          scope: formatScope(t, saved.scope),
          hash: saved.packHash,
        }),
      )
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleArchive = async (pack: LoadedRolePack, archived: boolean) => {
    setBusy(true)
    setError(null)
    setStatusMsg(null)
    try {
      await api.setRoleArchived({
        teamId: snapshot.team.id,
        roleId: pack.id,
        scope: pack.scope,
        archived,
      })
      setStatusMsg(archived ? t('rolesArchivedMsg', { id: pack.id }) : t('rolesRestoredMsg', { id: pack.id }))
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (pack: LoadedRolePack) => {
    setBusy(true)
    setError(null)
    setStatusMsg(null)
    try {
      await api.deleteRolePack({
        teamId: snapshot.team.id,
        roleId: pack.id,
        scope: pack.scope,
      })
      setConfirmDeleteKey(null)
      if (editingTarget && editingTarget.id === pack.id && editingTarget.scope === pack.scope) {
        resetToCreateMode()
      }
      if (preview && preview.roleId === pack.id && preview.scope === pack.scope) {
        setPreview(null)
      }
      setStatusMsg(t('rolesDeletedMsg', { id: pack.id }))
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePreview = async (id: string, roleScope: RoleScope) => {
    setError(null)
    try {
      setPreview(await api.previewRolePack(snapshot.team.id, id, roleScope))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className={styles.grid2}>
      <div>
        <div className={styles.card}>
          <h4 style={{ margin: '0 0 8px' }}>{t('rolesAvailableHeading')}</h4>
          {snapshot.roles.map(r => {
            const key = `${r.scope}:${r.id}`
            const associatedCount = countAssociatedMembers(r)
            const lockedByMembers = associatedCount > 0
            const isConfirmingDelete = confirmDeleteKey === key

            return (
              <div
                key={key}
                className={styles.row}
                style={{
                  justifyContent: 'space-between',
                  padding: '8px 0',
                  borderBottom: '1px solid var(--dsw-alias-border-l2, #eaeef2)',
                  opacity: r.archived ? 0.72 : 1,
                }}
              >
                <div>
                  <strong>{r.config.name}</strong> <span className={styles.mono}>({r.id})</span>{' '}
                  <span className={styles.badge}>{formatScope(t, r.scope)}</span>{' '}
                  {r.archived && (
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('rolesArchivedBadge')}</span>
                  )}{' '}
                  {associatedCount > 0 && (
                    <span className={styles.badge}>{t('rolesAssociatedMembers', { count: associatedCount })}</span>
                  )}{' '}
                  <span className={styles.badge}>
                    {t('rolesDefaultRuntime', { runtime: formatRuntime(t, r.config.runtime.default) })}
                  </span>{' '}
                  <span className={styles.muted}>
                    {t('rolesMetaSummary', { skills: r.skills.length, mcp: r.config.capabilities.mcp.length })}
                  </span>
                </div>
                <div className={styles.row}>
                  <button type="button" className={styles.btn} onClick={() => startEditRole(r)}>
                    {t('rolesEditBtn')}
                  </button>
                  <button type="button" className={styles.btn} onClick={() => void handlePreview(r.id, r.scope)}>
                    {t('rolesPreviewBtn')}
                  </button>
                  {r.archived ? (
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={() => void handleToggleArchive(r, false)}
                    >
                      {t('rolesRestoreBtn')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy || lockedByMembers}
                      title={lockedByMembers ? t('rolesInUseHint') : undefined}
                      onClick={() => void handleToggleArchive(r, true)}
                    >
                      {t('rolesArchiveBtn')}
                    </button>
                  )}
                  {isConfirmingDelete ? (
                    <>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnDanger}`}
                        disabled={busy || lockedByMembers}
                        onClick={() => void handleDelete(r)}
                      >
                        {t('rolesConfirmDeleteBtn')}
                      </button>
                      <button type="button" className={styles.btn} onClick={() => setConfirmDeleteKey(null)}>
                        {t('cancel')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={busy || lockedByMembers}
                      title={lockedByMembers ? t('rolesInUseHint') : undefined}
                      onClick={() => setConfirmDeleteKey(key)}
                    >
                      {t('rolesDeleteBtn')}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <form onSubmit={handleSave} className={styles.card}>
          <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <h4 style={{ margin: 0 }}>
              {editingTarget ? t('rolesEditHeading', { id: editingTarget.id }) : t('rolesCreateHeading')}
            </h4>
            {editingTarget && (
              <button type="button" className={styles.btn} onClick={resetToCreateMode}>
                {t('rolesNewRoleBtn')}
              </button>
            )}
          </div>

          <label className={styles.muted}>{t('rolesIdLabel')}</label>
          <div className={styles.row} style={{ marginTop: 4, marginBottom: 4 }}>
            <input
              aria-label={t('rolesIdAria')}
              className={styles.input}
              style={{ flex: 1 }}
              value={roleId}
              disabled={editingTarget !== null}
              placeholder={t('rolesIdPlaceholder')}
              onChange={e => handleRoleIdChange(e.target.value)}
            />
            <select
              aria-label={t('rolesScopeAria')}
              className={styles.select}
              style={{ width: 220 }}
              value={scope}
              disabled={editingTarget !== null}
              onChange={e => setScope(e.target.value as RoleScope)}
            >
              <option value="project">{t('rolesScopeProjectOption')}</option>
              <option value="global">{t('rolesScopeGlobalOption')}</option>
            </select>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>
              {editingTarget ? t('rolesUpdateBtn') : t('rolesCreateBtn')}
            </button>
          </div>
          {editingTarget && (
            <div className={styles.muted} style={{ marginBottom: 8 }}>
              {t('rolesIdLockedHint')}
            </div>
          )}

          <label className={styles.muted}>role.yaml</label>
          <textarea
            className={`${styles.textarea} ${styles.mono}`}
            rows={8}
            value={roleYamlText}
            onChange={e => setRoleYamlText(e.target.value)}
          />
          <label className={styles.muted}>{t('rolesCharterLabel')}</label>
          <textarea
            className={`${styles.textarea} ${styles.mono}`}
            rows={4}
            value={charterText}
            onChange={e => setCharterText(e.target.value)}
          />
          <label className={styles.muted}>{t('rolesMcpLabel')}</label>
          <textarea
            className={`${styles.textarea} ${styles.mono}`}
            rows={4}
            value={mcpJsonText}
            onChange={e => setMcpJsonText(e.target.value)}
          />

          <div className={styles.row} style={{ justifyContent: 'space-between', marginTop: 8, marginBottom: 4 }}>
            <label className={styles.muted}>{t('rolesSkillsSectionLabel')}</label>
            <button
              type="button"
              className={styles.btn}
              onClick={() =>
                setSkills(prev => [
                  ...prev,
                  {
                    name: `skill-${prev.length + 1}`,
                    content: `---\nname: skill-${prev.length + 1}\ndescription: Custom role skill\n---\n\n# Steps\n`,
                  },
                ])
              }
            >
              {t('rolesAddSkillBtn')}
            </button>
          </div>

          {skills.map((skill, idx) => (
            <div key={idx} className={styles.card} style={{ padding: 8, marginBottom: 8 }}>
              <div className={styles.row} style={{ marginBottom: 4 }}>
                <input
                  aria-label={`${t('rolesSkillLabel')} ${idx + 1}`}
                  className={styles.input}
                  style={{ flex: 1 }}
                  value={skill.name}
                  placeholder={t('rolesSkillNamePlaceholder')}
                  onChange={e =>
                    setSkills(prev => prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)))
                  }
                />
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  onClick={() => setSkills(prev => prev.filter((_, i) => i !== idx))}
                >
                  {t('rolesRemoveSkillBtn')}
                </button>
              </div>
              <textarea
                className={`${styles.textarea} ${styles.mono}`}
                rows={4}
                value={skill.content}
                onChange={e =>
                  setSkills(prev => prev.map((item, i) => (i === idx ? { ...item, content: e.target.value } : item)))
                }
              />
            </div>
          ))}

          {statusMsg && <p style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)' }}>{statusMsg}</p>}
          {error && <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)' }}>{error}</p>}
        </form>
      </div>

      <aside>
        <div className={styles.card}>
          <h4 style={{ margin: '0 0 8px' }}>{t('rolesPreviewHeading')}</h4>
          {!preview ? (
            <p className={styles.muted}>{t('rolesPreviewEmpty')}</p>
          ) : (
            <div>
              {preview.warnings.map((w, i) => (
                <div key={i} className={`${styles.badge} ${styles.badgeWarn}`} style={{ marginBottom: 6 }}>
                  {w}
                </div>
              ))}
              <h5>{t('rolesPreviewDshPreset')}</h5>
              <pre className={`${styles.pre} ${styles.mono}`}>{preview.dshPresetYaml}</pre>
              <h5>{t('rolesPreviewCodexConfig')}</h5>
              <pre className={`${styles.pre} ${styles.mono}`}>{preview.codexConfigPreview}</pre>
              <h5>{t('rolesPreviewAgyAgent')}</h5>
              <pre className={`${styles.pre} ${styles.mono}`}>{preview.antigravityAgentMd}</pre>
              <h5>{t('rolesPreviewExclude')}</h5>
              <pre className={`${styles.pre} ${styles.mono}`}>
                {preview.antigravityExcludeEntries.join('\n') || t('none')}
              </pre>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
