import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  RuntimeKind,
  RuntimeModelInfo,
  RuntimeModelsEntry,
  RuntimeReasoningEffortOption,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { formatReasoningEffort, formatRuntime, useI18n } from './i18n.js'
import type { TeamBuddyClientApi } from './types.js'
import styles from './styles.module.css'

export const DEFAULT_REASONING_EFFORT_OPTIONS: readonly RuntimeReasoningEffortOption[] = [
  { id: 'low' },
  { id: 'medium' },
  { id: 'high' },
  { id: 'xhigh' },
]

export interface ModelOverrideDropdownProps {
  readonly id?: string
  readonly ariaLabel: string
  readonly runtime: RuntimeKind
  readonly roleDefaultModel?: string
  readonly value: string
  readonly disabled?: boolean
  readonly api: TeamBuddyClientApi
  readonly onChange: (nextModel: string) => void
  readonly onSelectedModelInfoChange?: (model: RuntimeModelInfo | undefined, models: readonly RuntimeModelInfo[]) => void
}

interface MenuPlacement {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly maxHeight: number
}

export function ModelOverrideDropdown({
  id,
  ariaLabel,
  runtime,
  roleDefaultModel,
  value,
  disabled = false,
  api,
  onChange,
  onSelectedModelInfoChange,
}: ModelOverrideDropdownProps): React.ReactElement {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const [entryByRuntime, setEntryByRuntime] = useState<Partial<Record<RuntimeKind, RuntimeModelsEntry>>>({})
  const [loading, setLoading] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const fetchModels = useCallback(
    async (targetRuntime: RuntimeKind, refresh: boolean) => {
      if (typeof api.listRuntimeModels !== 'function') return
      setLoading(true)
      try {
        const snapshot = await api.listRuntimeModels({ runtime: targetRuntime, refresh })
        const nextEntry = snapshot?.[targetRuntime]
        if (nextEntry) {
          setEntryByRuntime(prev => ({ ...prev, [targetRuntime]: nextEntry }))
        }
      } catch (err) {
        setEntryByRuntime(prev => ({
          ...prev,
          [targetRuntime]: {
            runtime: targetRuntime,
            models: prev[targetRuntime]?.models ?? [],
            fetchedAt: new Date().toISOString(),
            error: err instanceof Error ? err.message : String(err),
          },
        }))
      } finally {
        setLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    if (typeof api.listRuntimeModels !== 'function') return
    if (entryByRuntime[runtime]?.fetchedAt) return
    void fetchModels(runtime, false)
  }, [api, entryByRuntime, fetchModels, runtime])

  const currentEntry = entryByRuntime[runtime]
  const models: readonly RuntimeModelInfo[] = currentEntry?.models ?? []

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return models
    return models.filter(
      m =>
        m.id.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        (m.provider && m.provider.toLowerCase().includes(q)) ||
        (m.description && m.description.toLowerCase().includes(q)),
    )
  }, [models, query])

  const trimmedQuery = query.trim()
  const hasExactMatch = useMemo(
    () => Boolean(trimmedQuery) && models.some(m => m.id.toLowerCase() === trimmedQuery.toLowerCase()),
    [models, trimmedQuery],
  )

  const selectedModel = useMemo(() => {
    const matchById = (needle: string): RuntimeModelInfo | undefined => {
      const trimmed = needle.trim()
      if (!trimmed) return undefined
      return models.find(
        m =>
          m.id === trimmed ||
          m.modelId === trimmed ||
          (m.reasoningVariantIds ? Object.values(m.reasoningVariantIds).includes(trimmed) : false),
      )
    }
    return value ? matchById(value) : undefined
  }, [models, value])

  const effectiveModelInfo = useMemo(() => {
    if (value.trim()) return selectedModel
    if (roleDefaultModel?.trim()) {
      const needle = roleDefaultModel.trim()
      const roleMatch = models.find(
        m =>
          m.id === needle ||
          m.modelId === needle ||
          (m.reasoningVariantIds ? Object.values(m.reasoningVariantIds).includes(needle) : false),
      )
      if (roleMatch) return roleMatch
    }
    return models.find(m => m.isDefault)
  }, [models, roleDefaultModel, selectedModel, value])

  useEffect(() => {
    onSelectedModelInfoChange?.(effectiveModelInfo, models)
  }, [effectiveModelInfo, models, onSelectedModelInfoChange])

  const defaultOptionLabel = roleDefaultModel?.trim()
    ? t('memberModelOverrideRoleDefault', { model: roleDefaultModel.trim() })
    : t('memberModelOverridePlaceholder')

  const triggerLabel = !value.trim()
    ? defaultOptionLabel
    : selectedModel
      ? selectedModel.label !== selectedModel.id
        ? `${selectedModel.label} (${selectedModel.id})`
        : selectedModel.id
      : value.trim()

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
    const maxHeight = Math.max(140, Math.min(300, (openUpward ? spaceAbove : spaceBelow) - 6))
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
  }, [open, filteredModels.length, loading, currentEntry?.error])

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

  const selectValue = (next: string) => {
    onChange(next)
    setOpen(false)
    setQuery('')
  }

  const runtimeLabel = formatRuntime(t, runtime)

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
        <div className={styles.tbRoleSelectSearchWrap} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="text"
            aria-label={t('memberModelSearchPlaceholder')}
            className={styles.tbTaskInput}
            style={{ padding: '5px 9px', fontSize: 12, flex: 1 }}
            placeholder={t('memberModelSearchPlaceholder')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (trimmedQuery) {
                  const exact = models.find(m => m.id.toLowerCase() === trimmedQuery.toLowerCase())
                  selectValue(exact ? exact.id : trimmedQuery)
                }
              }
            }}
            autoFocus
          />
          {typeof api.listRuntimeModels === 'function' && (
            <button
              type="button"
              className={styles.btn}
              style={{ flex: 'none', padding: '4px 8px' }}
              disabled={loading}
              onClick={() => void fetchModels(runtime, true)}
            >
              {loading ? t('memberModelRefreshingBtn') : t('memberModelRefreshBtn')}
            </button>
          )}
        </div>
        <div className={styles.tbRoleSelectList}>
          {!trimmedQuery && (
            <button
              type="button"
              role="option"
              aria-selected={!value.trim()}
              title={defaultOptionLabel}
              className={`${styles.tbRoleSelectOption} ${!value.trim() ? styles.tbRoleSelectOptionActive : ''}`}
              onClick={() => selectValue('')}
            >
              <span className={styles.tbRoleSelectOptionMain}>{defaultOptionLabel}</span>
            </button>
          )}

          {loading && models.length === 0 && (
            <div className={styles.muted} style={{ padding: '8px 10px', textAlign: 'center' }}>
              {t('memberModelLoading', { runtime: runtimeLabel })}
            </div>
          )}

          {!loading && currentEntry?.error && (
            <div
              className={styles.muted}
              style={{
                padding: '6px 10px',
                color: 'var(--dsw-alias-state-warn-primary, #9a6700)',
              }}
            >
              {t('memberModelFetchError', { runtime: runtimeLabel, error: currentEntry.error })}
            </div>
          )}

          {filteredModels.map(m => {
            const active = value === m.id
            const titleText = m.description ? `${m.label} (${m.id}) — ${m.description}` : `${m.label} (${m.id})`
            return (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={active}
                title={titleText}
                className={`${styles.tbRoleSelectOption} ${active ? styles.tbRoleSelectOptionActive : ''}`}
                onClick={() => selectValue(m.id)}
              >
                <span className={styles.tbRoleSelectOptionMain}>
                  {m.label}
                  {m.isDefault && (
                    <span className={styles.badge} style={{ marginLeft: 6 }}>
                      {t('memberModelDefaultBadge')}
                    </span>
                  )}
                </span>
                <span className={`${styles.mono} ${styles.tbRoleSelectOptionId}`}>{m.id}</span>
              </button>
            )
          })}

          {!loading && models.length === 0 && !currentEntry?.error && !trimmedQuery && (
            <div className={styles.muted} style={{ padding: '8px 10px', textAlign: 'center' }}>
              {t('memberModelEmpty', { runtime: runtimeLabel })}
            </div>
          )}

          {trimmedQuery && !hasExactMatch && (
            <button
              type="button"
              role="option"
              aria-selected={value === trimmedQuery}
              className={`${styles.tbRoleSelectOption} ${value === trimmedQuery ? styles.tbRoleSelectOptionActive : ''}`}
              onClick={() => selectValue(trimmedQuery)}
            >
              <span className={styles.tbRoleSelectOptionMain}>
                {t('memberModelUseCustom', { model: trimmedQuery })}
              </span>
            </button>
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
        disabled={disabled}
        className={`${styles.tbRoleSelectTrigger} ${open ? styles.tbRoleSelectTriggerOpen : ''}`}
        onClick={() => {
          if (disabled) return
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

export interface ReasoningEffortSelectProps {
  readonly id?: string
  readonly ariaLabel: string
  readonly className?: string
  readonly selectedModel?: RuntimeModelInfo
  readonly value: string
  readonly disabled?: boolean
  readonly onChange: (nextEffort: string) => void
}

export function ReasoningEffortSelect({
  id,
  ariaLabel,
  className,
  selectedModel,
  value,
  disabled = false,
  onChange,
}: ReasoningEffortSelectProps): React.ReactElement {
  const { t } = useI18n()
  const options: readonly RuntimeReasoningEffortOption[] =
    selectedModel?.supportedReasoningEfforts && selectedModel.supportedReasoningEfforts.length > 0
      ? selectedModel.supportedReasoningEfforts
      : DEFAULT_REASONING_EFFORT_OPTIONS

  const defaultLabel = selectedModel?.defaultReasoningEffort
    ? t('memberReasoningEffortDefaultWithVal', {
        effort: formatReasoningEffort(t, selectedModel.defaultReasoningEffort),
      })
    : t('memberReasoningEffortDefault')

  return (
    <select
      id={id}
      aria-label={ariaLabel}
      className={className ?? styles.select}
      value={value}
      disabled={disabled}
      onChange={e => onChange(e.target.value)}
    >
      <option value="">{defaultLabel}</option>
      {options.map(opt => (
        <option key={opt.id} value={opt.id} title={opt.description}>
          {formatReasoningEffort(t, opt.id, opt.label)}
        </option>
      ))}
    </select>
  )
}
