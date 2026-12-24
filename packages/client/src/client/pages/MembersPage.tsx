import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  Member,
  MemberScope,
  RoleScope,
  RuntimeKind,
  RuntimeModelInfo,
  TeamSnapshot,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import {
  formatMemberState,
  formatReasoningEffort,
  formatRunStatus,
  formatRuntime,
  formatScope,
  useI18n,
} from '../i18n.js'
import { RolePackDropdown } from '../RolePackDropdown.js'
import {
  MEMBER_AVATAR_PRESETS,
  MemberAvatar,
  MemberAvatarPicker,
  resolveMemberAvatarId,
  type MemberAvatarId,
} from '../MemberAvatar.js'
import { buildMemberColorIndexMap } from '../member-colors.js'
import { EditMemberModal } from '../EditMemberModal.js'
import { ModelOverrideDropdown, ReasoningEffortSelect } from '../ModelOverrideDropdown.js'
import styles from '../styles.module.css'

export interface MembersPageProps {
  readonly snapshot: TeamSnapshot
  readonly api: TeamBuddyClientApi
  readonly onRefresh: () => Promise<void>
}

export function MembersPage({ snapshot, api, onRefresh }: MembersPageProps): React.ReactElement {
  const { t } = useI18n()
  const [selectedId, setSelectedId] = useState<string>(snapshot.members[0]?.id ?? '')
  const [addOpen, setAddOpen] = useState(false)
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [avatar, setAvatar] = useState<MemberAvatarId>('cyber-cat')
  const [memberScope, setMemberScope] = useState<MemberScope>('project')
  const [roleKey, setRoleKey] = useState<string>('')
  const [runtime, setRuntime] = useState<RuntimeKind>(snapshot.settings.defaultRuntime)
  const [modelOverride, setModelOverride] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState('')
  const [selectedModelInfo, setSelectedModelInfo] = useState<RuntimeModelInfo | undefined>(undefined)
  const [addError, setAddError] = useState<string | null>(null)
  const [addBusy, setAddBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [renamingMember, setRenamingMember] = useState<Member | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

  const [editingMember, setEditingMember] = useState<Member | null>(null)

  const [deletingMember, setDeletingMember] = useState<Member | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const selectableRoles = useMemo(() => {
    const active = snapshot.roles.filter(r => !r.archived)
    return memberScope === 'global' ? active.filter(r => r.scope === 'global') : active
  }, [snapshot.roles, memberScope])

  useEffect(() => {
    const validKeys = new Set(selectableRoles.map(r => `${r.scope}:${r.id}`))
    if (!roleKey || !validKeys.has(roleKey)) {
      const first = selectableRoles[0]
      setRoleKey(first ? `${first.scope}:${first.id}` : '')
      if (first) {
        setRuntime(first.config.runtime.default)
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

  useEffect(() => {
    if (!addOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !addBusy) {
        setAddOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [addOpen, addBusy])

  const handleSelectedModelInfoChange = useCallback((model: RuntimeModelInfo | undefined) => {
    setSelectedModelInfo(model)
    if (model?.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0) {
      const supported = new Set(model.supportedReasoningEfforts.map(e => e.id))
      setReasoningEffort(prev => (prev && !supported.has(prev) ? '' : prev))
    }
  }, [])

  const openAddModal = () => {
    setHandle('')
    setDisplayName('')
    setAvatar(MEMBER_AVATAR_PRESETS[snapshot.members.length % MEMBER_AVATAR_PRESETS.length]!.id)
    setMemberScope('project')
    setModelOverride('')
    setReasoningEffort('')
    setSelectedModelInfo(undefined)
    setAddError(null)
    const first = snapshot.roles.find(r => !r.archived)
    if (first) {
      setRoleKey(`${first.scope}:${first.id}`)
      setRuntime(first.config.runtime.default)
    }
    setAddOpen(true)
  }

  const closeAddModal = () => {
    if (addBusy) return
    setAddOpen(false)
    setAddError(null)
  }

  const selected = snapshot.members.find(m => m.id === selectedId) ?? snapshot.members[0]
  const memberRuns = selected ? snapshot.runs.filter(r => r.memberId === selected.id) : []

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedHandle = handle.trim().replace(/^@/, '')
    if (!trimmedHandle || !roleKey || addBusy) return
    const [scope, roleId] = roleKey.split(':') as [RoleScope, string]
    setAddBusy(true)
    setAddError(null)
    try {
      const created = await api.addMember({
        teamId: snapshot.team.id,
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
      setAddOpen(false)
      setHandle('')
      setDisplayName('')
      setModelOverride('')
      setReasoningEffort('')
      setSelectedModelInfo(undefined)
      setSelectedId(created.id)
      await onRefresh()
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err))
    } finally {
      setAddBusy(false)
    }
  }

  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renamingMember) return
    const trimmed = renameValue.trim()
    if (!trimmed) return
    setRenameBusy(true)
    setRenameError(null)
    try {
      await api.renameMember({
        teamId: snapshot.team.id,
        memberId: renamingMember.id,
        displayName: trimmed,
      })
      await onRefresh()
      setRenamingMember(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err))
    } finally {
      setRenameBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deletingMember) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await api.deleteMember({
        teamId: snapshot.team.id,
        memberId: deletingMember.id,
      })
      await onRefresh()
      if (selectedId === deletingMember.id) {
        setSelectedId('')
      }
      setDeletingMember(null)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleteBusy(false)
    }
  }

  const renameModal = renamingMember ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !renameBusy) setRenamingMember(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('membersRenameModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {t('membersRenameModalTitle')} (@{renamingMember.handle})
          </h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={renameBusy}
            onClick={() => setRenamingMember(null)}
          >
            ✕
          </button>
        </div>
        <form onSubmit={e => void submitRename(e)}>
          <div className={styles.modalField}>
            <label className={styles.tbTaskFieldLabel} htmlFor="tb-rename-member-display">
              {t('membersDisplayNameAria')}
            </label>
            <input
              id="tb-rename-member-display"
              aria-label={t('membersDisplayNameAria')}
              className={styles.tbTaskInput}
              placeholder={t('memberDisplayNamePlaceholder')}
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              autoFocus
            />
          </div>
          {renameError && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{renameError}</p>
          )}
          <div className={styles.modalFooter}>
            <button type="button" className={styles.btn} disabled={renameBusy} onClick={() => setRenamingMember(null)}>
              {t('cancel')}
            </button>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={renameBusy || !renameValue.trim()}
            >
              {t('membersRenameSaveBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null

  const deleteModal = deletingMember ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !deleteBusy) setDeletingMember(null)
      }}
    >
      <div
        className={styles.modalDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={t('membersDeleteModalTitle')}
      >
        <div className={styles.modalHeader}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t('membersDeleteModalTitle')}</h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={deleteBusy}
            onClick={() => setDeletingMember(null)}
          >
            ✕
          </button>
        </div>
        <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
          {t('membersDeleteModalWarning', { handle: deletingMember.handle })}
        </p>
        {deleteError && (
          <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{deleteError}</p>
        )}
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} disabled={deleteBusy} onClick={() => setDeletingMember(null)}>
            {t('cancel')}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={deleteBusy}
            onClick={() => void confirmDelete()}
          >
            {t('membersDeleteConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const addMemberModal = addOpen ? (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget) closeAddModal()
      }}
    >
      <div
        className={`${styles.modalDialog} ${styles.tbMemberModalDialog}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tb-add-member-modal-title"
      >
        <div className={styles.modalHeader}>
          <h3 id="tb-add-member-modal-title" style={{ margin: 0, fontSize: 16 }}>
            {t('membersAddHeading')}
          </h3>
          <button
            type="button"
            className={styles.tbIconBtn}
            aria-label={t('cancel')}
            disabled={addBusy}
            onClick={closeAddModal}
          >
            ✕
          </button>
        </div>

        <form onSubmit={e => void handleAdd(e)}>
          <div className={styles.tbTaskModalGrid2}>
            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-handle">
                {t('membersHandleAria')} *
              </label>
              <input
                id="tb-members-modal-handle"
                aria-label={t('membersHandleAria')}
                className={styles.tbTaskInput}
                placeholder={t('membersHandlePlaceholder')}
                value={handle}
                onChange={e => {
                  setHandle(e.target.value)
                  setAddError(null)
                }}
                autoFocus
              />
            </div>

            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-display">
                {t('membersDisplayNameAria')}
              </label>
              <input
                id="tb-members-modal-display"
                aria-label={t('membersDisplayNameAria')}
                className={styles.tbTaskInput}
                placeholder={t('memberDisplayNamePlaceholder')}
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
              />
            </div>
          </div>

          <div className={styles.modalField}>
            <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-role">
              {t('membersRolePackAria')}
            </label>
            <RolePackDropdown
              id="tb-members-modal-role"
              ariaLabel={t('membersRolePackAria')}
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

          <div className={styles.tbTaskModalGrid2}>
            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-scope">
                {t('memberScopeLabel')}
              </label>
              <select
                id="tb-members-modal-scope"
                aria-label={t('memberScopeLabel')}
                className={styles.tbTaskSelect}
                value={memberScope}
                onChange={e => setMemberScope(e.target.value as MemberScope)}
              >
                <option value="project">{t('memberScopeProject')}</option>
                <option value="global">{t('memberScopeGlobal')}</option>
              </select>
            </div>

            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-runtime">
                {t('membersRuntimeAria')}
              </label>
              <select
                id="tb-members-modal-runtime"
                aria-label={t('membersRuntimeAria')}
                className={styles.tbTaskSelect}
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
          </div>

          <div className={styles.modalField}>
            <span className={styles.tbTaskFieldLabel}>{t('memberAvatarLabel')}</span>
            <MemberAvatarPicker value={avatar} runtime={runtime} onChange={setAvatar} />
          </div>

          <div className={styles.tbTaskModalGrid2}>
            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-model">
                {t('membersModelOverrideAria')}
              </label>
              <ModelOverrideDropdown
                id="tb-members-modal-model"
                ariaLabel={t('membersModelOverrideAria')}
                runtime={runtime}
                roleDefaultModel={selectedRole?.config.runtime.model?.[runtime]}
                value={modelOverride}
                api={api}
                onChange={setModelOverride}
                onSelectedModelInfoChange={handleSelectedModelInfoChange}
              />
            </div>

            <div className={styles.modalField}>
              <label className={styles.tbTaskFieldLabel} htmlFor="tb-members-modal-reasoning-effort">
                {t('memberReasoningEffortLabel')}
              </label>
              <ReasoningEffortSelect
                id="tb-members-modal-reasoning-effort"
                ariaLabel={t('memberReasoningEffortLabel')}
                className={styles.tbTaskSelect}
                selectedModel={selectedModelInfo}
                value={reasoningEffort}
                onChange={setReasoningEffort}
              />
            </div>
          </div>

          {addError && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '0 0 8px' }}>{addError}</p>
          )}

          <div className={styles.modalFooter}>
            <button type="button" className={styles.btn} disabled={addBusy} onClick={closeAddModal}>
              {t('cancel')}
            </button>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={addBusy || !handle.trim() || !roleKey}
            >
              {addBusy ? t('membersCreating') : t('membersAddBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null

  return (
    <div className={styles.grid7030}>
      <div className={styles.splitPane}>
        <div className={styles.card}>
          <div className={styles.row} style={{ justifyContent: 'space-between' }}>
            <h4 style={{ margin: 0 }}>
              {t('membersListHeading')} ({snapshot.members.length})
            </h4>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={openAddModal}>
              + {t('membersAddBtn')}
            </button>
          </div>
          {error && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '8px 0 0' }}>{error}</p>
          )}
        </div>

        {snapshot.members.length === 0 ? (
          <div className={styles.card}>
            <p className={styles.muted}>{t('membersEmpty')}</p>
          </div>
        ) : (
          (() => {
            const colorByHandle = buildMemberColorIndexMap(snapshot.members)
            return snapshot.members.map(m => {
              const toneIdx = colorByHandle.get(m.handle.toLowerCase())
              return (
            <div
              key={m.id}
              className={styles.card}
              style={{
                borderColor: selected?.id === m.id ? 'var(--dsw-alias-brand-primary, #0969da)' : undefined,
                cursor: 'pointer',
              }}
              onClick={() => setSelectedId(m.id)}
            >
              <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                <div className={styles.row}>
                  <MemberAvatar
                    kind="member"
                    avatarId={resolveMemberAvatarId(m, toneIdx)}
                    runtime={m.runtime}
                    size={28}
                    toneIdx={toneIdx}
                  />
                  <strong>@{m.handle}</strong>
                  {m.displayName && m.displayName !== m.handle && (
                    <span className={styles.muted}>({m.displayName})</span>
                  )}
                  <span className={styles.badge}>
                    {m.memberScope === 'global' ? t('memberGlobalBadge') : t('memberProjectBadge')}
                  </span>
                  <span className={styles.badge}>
                    {m.roleId} ({formatScope(t, m.roleScope)})
                  </span>
                  <span className={styles.badge}>{formatRuntime(t, m.runtime)}</span>
                  <span
                    className={`${styles.badge} ${
                      m.state === 'paused' || m.state === 'error' ? styles.badgeWarn : ''
                    }`}
                    title={m.lastError ? `${formatMemberState(t, m.state)}: ${m.lastError}` : undefined}
                  >
                    {formatMemberState(t, m.state)}
                  </span>
                  {(m.pendingQueueCount ?? 0) > 0 && (
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>
                      {t('membersPendingQueue', { count: m.pendingQueueCount ?? 0 })}
                    </span>
                  )}
                  {m.waitingDirLockBy && (
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>
                      {t('membersWaitingDirLock', { holders: m.waitingDirLockBy })}
                    </span>
                  )}
                  {m.configStale && (
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('membersConfigStale')}</span>
                  )}
                </div>
                <div className={styles.row} style={{ gap: 10 }}>
                  <span className={styles.muted}>{t('membersTodayTokens', { tokens: m.todayTokens })}</span>
                  <span className={styles.muted}>
                    {t('membersTotalTokens', { tokens: m.totalTokens ?? m.todayTokens })}
                  </span>
                </div>
              </div>
              {(m.state === 'paused' || m.state === 'error') && m.lastError && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 12,
                    color: 'var(--dsw-alias-state-warning-primary, #9a6700)',
                  }}
                >
                  {t('memberDmPausedReason', { reason: m.lastError })}
                </div>
              )}
              <div className={styles.row} style={{ marginTop: 8 }}>
                {m.runtime === 'dsh' && m.binding?.sessionId && api.openNativeSession && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={e => {
                      e.stopPropagation()
                      api.openNativeSession?.(m.binding!.sessionId!)
                    }}
                  >
                    {t('membersOpenNativeSession')}
                  </button>
                )}
                {m.state !== 'paused' && m.state !== 'archived' && (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={e => {
                      e.stopPropagation()
                      void runAction(async () => {
                        await api.setMemberState({ teamId: snapshot.team.id, memberId: m.id, state: 'paused' })
                      })
                    }}
                  >
                    {t('membersPause')}
                  </button>
                )}
                {(m.state === 'paused' || m.state === 'error') && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={busy}
                    onClick={e => {
                      e.stopPropagation()
                      void runAction(async () => {
                        await api.setMemberState({ teamId: snapshot.team.id, memberId: m.id, state: 'idle' })
                      })
                    }}
                  >
                    {t('membersResume')}
                  </button>
                )}
                {(m.pendingQueueCount ?? 0) > 0 && (
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={e => {
                      e.stopPropagation()
                      setSelectedId(m.id)
                    }}
                  >
                    {t('membersViewQueueBtn', { count: m.pendingQueueCount ?? 0 })}
                  </button>
                )}
                {(m.pendingQueueCount ?? 0) > 0 && api.clearMemberQueue && (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={e => {
                      e.stopPropagation()
                      void runAction(async () => {
                        await api.clearMemberQueue!({ teamId: snapshot.team.id, memberId: m.id })
                      })
                    }}
                  >
                    {t('membersClearQueueBtn', { count: m.pendingQueueCount ?? 0 })}
                  </button>
                )}
                <button
                  type="button"
                  className={styles.btn}
                  disabled={busy}
                  onClick={e => {
                    e.stopPropagation()
                    void runAction(async () => {
                      await api.rebuildMemberSession(snapshot.team.id, m.id)
                    })
                  }}
                >
                  {t('membersRebuildSession')}
                </button>
                {m.state === 'paused' && api.updateMember && (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={e => {
                      e.stopPropagation()
                      setEditingMember(m)
                    }}
                  >
                    {t('membersEditBtn')}
                  </button>
                )}
                <button
                  type="button"
                  className={styles.btn}
                  disabled={busy}
                  onClick={e => {
                    e.stopPropagation()
                    setRenameError(null)
                    setRenameValue(m.displayName || m.handle)
                    setRenamingMember(m)
                  }}
                >
                  {t('membersRenameBtn')}
                </button>
                {m.state !== 'archived' && (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={e => {
                      e.stopPropagation()
                      void runAction(async () => {
                        await api.setMemberState({ teamId: snapshot.team.id, memberId: m.id, state: 'archived' })
                      })
                    }}
                  >
                    {t('membersArchive')}
                  </button>
                )}
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  disabled={busy}
                  onClick={e => {
                    e.stopPropagation()
                    setDeleteError(null)
                    setDeletingMember(m)
                  }}
                >
                  {t('membersDeleteBtn')}
                </button>
              </div>
            </div>
              )
            })
          })()
        )}
      </div>

      <aside className={styles.splitPane}>
        {selected ? (
          <div className={styles.card}>
            <h4 style={{ margin: '0 0 8px' }}>{t('membersDetailHeading', { handle: selected.handle })}</h4>
            <div className={styles.muted}>
              {t('membersDetailDisplayName', { name: selected.displayName || selected.handle })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailRuntime', { runtime: formatRuntime(t, selected.runtime) })}
            </div>
            {selected.modelOverride && (
              <div className={styles.muted}>
                {t('membersDetailModel', { model: selected.modelOverride })}
              </div>
            )}
            {selected.reasoningEffort && (
              <div className={styles.muted}>
                {t('membersDetailReasoningEffort', {
                  effort: formatReasoningEffort(t, selected.reasoningEffort),
                })}
              </div>
            )}
            <div className={styles.muted}>
              {t('membersDetailRole', { roleId: selected.roleId, scope: formatScope(t, selected.roleScope) })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailWorktree', { path: selected.worktree?.path ?? t('na') })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailBranch', { branch: selected.worktree?.branch || t('na') })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailTodayTokens', { tokens: selected.todayTokens })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailTotalTokens', { tokens: selected.totalTokens ?? selected.todayTokens })}
            </div>
            {selected.lastError && (
              <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)' }}>
                {t('membersDetailError', { message: selected.lastError })}
              </p>
            )}
            {(selected.pendingQueueCount ?? 0) > 0 && (
              <div style={{ marginTop: 12 }}>
                <h5 style={{ margin: '0 0 6px' }}>
                  {t('membersPendingBucketsHeading', { count: selected.pendingQueueCount ?? 0 })}
                </h5>
                {selected.waitingDirLockBy && (
                  <div style={{ marginBottom: 6 }}>
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>
                      {t('membersWaitingDirLock', { holders: selected.waitingDirLockBy })}
                    </span>
                  </div>
                )}
                {(selected.pendingBuckets ?? []).length === 0 ? (
                  <div className={styles.muted}>{t('queueModalEmpty')}</div>
                ) : (
                  (selected.pendingBuckets ?? []).map(bucket => {
                    const linkedTask = bucket.taskId
                      ? snapshot.tasks.find(tk => tk.id === bucket.taskId)
                      : undefined
                    return (
                      <div key={bucket.queueId} className={styles.tbQueueBucketCard}>
                        <div className={styles.row} style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                          <div className={styles.row} style={{ gap: 6 }}>
                            <span
                              className={`${styles.badge} ${
                                bucket.priority === 0
                                  ? styles.tbQueueP0
                                  : bucket.priority === 1
                                    ? styles.tbQueueP1
                                    : styles.tbQueueP2
                              }`}
                            >
                              {bucket.priorityLabel}
                            </span>
                            <span className={styles.muted}>
                              {t('queueBucketFrom', { from: bucket.fromHandles.map(h => `@${h}`).join(', ') })}
                            </span>
                          </div>
                          <span className={styles.badge}>
                            {t('queueBucketMsgs', { count: bucket.messageCount })}
                          </span>
                        </div>
                        {bucket.taskId && (
                          <div className={`${styles.muted} ${styles.mono}`} style={{ marginTop: 3, fontSize: 11 }}>
                            {t('queueBucketTask', {
                              taskId: linkedTask ? `${linkedTask.title} (${bucket.taskId.slice(0, 12)})` : bucket.taskId,
                            })}
                          </div>
                        )}
                        <div className={styles.tbQueueBucketPreview}>{bucket.preview}</div>
                      </div>
                    )
                  })
                )}
              </div>
            )}
            <h5 style={{ margin: '12px 0 6px' }}>{t('membersRecentRunsHeading', { count: memberRuns.length })}</h5>
            {memberRuns.slice(0, 6).map(r => (
              <div
                key={r.id}
                style={{
                  marginBottom: 6,
                  paddingBottom: 6,
                  borderBottom: '1px solid var(--dsw-alias-border-l2, #eaeef2)',
                }}
              >
                <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                  <span className={styles.mono}>{r.id.slice(0, 12)}</span>
                  <span className={styles.badge}>{formatRunStatus(t, r.status)}</span>
                </div>
                {r.finalOutput && (
                  <div className={styles.muted} style={{ marginTop: 4 }}>
                    {r.finalOutput.slice(0, 120)}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className={styles.card}>
            <p className={styles.muted}>{t('membersSelectHint')}</p>
          </div>
        )}
      </aside>

      {addMemberModal && typeof document !== 'undefined' && document.body
        ? createPortal(addMemberModal, document.body)
        : addMemberModal}
      <EditMemberModal
        open={editingMember !== null}
        member={editingMember}
        toneIdx={
          editingMember
            ? buildMemberColorIndexMap(snapshot.members).get(editingMember.handle.toLowerCase())
            : undefined
        }
        team={snapshot.team}
        roles={snapshot.roles}
        api={api}
        onClose={() => setEditingMember(null)}
        onSaved={onRefresh}
      />
      {renameModal && typeof document !== 'undefined' && document.body
        ? createPortal(renameModal, document.body)
        : renameModal}
      {deleteModal && typeof document !== 'undefined' && document.body
        ? createPortal(deleteModal, document.body)
        : deleteModal}
    </div>
  )
}
