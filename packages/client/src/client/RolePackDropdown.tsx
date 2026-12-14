import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LoadedRolePack } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatScope, useI18n } from './i18n.js'
import styles from './styles.module.css'

export interface RolePackDropdownProps {
  readonly id?: string
  readonly ariaLabel: string
  readonly roles: readonly LoadedRolePack[]
  readonly value: string
  readonly disabled?: boolean
  readonly onChange: (nextKey: string, role: LoadedRolePack) => void
}

interface MenuPlacement {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly maxHeight: number
}

export function RolePackDropdown({
  id,
  ariaLabel,
  roles,
  value,
  disabled = false,
  onChange,
}: RolePackDropdownProps): React.ReactElement {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const selectedRole = useMemo(
    () => roles.find(r => `${r.scope}:${r.id}` === value),
    [roles, value],
  )

  const filteredRoles = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return roles
    return roles.filter(
      r =>
        r.config.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        formatScope(t, r.scope).toLowerCase().includes(q),
    )
  }, [roles, query, t])

  const updatePlacement = () => {
    const btn = triggerRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const viewportH = window.innerHeight || 720
    const viewportW = window.innerWidth || 1280
    const margin = 12
    const spaceBelow = viewportH - rect.bottom - margin
    const spaceAbove = rect.top - margin
    const openUpward = spaceBelow < 210 && spaceAbove > spaceBelow
    const maxHeight = Math.max(120, Math.min(280, (openUpward ? spaceAbove : spaceBelow) - 6))
    const width = Math.min(rect.width || 420, viewportW - margin * 2)
    const left = Math.max(margin, Math.min(rect.left, viewportW - width - margin))
    const top = openUpward
      ? Math.max(margin, rect.top - maxHeight - 4)
      : Math.min(viewportH - maxHeight - margin, rect.bottom + 4)
    setPlacement({ top, left, width, maxHeight })
  }

  useLayoutEffect(() => {
    if (!open) return
    updatePlacement()
  }, [open, filteredRoles.length])

  useEffect(() => {
    if (!open) return
    const onOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onReposition = () => updatePlacement()
    window.addEventListener('mousedown', onOutsideMouseDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      window.removeEventListener('mousedown', onOutsideMouseDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [open])

  const triggerLabel = selectedRole
    ? `[${formatScope(t, selectedRole.scope)}] ${selectedRole.config.name} (${selectedRole.id})`
    : t('membersNoAvailableRoles')

  const menuNode =
    open && placement ? (
      <div
        ref={menuRef}
        className={styles.tbRoleSelectMenu}
        role="listbox"
        aria-label={ariaLabel}
        style={{
          top: placement.top,
          left: placement.left,
          width: placement.width,
          maxHeight: placement.maxHeight,
        }}
      >
        <div className={styles.tbRoleSelectSearchWrap}>
          <input
            type="text"
            className={styles.tbTaskInput}
            style={{ padding: '5px 9px', fontSize: 12 }}
            placeholder={t('rolesSearchPlaceholder')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        <div className={styles.tbRoleSelectList}>
          {filteredRoles.length === 0 ? (
            <div className={styles.muted} style={{ padding: '10px 12px', textAlign: 'center' }}>
              {t('rolesNoMatches')}
            </div>
          ) : (
            filteredRoles.map(r => {
              const key = `${r.scope}:${r.id}`
              const active = key === value
              const fullTitle = `[${formatScope(t, r.scope)}] ${r.config.name} (${r.id})`
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={active}
                  title={fullTitle}
                  className={`${styles.tbRoleSelectOption} ${active ? styles.tbRoleSelectOptionActive : ''}`}
                  onClick={() => {
                    onChange(key, r)
                    setOpen(false)
                    setQuery('')
                  }}
                >
                  <span className={styles.tbRoleSelectOptionMain}>
                    [{formatScope(t, r.scope)}] {r.config.name}
                  </span>
                  <span className={`${styles.mono} ${styles.tbRoleSelectOptionId}`}>{r.id}</span>
                </button>
              )
            })
          )}
        </div>
      </div>
    ) : null

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={triggerLabel}
        disabled={disabled || roles.length === 0}
        className={`${styles.tbRoleSelectTrigger} ${open ? styles.tbRoleSelectTriggerOpen : ''}`}
        onClick={() => {
          if (disabled || roles.length === 0) return
          setQuery('')
          setOpen(prev => !prev)
        }}
      >
        <span className={styles.tbRoleSelectText}>{triggerLabel}</span>
        <span className={styles.tbRoleSelectCaret} aria-hidden="true">
          {open ? '▲' : '▼'}
        </span>
      </button>
      {menuNode && typeof document !== 'undefined' && document.body
        ? createPortal(menuNode, document.body)
        : menuNode}
    </>
  )
}
