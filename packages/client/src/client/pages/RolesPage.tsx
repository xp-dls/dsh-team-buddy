import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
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
  allowed: [dsh, codex, antigravity, claude, qoder]
  options:
    codex:
      approvalPolicy: never
      sandbox: danger-full-access
    antigravity:
      commandExecutionPolicy: auto
    claude:
      permissionMode: acceptEdits
    qoder:
      permissionMode: default
capabilities:
  fs: read
  shell: readonly
  network: false
  mcp: [team]
skills:
  roots: [./skills]
  inheritWorkspaceSkills: true
workspace:
  mode: worktree
  branchPrefix: tb/
  cleanup: keep
budget:
  maxTurnsPerRun: 12
  maxTokensPerDay: 10000000
`
}

function buildFallbackRoleYaml(pack: LoadedRolePack): string {
  const codexOpts = pack.config.runtime.options?.codex
  const agyOpts = pack.config.runtime.options?.antigravity
  const claudeOpts = pack.config.runtime.options?.claude
  const qoderOpts = pack.config.runtime.options?.qoder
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
    '  options:',
    '    codex:',
    `      approvalPolicy: ${codexOpts?.approvalPolicy ?? 'never'}`,
    `      sandbox: ${codexOpts?.sandbox ?? (pack.config.capabilities.fs === 'write' ? 'workspace-write' : 'read-only')}`,
    '    antigravity:',
    `      commandExecutionPolicy: ${agyOpts?.commandExecutionPolicy ?? 'sandbox'}`,
    '    claude:',
    `      permissionMode: ${claudeOpts?.permissionMode ?? (pack.config.capabilities.fs === 'write' ? 'acceptEdits' : 'auto')}`,
    '    qoder:',
    `      permissionMode: ${qoderOpts?.permissionMode ?? (pack.config.capabilities.fs === 'write' ? 'accept_edits' : 'default')}`,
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

function readYamlOption(
  yamlText: string,
  section: 'codex' | 'antigravity' | 'claude' | 'qoder',
  key: 'sandbox' | 'approvalPolicy' | 'commandExecutionPolicy' | 'permissionMode',
  fallback: string,
): string {
  const sectionRe = new RegExp(`^([ \\t]*)${section}:\\s*$`, 'm')
  const secMatch = sectionRe.exec(yamlText)
  if (secMatch && secMatch.index !== undefined) {
    const indent = secMatch[1] ?? ''
    const rest = yamlText.slice(secMatch.index + secMatch[0].length)
    const lines = rest.split(/\r?\n/)
    const keyRe = new RegExp(`^\\s+${key}:\\s*["']?([^\\s"'#]+)["']?\\s*$`)
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!
      if (line.trim() === '' || line.trim().startsWith('#')) continue
      const leadLen = line.length - line.trimStart().length
      if (leadLen <= indent.length) break
      const m = keyRe.exec(line)
      if (m?.[1]) return m[1]
    }
  }
  if (key !== 'permissionMode') {
    const match = new RegExp(`^\\s*${key}:\\s*["']?([^\\s"'#]+)["']?\\s*$`, 'm').exec(yamlText)
    if (match?.[1]) return match[1]
  }
  return fallback
}

function setYamlRuntimeOption(
  yamlText: string,
  section: 'codex' | 'antigravity' | 'claude' | 'qoder',
  key: 'sandbox' | 'approvalPolicy' | 'commandExecutionPolicy' | 'permissionMode',
  value: string,
): string {
  const sectionRe = new RegExp(`^([ \\t]*)${section}:\\s*$`, 'm')
  const secMatch = sectionRe.exec(yamlText)
  if (secMatch && secMatch.index !== undefined) {
    const indent = secMatch[1] ?? ''
    const startIdx = secMatch.index + secMatch[0].length
    const rest = yamlText.slice(startIdx)
    const lines = rest.split(/\r?\n/)
    const eol = yamlText.includes('\r\n') ? '\r\n' : '\n'
    let endLine = lines.length
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!
      if (line.trim() === '' || line.trim().startsWith('#')) continue
      const leadLen = line.length - line.trimStart().length
      if (leadLen <= indent.length) {
        endLine = i
        break
      }
    }
    const blockLines = lines.slice(0, endLine)
    const keyLineRe = new RegExp(`^(\\s+)${key}:\\s*.*$`)
    const existingIdx = blockLines.findIndex((l, idx) => idx > 0 && keyLineRe.test(l))
    if (existingIdx > 0) {
      blockLines[existingIdx] = blockLines[existingIdx]!.replace(keyLineRe, `$1${key}: ${value}`)
    } else {
      blockLines.splice(1, 0, `${indent}  ${key}: ${value}`)
    }
    return yamlText.slice(0, startIdx) + [...blockLines, ...lines.slice(endLine)].join(eol)
  }
  const optionsRe = /^(\s*)options:\s*$/m
  if (optionsRe.test(yamlText)) {
    return yamlText.replace(optionsRe, `$1options:\n$1  ${section}:\n$1    ${key}: ${value}`)
  }
  const runtimeRe = /^runtime:\s*$/m
  if (runtimeRe.test(yamlText)) {
    return yamlText.replace(runtimeRe, `runtime:\n  options:\n    ${section}:\n      ${key}: ${value}`)
  }
  return `${yamlText.trimEnd()}\nruntime:\n  options:\n    ${section}:\n      ${key}: ${value}\n`
}

interface RolePackFieldsProps {
  readonly idPrefix: string
  readonly roleYamlText: string
  readonly onRoleYamlChange: (value: string) => void
  readonly charterText: string
  readonly onCharterChange: (value: string) => void
  readonly mcpJsonText: string
  readonly onMcpJsonChange: (value: string) => void
  readonly skills: readonly EditableSkill[]
  readonly setSkills: React.Dispatch<React.SetStateAction<EditableSkill[]>>
}

function RolePackFields({
  idPrefix,
  roleYamlText,
  onRoleYamlChange,
  charterText,
  onCharterChange,
  mcpJsonText,
  onMcpJsonChange,
  skills,
  setSkills,
}: RolePackFieldsProps): React.ReactElement {
  const { t } = useI18n()
  const codexSandbox = readYamlOption(roleYamlText, 'codex', 'sandbox', 'workspace-write')
  const codexApproval = readYamlOption(roleYamlText, 'codex', 'approvalPolicy', 'never')
  const agyExecPolicy = readYamlOption(roleYamlText, 'antigravity', 'commandExecutionPolicy', 'sandbox')
  const claudePermMode = readYamlOption(roleYamlText, 'claude', 'permissionMode', 'acceptEdits')
  const qoderPermMode = readYamlOption(roleYamlText, 'qoder', 'permissionMode', 'default')

  return (
    <>
      <div
        className={styles.card}
        style={{ padding: '10px 12px', marginBottom: 10, background: 'var(--dsw-alias-surface-s2, rgba(128,128,128,0.06))' }}
      >
        <div className={styles.tbTaskFieldLabel} style={{ marginBottom: 8 }}>
          {t('rolesRuntimeOptionsHeading')}
        </div>
        <div className={styles.row} style={{ flexWrap: 'wrap', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 210 }}>
            <label className={styles.muted} htmlFor={`${idPrefix}-codex-sandbox`}>
              {t('rolesCodexSandboxLabel')}
            </label>
            <select
              id={`${idPrefix}-codex-sandbox`}
              className={styles.select}
              style={{ marginTop: 4 }}
              value={codexSandbox}
              onChange={e => onRoleYamlChange(setYamlRuntimeOption(roleYamlText, 'codex', 'sandbox', e.target.value))}
            >
              <option value="read-only">{t('rolesCodexSandboxReadOnly')}</option>
              <option value="workspace-write">{t('rolesCodexSandboxWorkspaceWrite')}</option>
              <option value="danger-full-access">{t('rolesCodexSandboxDangerFull')}</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className={styles.muted} htmlFor={`${idPrefix}-codex-approval`}>
              {t('rolesCodexApprovalLabel')}
            </label>
            <select
              id={`${idPrefix}-codex-approval`}
              className={styles.select}
              style={{ marginTop: 4 }}
              value={codexApproval}
              onChange={e =>
                onRoleYamlChange(setYamlRuntimeOption(roleYamlText, 'codex', 'approvalPolicy', e.target.value))
              }
            >
              <option value="never">never</option>
              <option value="on-request">on-request</option>
              <option value="untrusted">untrusted</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className={styles.muted} htmlFor={`${idPrefix}-agy-policy`}>
              {t('rolesAgyExecPolicyLabel')}
            </label>
            <select
              id={`${idPrefix}-agy-policy`}
              className={styles.select}
              style={{ marginTop: 4 }}
              value={agyExecPolicy}
              onChange={e =>
                onRoleYamlChange(
                  setYamlRuntimeOption(roleYamlText, 'antigravity', 'commandExecutionPolicy', e.target.value),
                )
              }
            >
              <option value="off">off</option>
              <option value="sandbox">sandbox</option>
              <option value="auto">auto</option>
              <option value="eager">eager</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className={styles.muted} htmlFor={`${idPrefix}-claude-perm`}>
              {t('rolesClaudePermModeLabel')}
            </label>
            <select
              id={`${idPrefix}-claude-perm`}
              className={styles.select}
              style={{ marginTop: 4 }}
              value={claudePermMode}
              onChange={e =>
                onRoleYamlChange(
                  setYamlRuntimeOption(roleYamlText, 'claude', 'permissionMode', e.target.value),
                )
              }
            >
              <option value="acceptEdits">acceptEdits</option>
              <option value="auto">auto</option>
              <option value="bypassPermissions">bypassPermissions</option>
              <option value="manual">manual</option>
              <option value="dontAsk">dontAsk</option>
              <option value="plan">plan</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className={styles.muted} htmlFor={`${idPrefix}-qoder-perm`}>
              {t('rolesQoderPermModeLabel')}
            </label>
            <select
              id={`${idPrefix}-qoder-perm`}
              className={styles.select}
              style={{ marginTop: 4 }}
              value={qoderPermMode}
              onChange={e =>
                onRoleYamlChange(
                  setYamlRuntimeOption(roleYamlText, 'qoder', 'permissionMode', e.target.value),
                )
              }
            >
              <option value="default">default</option>
              <option value="accept_edits">accept_edits</option>
              <option value="bypass_permissions">bypass_permissions</option>
              <option value="dont_ask">dont_ask</option>
              <option value="auto">auto</option>
            </select>
          </div>
        </div>
      </div>

      <div className={styles.tbRoleEditorGrid}>
        <div className={styles.tbRoleEditorPane}>
          <label className={styles.tbTaskFieldLabel} htmlFor={`${idPrefix}-role-yaml-input`}>
            role.yaml
          </label>
          <textarea
            id={`${idPrefix}-role-yaml-input`}
            aria-label="role.yaml"
            className={`${styles.textarea} ${styles.mono} ${styles.tbRoleEditorTextarea}`}
            rows={16}
            value={roleYamlText}
            onChange={e => onRoleYamlChange(e.target.value)}
          />
        </div>
        <div className={styles.tbRoleEditorPane}>
          <label className={styles.tbTaskFieldLabel} htmlFor={`${idPrefix}-role-charter-input`}>
            {t('rolesCharterLabel')}
          </label>
          <textarea
            id={`${idPrefix}-role-charter-input`}
            aria-label={t('rolesCharterLabel')}
            className={`${styles.textarea} ${styles.mono} ${styles.tbRoleEditorTextarea}`}
            rows={16}
            value={charterText}
            onChange={e => onCharterChange(e.target.value)}
          />
        </div>
      </div>

      <div className={styles.modalField} style={{ marginTop: 10 }}>
        <label className={styles.tbTaskFieldLabel} htmlFor={`${idPrefix}-role-mcp-input`}>
          {t('rolesMcpLabel')}
        </label>
        <textarea
          id={`${idPrefix}-role-mcp-input`}
          aria-label={t('rolesMcpLabel')}
          className={`${styles.tbTaskTextarea} ${styles.tbTaskTextareaCompact} ${styles.mono}`}
          rows={4}
          value={mcpJsonText}
          onChange={e => onMcpJsonChange(e.target.value)}
        />
      </div>

      <div className={styles.row} style={{ justifyContent: 'space-between', marginTop: 8, marginBottom: 6 }}>
        <label className={styles.tbTaskFieldLabel}>{t('rolesSkillsSectionLabel')}</label>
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
        <div key={idx} className={styles.card} style={{ padding: 10, marginBottom: 8 }}>
          <div className={styles.row} style={{ marginBottom: 6 }}>
            <input
              aria-label={`${t('rolesSkillLabel')} ${idx + 1}`}
              className={styles.tbTaskInput}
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
            className={`${styles.tbTaskTextarea} ${styles.tbTaskTextareaCompact} ${styles.mono}`}
            rows={4}
            value={skill.content}
            onChange={e =>
              setSkills(prev => prev.map((item, i) => (i === idx ? { ...item, content: e.target.value } : item)))
            }
          />
        </div>
      ))}
    </>
  )
}

export function RolesPage({ snapshot, api, onRefresh }: RolesPageProps): React.ReactElement {
  const { t } = useI18n()

  // Inline edit state (rendered directly beneath the clicked role row)
  const [editingTarget, setEditingTarget] = useState<{ readonly id: string; readonly scope: RoleScope } | null>(null)
  const [editRoleYamlText, setEditRoleYamlText] = useState('')
  const [editCharterText, setEditCharterText] = useState('')
  const [editMcpJsonText, setEditMcpJsonText] = useState(DEFAULT_MCP_JSON)
  const [editSkills, setEditSkills] = useState<EditableSkill[]>([])
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [editStatusMsg, setEditStatusMsg] = useState<string | null>(null)

  // Create RolePack modal state
  const [createOpen, setCreateOpen] = useState(false)
  const [createRoleId, setCreateRoleId] = useState('custom-role')
  const [createScope, setCreateScope] = useState<RoleScope>('project')
  const [createRoleYamlText, setCreateRoleYamlText] = useState(buildDefaultRoleYaml('custom-role'))
  const [createCharterText, setCreateCharterText] = useState(DEFAULT_CHARTER)
  const [createMcpJsonText, setCreateMcpJsonText] = useState(DEFAULT_MCP_JSON)
  const [createSkills, setCreateSkills] = useState<EditableSkill[]>([DEFAULT_SKILL])
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // List actions & preview state
  const [selectedRoleKey, setSelectedRoleKey] = useState<string | null>(null)
  const [preview, setPreview] = useState<MaterializationPreview | null>(null)
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null)
  const [listBusy, setListBusy] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [listStatusMsg, setListStatusMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!createOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !createBusy) {
        setCreateOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [createOpen, createBusy])

  const openCreateModal = () => {
    setCreateRoleId('custom-role')
    setCreateScope('project')
    setCreateRoleYamlText(buildDefaultRoleYaml('custom-role'))
    setCreateCharterText(DEFAULT_CHARTER)
    setCreateMcpJsonText(DEFAULT_MCP_JSON)
    setCreateSkills([DEFAULT_SKILL])
    setCreateError(null)
    setCreateOpen(true)
  }

  const closeCreateModal = () => {
    if (createBusy) return
    setCreateOpen(false)
    setCreateError(null)
  }

  const closeEditRole = () => {
    setEditingTarget(null)
    setEditError(null)
    setEditStatusMsg(null)
  }

  const toggleEditRole = (pack: LoadedRolePack) => {
    if (editingTarget && editingTarget.id === pack.id && editingTarget.scope === pack.scope) {
      closeEditRole()
      return
    }
    setEditingTarget({ id: pack.id, scope: pack.scope })
    setEditRoleYamlText(pack.roleYamlText ?? buildFallbackRoleYaml(pack))
    setEditCharterText(pack.charterContent)
    setEditMcpJsonText(pack.mcpJsonText ?? `${JSON.stringify(pack.mcp, null, 2)}\n`)
    const roleSkills = pack.skills
      .filter(s => s.source === 'role')
      .map(s => {
        const dirSlug = s.skillDir.split(/[\\/]/).filter(Boolean).pop() || s.name
        return {
          name: dirSlug,
          content: s.content ?? `---\nname: ${s.name}\ndescription: ${s.description}\n---\n`,
        }
      })
    setEditSkills(roleSkills)
    setEditError(null)
    setEditStatusMsg(null)
  }

  const countAssociatedMembers = (pack: LoadedRolePack): number =>
    snapshot.members.filter(m => m.state !== 'archived' && m.roleId === pack.id && m.roleScope === pack.scope).length

  const handleCreateRoleIdChange = (nextValue: string) => {
    setCreateRoleId(nextValue)
    const trimmed = nextValue.trim()
    if (trimmed) {
      setCreateRoleYamlText(prev => syncYamlId(prev, trimmed))
    }
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingTarget) return
    setEditError(null)
    setEditStatusMsg(null)

    const yamlId = extractYamlId(editRoleYamlText)
    if (yamlId && yamlId !== editingTarget.id) {
      setEditError(t('rolesIdMismatchError', { id: editingTarget.id }))
      return
    }

    const cleanedSkills = editSkills
      .filter(s => s.name.trim().length > 0)
      .map(s => ({ name: s.name.trim(), content: s.content }))

    setEditBusy(true)
    try {
      const saved = await api.saveRolePack({
        teamId: snapshot.team.id,
        roleId: editingTarget.id,
        scope: editingTarget.scope,
        roleYamlText: editRoleYamlText,
        charterText: editCharterText,
        mcpJsonText: editMcpJsonText,
        skills: cleanedSkills,
        replaceSkills: true,
        mode: 'edit',
      })
      setEditStatusMsg(
        t('rolesSavedMsg', {
          id: saved.id,
          scope: formatScope(t, saved.scope),
          hash: saved.packHash,
        }),
      )
      await onRefresh()
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err))
    } finally {
      setEditBusy(false)
    }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateError(null)

    const targetId = createRoleId.trim()
    if (!ROLE_ID_PATTERN.test(targetId)) {
      setCreateError(t('rolesIdInvalidError'))
      return
    }

    const cleanedSkills = createSkills
      .filter(s => s.name.trim().length > 0)
      .map(s => ({ name: s.name.trim(), content: s.content }))

    setCreateBusy(true)
    try {
      const saved = await api.saveRolePack({
        teamId: snapshot.team.id,
        roleId: targetId,
        scope: createScope,
        roleYamlText: createRoleYamlText,
        charterText: createCharterText,
        mcpJsonText: createMcpJsonText,
        skills: cleanedSkills,
        replaceSkills: true,
        mode: 'create',
      })
      setCreateOpen(false)
      setCreateRoleId('custom-role')
      setCreateScope('project')
      setCreateRoleYamlText(buildDefaultRoleYaml('custom-role'))
      setCreateCharterText(DEFAULT_CHARTER)
      setCreateMcpJsonText(DEFAULT_MCP_JSON)
      setCreateSkills([DEFAULT_SKILL])
      setListStatusMsg(
        t('rolesSavedMsg', {
          id: saved.id,
          scope: formatScope(t, saved.scope),
          hash: saved.packHash,
        }),
      )
      await onRefresh()
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreateBusy(false)
    }
  }

  const handleToggleArchive = async (pack: LoadedRolePack, archived: boolean) => {
    setListBusy(true)
    setListError(null)
    setListStatusMsg(null)
    try {
      await api.setRoleArchived({
        teamId: snapshot.team.id,
        roleId: pack.id,
        scope: pack.scope,
        archived,
      })
      setListStatusMsg(archived ? t('rolesArchivedMsg', { id: pack.id }) : t('rolesRestoredMsg', { id: pack.id }))
      await onRefresh()
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err))
    } finally {
      setListBusy(false)
    }
  }

  const handleDelete = async (pack: LoadedRolePack) => {
    setListBusy(true)
    setListError(null)
    setListStatusMsg(null)
    try {
      await api.deleteRolePack({
        teamId: snapshot.team.id,
        roleId: pack.id,
        scope: pack.scope,
      })
      setConfirmDeleteKey(null)
      if (editingTarget && editingTarget.id === pack.id && editingTarget.scope === pack.scope) {
        closeEditRole()
      }
      if (preview && preview.roleId === pack.id && preview.scope === pack.scope) {
        setPreview(null)
        setSelectedRoleKey(null)
      }
      setListStatusMsg(t('rolesDeletedMsg', { id: pack.id }))
      await onRefresh()
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err))
    } finally {
      setListBusy(false)
    }
  }

  const handlePreview = async (id: string, roleScope: RoleScope) => {
    setSelectedRoleKey(`${roleScope}:${id}`)
    setListError(null)
    try {
      setPreview(await api.previewRolePack(snapshot.team.id, id, roleScope))
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className={styles.grid7030}>
      <div className={styles.splitPane}>
        <div className={styles.card}>
          <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <h4 style={{ margin: 0 }}>{t('rolesAvailableHeading')}</h4>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={openCreateModal}
            >
              + {t('rolesCreateHeading')}
            </button>
          </div>
          {snapshot.roles.map(r => {
            const key = `${r.scope}:${r.id}`
            const associatedCount = countAssociatedMembers(r)
            const lockedByMembers = associatedCount > 0
            const isConfirmingDelete = confirmDeleteKey === key
            const isSelected = selectedRoleKey === key
            const isEditing = editingTarget !== null && editingTarget.id === r.id && editingTarget.scope === r.scope

            return (
              <div key={key} className={styles.tbRoleItem}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${r.config.name} (${r.id})`}
                  className={`${styles.tbRoleRow} ${isSelected ? styles.tbRoleRowSelected : ''} ${
                    isEditing ? styles.tbRoleRowEditing : ''
                  }`}
                  style={{ opacity: r.archived ? 0.72 : 1 }}
                  onClick={() => void handlePreview(r.id, r.scope)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      void handlePreview(r.id, r.scope)
                    }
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
                  <div className={styles.row} onClick={e => e.stopPropagation()}>
                    <button
                      type="button"
                      aria-expanded={isEditing}
                      className={`${styles.btn} ${isEditing ? styles.btnPrimary : ''}`}
                      onClick={e => {
                        e.stopPropagation()
                        toggleEditRole(r)
                      }}
                    >
                      {t('rolesEditBtn')}
                    </button>
                    {r.archived ? (
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={listBusy}
                        onClick={e => {
                          e.stopPropagation()
                          void handleToggleArchive(r, false)
                        }}
                      >
                        {t('rolesRestoreBtn')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={listBusy || lockedByMembers}
                        title={lockedByMembers ? t('rolesInUseHint') : undefined}
                        onClick={e => {
                          e.stopPropagation()
                          void handleToggleArchive(r, true)
                        }}
                      >
                        {t('rolesArchiveBtn')}
                      </button>
                    )}
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnDanger}`}
                          disabled={listBusy || lockedByMembers}
                          onClick={e => {
                            e.stopPropagation()
                            void handleDelete(r)
                          }}
                        >
                          {t('rolesConfirmDeleteBtn')}
                        </button>
                        <button
                          type="button"
                          className={styles.btn}
                          onClick={e => {
                            e.stopPropagation()
                            setConfirmDeleteKey(null)
                          }}
                        >
                          {t('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnDanger}`}
                        disabled={listBusy || lockedByMembers}
                        title={lockedByMembers ? t('rolesInUseHint') : undefined}
                        onClick={e => {
                          e.stopPropagation()
                          setConfirmDeleteKey(key)
                        }}
                      >
                        {t('rolesDeleteBtn')}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <form
                    aria-label={t('rolesEditHeading', { id: r.id })}
                    onSubmit={handleSaveEdit}
                    className={styles.tbRoleInlineEditor}
                  >
                    <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                      <h5 style={{ margin: 0 }}>{t('rolesEditHeading', { id: r.id })}</h5>
                      <button type="button" className={styles.btn} onClick={closeEditRole}>
                        {t('cancel')}
                      </button>
                    </div>

                    <label className={styles.muted}>{t('rolesIdLabel')}</label>
                    <div className={styles.row} style={{ marginTop: 4, marginBottom: 4 }}>
                      <input
                        aria-label={t('rolesIdAria')}
                        className={styles.input}
                        style={{ flex: 1 }}
                        value={r.id}
                        disabled
                      />
                      <select
                        aria-label={t('rolesScopeAria')}
                        className={styles.select}
                        style={{ width: 220 }}
                        value={r.scope}
                        disabled
                      >
                        <option value="project">{t('rolesScopeProjectOption')}</option>
                        <option value="global">{t('rolesScopeGlobalOption')}</option>
                      </select>
                      <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={editBusy}>
                        {t('rolesUpdateBtn')}
                      </button>
                    </div>
                    <div className={styles.muted} style={{ marginBottom: 8 }}>
                      {t('rolesIdLockedHint')}
                    </div>

                    <RolePackFields
                      idPrefix="tb-edit"
                      roleYamlText={editRoleYamlText}
                      onRoleYamlChange={setEditRoleYamlText}
                      charterText={editCharterText}
                      onCharterChange={setEditCharterText}
                      mcpJsonText={editMcpJsonText}
                      onMcpJsonChange={setEditMcpJsonText}
                      skills={editSkills}
                      setSkills={setEditSkills}
                    />

                    {editStatusMsg && (
                      <p style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)', marginBottom: 0 }}>
                        {editStatusMsg}
                      </p>
                    )}
                    {editError && (
                      <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginBottom: 0 }}>
                        {editError}
                      </p>
                    )}
                  </form>
                )}
              </div>
            )
          })}
          {listStatusMsg && (
            <p style={{ color: 'var(--dsw-alias-state-success-primary, #1a7f37)', margin: '8px 0 0' }}>
              {listStatusMsg}
            </p>
          )}
          {listError && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '8px 0 0' }}>{listError}</p>
          )}
        </div>
      </div>

      <aside className={styles.splitPane}>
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
              {preview.claudeConfigPreview && (
                <>
                  <h5>{t('rolesPreviewClaudeConfig')}</h5>
                  <pre className={`${styles.pre} ${styles.mono}`}>{preview.claudeConfigPreview}</pre>
                </>
              )}
              {preview.qoderConfigPreview && (
                <>
                  <h5>{t('rolesPreviewQoderConfig')}</h5>
                  <pre className={`${styles.pre} ${styles.mono}`}>{preview.qoderConfigPreview}</pre>
                </>
              )}
              <h5>{t('rolesPreviewExclude')}</h5>
              <pre className={`${styles.pre} ${styles.mono}`}>
                {preview.antigravityExcludeEntries.join('\n') || t('none')}
              </pre>
            </div>
          )}
        </div>
      </aside>

      {createOpen &&
        createPortal(
          <div
            className={styles.modalBackdrop}
            role="presentation"
            onMouseDown={e => {
              if (e.target === e.currentTarget) closeCreateModal()
            }}
          >
            <div
              className={`${styles.modalDialog} ${styles.tbRoleModalDialog}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby="tb-create-role-modal-title"
            >
              <div className={styles.modalHeader}>
                <h3 id="tb-create-role-modal-title" style={{ margin: 0, fontSize: 16 }}>
                  {t('rolesCreateHeading')}
                </h3>
                <button
                  type="button"
                  className={styles.tbIconBtn}
                  aria-label={t('cancel')}
                  disabled={createBusy}
                  onClick={closeCreateModal}
                >
                  ✕
                </button>
              </div>

              <form aria-label={t('rolesCreateHeading')} onSubmit={handleCreate}>
                <div className={styles.tbTaskModalGrid2}>
                  <div className={styles.modalField}>
                    <label className={styles.tbTaskFieldLabel} htmlFor="tb-create-role-id-input">
                      {t('rolesIdLabel')} *
                    </label>
                    <input
                      id="tb-create-role-id-input"
                      aria-label={t('rolesIdAria')}
                      className={styles.tbTaskInput}
                      value={createRoleId}
                      placeholder={t('rolesIdPlaceholder')}
                      onChange={e => handleCreateRoleIdChange(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className={styles.modalField}>
                    <label className={styles.tbTaskFieldLabel} htmlFor="tb-create-role-scope-select">
                      {t('rolesScopeAria')}
                    </label>
                    <select
                      id="tb-create-role-scope-select"
                      aria-label={t('rolesScopeAria')}
                      className={styles.tbTaskSelect}
                      value={createScope}
                      onChange={e => setCreateScope(e.target.value as RoleScope)}
                    >
                      <option value="project">{t('rolesScopeProjectOption')}</option>
                      <option value="global">{t('rolesScopeGlobalOption')}</option>
                    </select>
                  </div>
                </div>

                <RolePackFields
                  idPrefix="tb-create"
                  roleYamlText={createRoleYamlText}
                  onRoleYamlChange={setCreateRoleYamlText}
                  charterText={createCharterText}
                  onCharterChange={setCreateCharterText}
                  mcpJsonText={createMcpJsonText}
                  onMcpJsonChange={setCreateMcpJsonText}
                  skills={createSkills}
                  setSkills={setCreateSkills}
                />

                {createError && (
                  <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '8px 0 0' }}>
                    {createError}
                  </p>
                )}

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={createBusy}
                    onClick={closeCreateModal}
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={createBusy || !createRoleId.trim()}
                  >
                    {t('rolesCreateBtn')}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
