import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Member, MemberScope, RoleScope, RuntimeKind, TeamSnapshot } from '@dsh-team-buddy/dsh-team-buddy/shared'
import type { TeamBuddyClientApi } from '../types.js'
import { formatMemberState, formatRunStatus, formatRuntime, formatScope, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface MembersPageProps {
  readonly snapshot: TeamSnapshot
  readonly api: TeamBuddyClientApi
  readonly onRefresh: () => Promise<void>
}

export function MembersPage({ snapshot, api, onRefresh }: MembersPageProps): React.ReactElement {
  const { t } = useI18n()
  const [selectedId, setSelectedId] = useState<string>(snapshot.members[0]?.id ?? '')
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [memberScope, setMemberScope] = useState<MemberScope>('project')
  const [roleKey, setRoleKey] = useState<string>('')
  const [runtime, setRuntime] = useState<RuntimeKind>(snapshot.settings.defaultRuntime)
  const [modelOverride, setModelOverride] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [renamingMember, setRenamingMember] = useState<Member | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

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
  const allowedRuntimes: readonly RuntimeKind[] = selectedRole?.config.runtime.allowed ?? ['dsh', 'codex', 'antigravity']

  useEffect(() => {
    if (selectedRole && !selectedRole.config.runtime.allowed.includes(runtime)) {
      setRuntime(selectedRole.config.runtime.default)
    }
  }, [selectedRole, runtime])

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
    if (!trimmedHandle || !roleKey) return
    const [scope, roleId] = roleKey.split(':') as [RoleScope, string]
    await runAction(async () => {
      const created = await api.addMember({
        teamId: snapshot.team.id,
        memberScope,
        roleId,
        roleScope: scope,
        runtime,
        handle: trimmedHandle,
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(modelOverride.trim() ? { modelOverride: modelOverride.trim() } : {}),
      })
      setHandle('')
      setDisplayName('')
      setModelOverride('')
      setSelectedId(created.id)
    })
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
            <label className={styles.muted} htmlFor="tb-rename-member-display">
              {t('membersDisplayNameAria')}
            </label>
            <input
              id="tb-rename-member-display"
              aria-label={t('membersDisplayNameAria')}
              className={styles.input}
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

  return (
    <div className={styles.grid2}>
      <div>
        <form onSubmit={handleAdd} className={styles.card}>
          <h4 style={{ margin: '0 0 8px' }}>{t('membersAddHeading')}</h4>
          <div className={styles.row}>
            <input
              aria-label={t('membersHandleAria')}
              className={styles.input}
              style={{ flex: 1, minWidth: 120 }}
              placeholder={t('membersHandlePlaceholder')}
              value={handle}
              onChange={e => setHandle(e.target.value)}
            />
            <input
              aria-label={t('membersDisplayNameAria')}
              className={styles.input}
              style={{ flex: 1, minWidth: 120 }}
              placeholder={t('memberDisplayNamePlaceholder')}
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
            />
            <select
              aria-label={t('memberScopeLabel')}
              className={styles.select}
              style={{ width: 130 }}
              value={memberScope}
              onChange={e => setMemberScope(e.target.value as MemberScope)}
            >
              <option value="project">{t('memberScopeProject')}</option>
              <option value="global">{t('memberScopeGlobal')}</option>
            </select>
            <select
              aria-label={t('membersRolePackAria')}
              className={styles.select}
              style={{ flex: 1, minWidth: 140 }}
              value={roleKey}
              disabled={selectableRoles.length === 0}
              onChange={e => {
                const nextKey = e.target.value
                setRoleKey(nextKey)
                const found = selectableRoles.find(r => `${r.scope}:${r.id}` === nextKey)
                if (found) setRuntime(found.config.runtime.default)
              }}
            >
              {selectableRoles.length === 0 ? (
                <option value="">{t('membersNoAvailableRoles')}</option>
              ) : (
                selectableRoles.map(r => (
                  <option key={`${r.scope}:${r.id}`} value={`${r.scope}:${r.id}`}>
                    [{formatScope(t, r.scope)}] {r.config.name} ({r.id})
                  </option>
                ))
              )}
            </select>
            <select
              aria-label={t('membersRuntimeAria')}
              className={styles.select}
              style={{ width: 140 }}
              value={runtime}
              onChange={e => setRuntime(e.target.value as RuntimeKind)}
            >
              {allowedRuntimes.map(rt => (
                <option key={rt} value={rt}>
                  {formatRuntime(t, rt)}
                </option>
              ))}
            </select>
            <input
              aria-label={t('membersModelOverrideAria')}
              className={styles.input}
              style={{ flex: 1, minWidth: 140 }}
              placeholder={t('memberModelOverridePlaceholder')}
              value={modelOverride}
              onChange={e => setModelOverride(e.target.value)}
            />
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={busy || !handle.trim() || !roleKey}
            >
              {busy ? t('membersCreating') : t('membersAddBtn')}
            </button>
          </div>
          {error && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', marginTop: 6 }}>{error}</p>
          )}
        </form>

        {snapshot.members.length === 0 ? (
          <div className={styles.card}>
            <p className={styles.muted}>{t('membersEmpty')}</p>
          </div>
        ) : (
          snapshot.members.map(m => (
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
                  <span className={styles.badge}>{formatMemberState(t, m.state)}</span>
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
                    className={styles.btn}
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
          ))
        )}
      </div>

      <aside>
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
            <div className={styles.muted}>
              {t('membersDetailRole', { roleId: selected.roleId, scope: formatScope(t, selected.roleScope) })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailWorktree', { path: selected.worktree?.path ?? t('na') })}
            </div>
            <div className={styles.muted}>
              {t('membersDetailBranch', { branch: selected.worktree?.branch ?? t('na') })}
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

      {renameModal && typeof document !== 'undefined' && document.body
        ? createPortal(renameModal, document.body)
        : renameModal}
      {deleteModal && typeof document !== 'undefined' && document.body
        ? createPortal(deleteModal, document.body)
        : deleteModal}
    </div>
  )
}
