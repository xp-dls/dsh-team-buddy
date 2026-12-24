import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  LoadedRolePack,
  Member,
  MemberScope,
  RuntimeKind,
  RuntimeModelInfo,
  Team,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatRuntime, formatScope, useI18n } from './i18n.js'
import {
  MemberAvatarPicker,
  resolveMemberAvatarId,
  type MemberAvatarId,
} from './MemberAvatar.js'
import { ModelOverrideDropdown, ReasoningEffortSelect } from './ModelOverrideDropdown.js'
import type { TeamBuddyClientApi } from './types.js'
import styles from './styles.module.css'

export interface EditMemberModalProps {
  readonly open: boolean
  readonly member: Member | null
  readonly toneIdx?: number
  readonly team: Team | null
  readonly roles: readonly LoadedRolePack[]
  readonly api: TeamBuddyClientApi
  readonly onClose: () => void
  readonly onSaved: () => Promise<void>
}

export function EditMemberModal({
  open,
  member,
  toneIdx,
  team,
  roles,
  api,
  onClose,
  onSaved,
}: EditMemberModalProps): React.ReactElement | null {
  const { t } = useI18n()

  const [runtime, setRuntime] = useState<RuntimeKind>(member?.runtime ?? 'dsh')
  const [displayName, setDisplayName] = useState(member?.displayName ?? '')
  const [avatar, setAvatar] = useState<MemberAvatarId>(
    member ? resolveMemberAvatarId(member, toneIdx) : 'cyber-cat',
  )
  const [modelOverride, setModelOverride] = useState(member?.modelOverride ?? '')
  const [reasoningEffort, setReasoningEffort] = useState(member?.reasoningEffort ?? '')
  const [selectedModelInfo, setSelectedModelInfo] = useState<RuntimeModelInfo | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !member) return
    setRuntime(member.runtime)
    setDisplayName(member.displayName ?? '')
    setAvatar(resolveMemberAvatarId(member, toneIdx))
    setModelOverride(member.modelOverride ?? '')
    setReasoningEffort(member.reasoningEffort ?? '')
    setSelectedModelInfo(undefined)
    setError(null)
  }, [open, member, toneIdx])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onClose])

  const handleSelectedModelInfoChange = useCallback((model: RuntimeModelInfo | undefined) => {
    setSelectedModelInfo(model)
    if (model?.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0) {
      const supported = new Set(model.supportedReasoningEfforts.map(e => e.id))
      setReasoningEffort(prev => (prev && !supported.has(prev) ? '' : prev))
    }
  }, [])

  const matchedRole = useMemo(
    () =>
      member
        ? roles.find(r => r.id === member.roleId && r.scope === member.roleScope) ??
          roles.find(r => r.id === member.roleId)
        : undefined,
    [member, roles],
  )

  const allowedRuntimes = useMemo<readonly RuntimeKind[]>(() => {
    const base: readonly RuntimeKind[] =
      matchedRole?.config.runtime.allowed ?? ['dsh', 'codex', 'antigravity', 'claude', 'qoder']
    if (member && !base.includes(member.runtime)) {
      return [member.runtime, ...base]
    }
    return base
  }, [matchedRole, member])

  if (!open || !member || !team) return null

  const memberScope: MemberScope = member.memberScope ?? 'project'
  const roleKey = `${member.roleScope}:${member.roleId}`
  const roleLabel = matchedRole
    ? `${matchedRole.config.name} (${matchedRole.id} · ${formatScope(t, matchedRole.scope)})`
    : `${member.roleId} (${formatScope(t, member.roleScope)})`

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!api.updateMember || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.updateMember({
        teamId: team.id,
        memberId: member.id,
        runtime,
        displayName: displayName.trim() || member.handle,
        modelOverride: modelOverride.trim(),
        reasoningEffort: reasoningEffort.trim(),
        avatar,
      })
      await onSaved()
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
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className={styles.modalDialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('editMemberModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('editMemberModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={busy}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <form onSubmit={e => void handleSubmit(e)}>
          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-edit-member-scope">
              {t('memberScopeLabel')}
            </label>
            <select
              id="tb-edit-member-scope"
              aria-label={t('memberScopeLabel')}
              className={styles.select}
              value={memberScope}
              disabled
            >
              <option value="project">{t('memberScopeProject')}</option>
              <option value="global">{t('memberScopeGlobal')}</option>
            </select>
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-edit-member-project">
              {t('memberProjectLabel')}
            </label>
            <select
              id="tb-edit-member-project"
              aria-label={t('memberProjectLabel')}
              className={styles.select}
              value={team.id}
              disabled
            >
              <option value={team.id}>
                {team.name} ({team.workspacePath})
              </option>
            </select>
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-edit-member-handle">
              {t('memberHandleLabel')}
            </label>
            <input
              id="tb-edit-member-handle"
              aria-label={t('memberHandleLabel')}
              className={styles.input}
              value={member.handle}
              disabled
            />
          </div>

          <div className={styles.modalField}>
            <label className={styles.tbTaskFieldLabel} htmlFor="tb-edit-member-role">
              {t('memberRoleLabel')}
            </label>
            <select
              id="tb-edit-member-role"
              aria-label={t('memberRoleLabel')}
              className={styles.select}
              value={roleKey}
              disabled
            >
              <option value={roleKey}>{roleLabel}</option>
            </select>
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-edit-member-harness">
              {t('memberHarnessLabel')}
            </label>
            <select
              id="tb-edit-member-harness"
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
            <label className={styles.muted} htmlFor="tb-edit-member-display">
              {t('memberDisplayNameLabel')}
            </label>
            <input
              id="tb-edit-member-display"
              aria-label={t('memberDisplayNameLabel')}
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
            <label className={styles.muted} htmlFor="tb-edit-member-model">
              {t('memberModelOverrideLabel')}
            </label>
            <ModelOverrideDropdown
              id="tb-edit-member-model"
              ariaLabel={t('memberModelOverrideLabel')}
              runtime={runtime}
              roleDefaultModel={matchedRole?.config.runtime.model?.[runtime]}
              value={modelOverride}
              api={api}
              onChange={setModelOverride}
              onSelectedModelInfoChange={handleSelectedModelInfoChange}
            />
          </div>

          <div className={styles.modalField}>
            <label className={styles.muted} htmlFor="tb-edit-member-reasoning-effort">
              {t('memberReasoningEffortLabel')}
            </label>
            <ReasoningEffortSelect
              id="tb-edit-member-reasoning-effort"
              ariaLabel={t('memberReasoningEffortLabel')}
              className={styles.select}
              selectedModel={selectedModelInfo}
              value={reasoningEffort}
              onChange={setReasoningEffort}
            />
          </div>

          {error && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '4px 0 0' }}>
              {error}
            </p>
          )}

          <div className={styles.modalFooter}>
            <button type="button" className={styles.btn} disabled={busy} onClick={onClose}>
              {t('cancel')}
            </button>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={busy}
            >
              {busy ? t('editMemberSaving') : t('editMemberSaveBtn')}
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
