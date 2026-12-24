import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  LoadedRolePack,
  Member,
  MemberScope,
  RoleScope,
  RuntimeKind,
  RuntimeModelInfo,
  Team,
  TeamSnapshot,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatRuntime, useI18n } from './i18n.js'
import {
  MEMBER_AVATAR_PRESETS,
  MemberAvatarPicker,
  type MemberAvatarId,
} from './MemberAvatar.js'
import { ModelOverrideDropdown, ReasoningEffortSelect } from './ModelOverrideDropdown.js'
import { RolePackDropdown } from './RolePackDropdown.js'
import type { TeamBuddyClientApi } from './types.js'
import styles from './styles.module.css'

export interface CreateMemberModalProps {
  readonly open: boolean
  readonly initialTeamId: string
  readonly teams: readonly Team[]
  readonly snapshots: Readonly<Record<string, TeamSnapshot>>
  readonly api: TeamBuddyClientApi
  readonly onClose: () => void
  readonly onCreated: (result: { readonly member: Member; readonly memberScope: MemberScope; readonly teamId: string }) => Promise<void>
}

const RESERVED_HANDLES = new Set(['human', 'user', '用户'])

export function CreateMemberModal({
  open,
  initialTeamId,
  teams,
  snapshots,
  api,
  onClose,
  onCreated,
}: CreateMemberModalProps): React.ReactElement | null {
  const { t } = useI18n()

  const [memberScope, setMemberScope] = useState<MemberScope>('project')
  const [targetTeamId, setTargetTeamId] = useState<string>(initialTeamId || teams[0]?.id || '')
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [avatar, setAvatar] = useState<MemberAvatarId>('cyber-cat')
  const [roleKey, setRoleKey] = useState('')
  const [runtime, setRuntime] = useState<RuntimeKind>('dsh')
  const [modelOverride, setModelOverride] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState('')
  const [selectedModelInfo, setSelectedModelInfo] = useState<RuntimeModelInfo | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setMemberScope('project')
    setTargetTeamId(initialTeamId || teams[0]?.id || '')
    setHandle('')
    setDisplayName('')
    const existingCount = snapshots[initialTeamId || teams[0]?.id || '']?.members.length ?? 0
    setAvatar(MEMBER_AVATAR_PRESETS[existingCount % MEMBER_AVATAR_PRESETS.length]!.id)
    setModelOverride('')
    setReasoningEffort('')
    setSelectedModelInfo(undefined)
    setError(null)
  }, [open, initialTeamId, teams])

  const handleSelectedModelInfoChange = useCallback((model: RuntimeModelInfo | undefined) => {
    setSelectedModelInfo(model)
    if (model?.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0) {
      const supported = new Set(model.supportedReasoningEfforts.map(e => e.id))
      setReasoningEffort(prev => (prev && !supported.has(prev) ? '' : prev))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const effectiveTeamId = targetTeamId || teams[0]?.id || ''
  const targetSnapshot = snapshots[effectiveTeamId]

  const selectableRoles = useMemo<LoadedRolePack[]>(() => {
    const baseRoles = targetSnapshot?.roles ?? Object.values(snapshots)[0]?.roles ?? []
    const active = baseRoles.filter(r => !r.archived)
    if (memberScope === 'global') {
      return active.filter(r => r.scope === 'global')
    }
    return active
  }, [memberScope, snapshots, targetSnapshot])

  useEffect(() => {
    const valid = new Set(selectableRoles.map(r => `${r.scope}:${r.id}`))
    if (!roleKey || !valid.has(roleKey)) {
      const first = selectableRoles[0]
      if (first) {
        setRoleKey(`${first.scope}:${first.id}`)
        setRuntime(first.config.runtime.default)
      } else {
        setRoleKey('')
      }
    }
  }, [selectableRoles, roleKey])

  const selectedRole = useMemo(
    () => selectableRoles.find(r => `${r.scope}:${r.id}` === roleKey),
    [selectableRoles, roleKey],
  )

  const allowedRuntimes: readonly RuntimeKind[] = selectedRole?.config.runtime.allowed ?? ['dsh', 'codex', 'antigravity', 'claude', 'qoder']

  useEffect(() => {
    if (selectedRole && !selectedRole.config.runtime.allowed.includes(runtime)) {
      setRuntime(selectedRole.config.runtime.default)
    }
  }, [selectedRole, runtime])

  const trimmedHandle = handle.trim().replace(/^@/, '')

  const duplicateValidationError = useMemo(() => {
    if (!trimmedHandle) return null
    const lower = trimmedHandle.toLowerCase()
    if (RESERVED_HANDLES.has(lower)) {
      return t('memberReservedHandleError', { handle: trimmedHandle })
    }
    if (memberScope === 'global') {
      const existsAnywhere = Object.values(snapshots).some(snap =>
        snap.members.some(m => m.handle.toLowerCase() === lower),
      )
      if (existsAnywhere) {
        return t('memberDuplicateHandleError', { handle: trimmedHandle })
      }
    } else if (targetSnapshot) {
      const existsInProject = targetSnapshot.members.some(m => m.handle.toLowerCase() === lower)
      if (existsInProject) {
        return t('memberDuplicateHandleError', { handle: trimmedHandle })
      }
    }
    return null
  }, [memberScope, snapshots, t, targetSnapshot, trimmedHandle])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!trimmedHandle || !roleKey || !effectiveTeamId) return
    if (duplicateValidationError) {
      setError(duplicateValidationError)
      return
    }
    const [scope, roleId] = roleKey.split(':') as [RoleScope, string]
    setBusy(true)
    setError(null)
    try {
      const member = await api.addMember({
        teamId: effectiveTeamId,
        memberScope,
        roleId,
        roleScope: scope,
        runtime,
        handle: trimmedHandle,
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(modelOverride.trim() ? { modelOverride: modelOverride.trim() } : {}),
        ...(reasoningEffort.trim() ? { reasoningEffort: reasoningEffort.trim() } : {}),
        avatar,
      })
      await onCreated({ member, memberScope, teamId: effectiveTeamId })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const dialog = (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={styles.modalDialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('createMemberModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('createMemberModalTitle')}</h3>
          <button type="button" className={styles.tbIconBtn} aria-label={t('cancel')} onClick={onClose}>
            ✕
          </button>
        </div>

        <form onSubmit={e => void handleSubmit(e)}>
          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-scope">
              {t('memberScopeLabel')}
            </label>
            <select
              id="tb-modal-member-scope"
              aria-label={t('memberScopeLabel')}
              className={styles.select}
              value={memberScope}
              onChange={e => setMemberScope(e.target.value as MemberScope)}
            >
              <option value="project">{t('memberScopeProject')}</option>
              <option value="global">{t('memberScopeGlobal')}</option>
            </select>
          </div>

          {memberScope === 'project' && (
            <div className={styles.modalField}>
              <label className={styles.muted} htmlFor="tb-modal-member-project">
                {t('memberProjectLabel')}
              </label>
              <select
                id="tb-modal-member-project"
                aria-label={t('memberProjectLabel')}
                className={styles.select}
                value={effectiveTeamId}
                onChange={e => setTargetTeamId(e.target.value)}
              >
                {teams.map(team => (
                  <option key={team.id} value={team.id}>
                    {team.name} ({team.workspacePath})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-handle">
              {t('memberHandleLabel')}
            </label>
            <input
              id="tb-modal-member-handle"
              aria-label={t('memberHandleLabel')}
              className={styles.input}
              placeholder={t('membersHandlePlaceholder')}
              value={handle}
              onChange={e => {
                setHandle(e.target.value)
                setError(null)
              }}
              autoFocus
            />
          </div>

          <div className={styles.modalField}>
            <label className={styles.tbTaskFieldLabel} htmlFor="tb-modal-member-role">
              {t('memberRoleLabel')}
            </label>
            <RolePackDropdown
              id="tb-modal-member-role"
              ariaLabel={t('memberRoleLabel')}
              roles={selectableRoles}
              value={roleKey}
              onChange={(nextKey, found) => {
                setRoleKey(nextKey)
                if (found.config.runtime.default !== runtime) {
                  setRuntime(found.config.runtime.default)
                  setModelOverride('')
                  setReasoningEffort('')
                  setSelectedModelInfo(undefined)
                }
              }}
            />
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-harness">
              {t('memberHarnessLabel')}
            </label>
            <select
              id="tb-modal-member-harness"
              aria-label={t('memberHarnessLabel')}
              className={styles.select}
              value={runtime}
              onChange={e => {
                setRuntime(e.target.value as RuntimeKind)
                setModelOverride('')
                setReasoningEffort('')
                setSelectedModelInfo(undefined)
              }}
            >
              {allowedRuntimes.map(rt => (
                <option key={rt} value={rt}>
                  {formatRuntime(t, rt)}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-display">
              {t('memberDisplayNameLabel')}
            </label>
            <input
              id="tb-modal-member-display"
              className={styles.input}
              placeholder={t('memberDisplayNamePlaceholder')}
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
            />
          </div>

          <div className={styles.modalField}>
            <span className={styles.muted}>{t('memberAvatarLabel')}</span>
            <MemberAvatarPicker value={avatar} runtime={runtime} onChange={setAvatar} />
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-model">
              {t('memberModelOverrideLabel')}
            </label>
            <ModelOverrideDropdown
              id="tb-modal-member-model"
              ariaLabel={t('memberModelOverrideLabel')}
              runtime={runtime}
              roleDefaultModel={selectedRole?.config.runtime.model?.[runtime]}
              value={modelOverride}
              api={api}
              onChange={setModelOverride}
              onSelectedModelInfoChange={handleSelectedModelInfoChange}
            />
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-modal-member-reasoning-effort">
              {t('memberReasoningEffortLabel')}
            </label>
            <ReasoningEffortSelect
              id="tb-modal-member-reasoning-effort"
              ariaLabel={t('memberReasoningEffortLabel')}
              className={styles.select}
              selectedModel={selectedModelInfo}
              value={reasoningEffort}
              onChange={setReasoningEffort}
            />
          </div>

          {(duplicateValidationError || error) && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '4px 0 0' }}>
              {duplicateValidationError || error}
            </p>
          )}

          <div className={styles.modalFooter}>
            <button type="button" className={styles.btn} onClick={onClose}>
              {t('cancel')}
            </button>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={busy || !trimmedHandle || !roleKey || Boolean(duplicateValidationError)}
            >
              {busy ? t('membersCreating') : t('memberCreateAndChatBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(dialog, document.body)
  }
  return dialog
}
