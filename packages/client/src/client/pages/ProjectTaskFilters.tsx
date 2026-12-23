import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Member, Task } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID } from '../types.js'
import { useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export const UNASSIGNED_FILTER_VALUE = '__unassigned__' as const

export interface ProjectTaskFilter {
  readonly ownerId: string
  readonly reviewerId: string
  readonly startDate: string
  readonly endDate: string
}

export const EMPTY_PROJECT_TASK_FILTER: ProjectTaskFilter = {
  ownerId: '',
  reviewerId: '',
  startDate: '',
  endDate: '',
}

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function toTaskDateKey(iso: string): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return formatLocalDateKey(parsed)
}

export function matchesProjectTaskFilter(task: Task, filter: ProjectTaskFilter): boolean {
  if (filter.ownerId) {
    if (filter.ownerId === UNASSIGNED_FILTER_VALUE) {
      if (task.ownerMemberId) return false
    } else if (task.ownerMemberId !== filter.ownerId) {
      return false
    }
  }
  if (filter.reviewerId) {
    if (filter.reviewerId === UNASSIGNED_FILTER_VALUE) {
      if (task.reviewerMemberId) return false
    } else if (task.reviewerMemberId !== filter.reviewerId) {
      return false
    }
  }
  if (filter.startDate || filter.endDate) {
    const taskDay = toTaskDateKey(task.createdAt)
    if (!taskDay) return false
    if (filter.startDate && taskDay < filter.startDate) return false
    if (filter.endDate && taskDay > filter.endDate) return false
  }
  return true
}

interface PopoverCoords {
  readonly top: number
  readonly left: number
}

function computeAnchoredCoords(anchor: HTMLElement, width: number, estHeight: number): PopoverCoords {
  const rect = anchor.getBoundingClientRect()
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 720
  const margin = 10
  const left = Math.max(margin, Math.min(rect.right - width, vw - width - margin))
  const openUp = vh - rect.bottom - margin < estHeight && rect.top - margin > vh - rect.bottom - margin
  const top = openUp
    ? Math.max(margin, rect.top - estHeight - 6)
    : Math.min(vh - margin - 60, rect.bottom + 6)
  return { top, left }
}

interface FilterOptionItem {
  readonly value: string
  readonly primary: string
  readonly secondary?: string
}

export interface ProjectTaskFiltersProps {
  readonly teamId: string
  readonly teamName: string
  readonly members: readonly Member[]
  readonly filter: ProjectTaskFilter
  readonly onChange: (next: ProjectTaskFilter) => void
}

export function ProjectTaskFilters({
  teamId,
  teamName,
  members,
  filter,
  onChange,
}: ProjectTaskFiltersProps): React.ReactElement {
  const { t } = useI18n()
  const [openPopover, setOpenPopover] = useState<'criteria' | 'date' | null>(null)
  const [criteriaView, setCriteriaView] = useState<'root' | 'owner' | 'reviewer'>('root')
  const [memberQuery, setMemberQuery] = useState('')
  const [coords, setCoords] = useState<PopoverCoords | null>(null)

  const criteriaBtnRef = useRef<HTMLButtonElement | null>(null)
  const dateBtnRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  const activeCriteriaCount = (filter.ownerId ? 1 : 0) + (filter.reviewerId ? 1 : 0)
  const hasDateFilter = Boolean(filter.startDate || filter.endDate)

  const actorOptions = useMemo<readonly FilterOptionItem[]>(() => {
    const items: FilterOptionItem[] = [
      { value: '', primary: t('tasksFilterAll') },
      { value: HUMAN_ACTOR_ID, primary: '@human', secondary: t('humanMemberLabel') },
      { value: UNASSIGNED_FILTER_VALUE, primary: t('tasksUnassigned') },
    ]
    for (const m of members) {
      items.push({
        value: m.id,
        primary: `@${m.handle}`,
        secondary: m.displayName && m.displayName !== m.handle ? m.displayName : m.roleId,
      })
    }
    return items
  }, [members, t])

  const filteredActorOptions = useMemo(() => {
    const q = memberQuery.trim().toLowerCase()
    if (!q) return actorOptions
    return actorOptions.filter(
      opt =>
        opt.primary.toLowerCase().includes(q) ||
        (opt.secondary && opt.secondary.toLowerCase().includes(q)),
    )
  }, [actorOptions, memberQuery])

  const formatActorValue = (val: string): string => {
    if (!val) return t('tasksFilterAll')
    if (val === UNASSIGNED_FILTER_VALUE) return t('tasksUnassigned')
    if (val === HUMAN_ACTOR_ID) return t('humanMemberLabel')
    const found = members.find(m => m.id === val)
    return found ? `@${found.handle}` : val
  }

  const updateCoords = () => {
    if (!openPopover) return
    const anchor = openPopover === 'criteria' ? criteriaBtnRef.current : dateBtnRef.current
    if (!anchor) return
    const width = openPopover === 'date' ? 286 : 268
    const estHeight = openPopover === 'date' ? 250 : criteriaView === 'root' ? 140 : 280
    setCoords(computeAnchoredCoords(anchor, width, estHeight))
  }

  useLayoutEffect(() => {
    if (!openPopover) return
    updateCoords()
  }, [openPopover, criteriaView])

  useEffect(() => {
    if (!openPopover) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (
        popoverRef.current?.contains(target) ||
        criteriaBtnRef.current?.contains(target) ||
        dateBtnRef.current?.contains(target)
      ) {
        return
      }
      setOpenPopover(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpenPopover(null)
      }
    }
    const onReposition = () => updateCoords()
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [openPopover, criteriaView])

  const toggleCriteria = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (openPopover === 'criteria') {
      setOpenPopover(null)
    } else {
      setCriteriaView('root')
      setMemberQuery('')
      setOpenPopover('criteria')
    }
  }

  const toggleDate = (e: React.MouseEvent) => {
    e.stopPropagation()
    setOpenPopover(prev => (prev === 'date' ? null : 'date'))
  }

  const applyDatePreset = (preset: 'all' | 'today' | '7d' | '30d') => {
    if (preset === 'all') {
      onChange({ ...filter, startDate: '', endDate: '' })
      return
    }
    const now = new Date()
    const end = formatLocalDateKey(now)
    const startObj = new Date(now)
    if (preset === '7d') {
      startObj.setDate(startObj.getDate() - 6)
    } else if (preset === '30d') {
      startObj.setDate(startObj.getDate() - 29)
    }
    onChange({ ...filter, startDate: formatLocalDateKey(startObj), endDate: end })
  }

  const todayKey = formatLocalDateKey(new Date())
  const sevenDaysAgoKey = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 6)
    return formatLocalDateKey(d)
  })()
  const thirtyDaysAgoKey = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 29)
    return formatLocalDateKey(d)
  })()

  const dateButtonText = (() => {
    if (!filter.startDate && !filter.endDate) return t('tasksDateFilterBtn')
    if (filter.startDate && filter.endDate) {
      if (filter.startDate === filter.endDate) return filter.startDate.slice(5)
      return `${filter.startDate.slice(5)} ~ ${filter.endDate.slice(5)}`
    }
    if (filter.startDate) return `${filter.startDate.slice(5)} ~`
    return `~ ${filter.endDate.slice(5)}`
  })()

  const activeFieldValue = criteriaView === 'owner' ? filter.ownerId : filter.reviewerId

  const popoverNode =
    openPopover && coords ? (
      <div
        ref={popoverRef}
        className={`${styles.tbFilterPopover} ${openPopover === 'date' ? styles.tbDatePopover : ''}`}
        role="dialog"
        aria-label={
          openPopover === 'date'
            ? `${teamName} ${t('tasksDateFilterBtn')}`
            : `${teamName} ${t('tasksFilterBtn')}`
        }
        style={{ top: coords.top, left: coords.left }}
        onClick={e => e.stopPropagation()}
      >
        {openPopover === 'criteria' && criteriaView === 'root' && (
          <>
            <div className={styles.tbFilterMenuBody}>
              <button
                type="button"
                className={styles.tbFilterRow}
                onClick={() => {
                  setMemberQuery('')
                  setCriteriaView('owner')
                }}
              >
                <span>{t('tasksFilterOwner')}</span>
                <span className={styles.tbFilterRowVal}>
                  <span>{formatActorValue(filter.ownerId)}</span>
                  <span aria-hidden="true">›</span>
                </span>
              </button>
              <button
                type="button"
                className={styles.tbFilterRow}
                onClick={() => {
                  setMemberQuery('')
                  setCriteriaView('reviewer')
                }}
              >
                <span>{t('tasksFilterReviewer')}</span>
                <span className={styles.tbFilterRowVal}>
                  <span>{formatActorValue(filter.reviewerId)}</span>
                  <span aria-hidden="true">›</span>
                </span>
              </button>
            </div>
            {activeCriteriaCount > 0 && (
              <div className={styles.tbFilterFooter}>
                <button
                  type="button"
                  className={styles.btn}
                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                  onClick={() => onChange({ ...filter, ownerId: '', reviewerId: '' })}
                >
                  {t('tasksFilterReset')}
                </button>
              </div>
            )}
          </>
        )}

        {openPopover === 'criteria' && (criteriaView === 'owner' || criteriaView === 'reviewer') && (
          <>
            <div className={styles.tbFilterBackBar}>
              <button
                type="button"
                className={styles.tbFilterBackBtn}
                onClick={() => {
                  setMemberQuery('')
                  setCriteriaView('root')
                }}
              >
                <span aria-hidden="true">‹</span>
                <span>{t('tasksFilterBack')}</span>
              </button>
              <span className={styles.muted} style={{ fontSize: 12 }}>
                {criteriaView === 'owner' ? t('tasksFilterOwner') : t('tasksFilterReviewer')}
              </span>
            </div>
            <div className={styles.tbFilterSearchRow}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.65 }}>
                <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M11 11L14.2 14.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                type="text"
                className={styles.tbFilterSearchInput}
                aria-label={t('tasksFilterMemberPlaceholder')}
                placeholder={t('tasksFilterMemberPlaceholder')}
                value={memberQuery}
                onChange={e => setMemberQuery(e.target.value)}
                autoFocus
              />
            </div>
            <div className={styles.tbFilterOptionList} role="listbox">
              {filteredActorOptions.length === 0 ? (
                <div className={styles.muted} style={{ padding: '8px 10px', textAlign: 'center' }}>
                  {t('tasksFilterNoMemberMatch')}
                </div>
              ) : (
                filteredActorOptions.map(opt => {
                  const selected = activeFieldValue === opt.value
                  return (
                    <button
                      key={opt.value || '__all__'}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`${styles.tbFilterOption} ${selected ? styles.tbFilterOptionActive : ''}`}
                      onClick={() => {
                        if (criteriaView === 'owner') {
                          onChange({ ...filter, ownerId: opt.value })
                        } else {
                          onChange({ ...filter, reviewerId: opt.value })
                        }
                        setMemberQuery('')
                        setCriteriaView('root')
                      }}
                    >
                      <span className={styles.tbFilterOptionMain}>
                        <span className={styles.tbFilterOptionPrimary}>{opt.primary}</span>
                        {opt.secondary && <span className={styles.tbFilterOptionSub}>{opt.secondary}</span>}
                      </span>
                      {selected && <span aria-hidden="true" style={{ fontSize: 12 }}>✓</span>}
                    </button>
                  )
                })
              )}
            </div>
          </>
        )}

        {openPopover === 'date' && (
          <>
            <div className={styles.tbFilterBackBar}>
              <strong style={{ fontSize: 12.5 }}>{t('tasksDateRangeHeading')}</strong>
              {hasDateFilter && (
                <button
                  type="button"
                  className={styles.tbFilterBackBtn}
                  onClick={() => onChange({ ...filter, startDate: '', endDate: '' })}
                >
                  {t('tasksDateClear')}
                </button>
              )}
            </div>
            <div className={styles.tbDatePresetRow}>
              <button
                type="button"
                className={`${styles.tbDatePresetBtn} ${!hasDateFilter ? styles.tbDatePresetBtnActive : ''}`}
                onClick={() => applyDatePreset('all')}
              >
                {t('tasksDatePresetAll')}
              </button>
              <button
                type="button"
                className={`${styles.tbDatePresetBtn} ${
                  filter.startDate === todayKey && filter.endDate === todayKey ? styles.tbDatePresetBtnActive : ''
                }`}
                onClick={() => applyDatePreset('today')}
              >
                {t('tasksDatePresetToday')}
              </button>
              <button
                type="button"
                className={`${styles.tbDatePresetBtn} ${
                  filter.startDate === sevenDaysAgoKey && filter.endDate === todayKey ? styles.tbDatePresetBtnActive : ''
                }`}
                onClick={() => applyDatePreset('7d')}
              >
                {t('tasksDatePreset7d')}
              </button>
              <button
                type="button"
                className={`${styles.tbDatePresetBtn} ${
                  filter.startDate === thirtyDaysAgoKey && filter.endDate === todayKey ? styles.tbDatePresetBtnActive : ''
                }`}
                onClick={() => applyDatePreset('30d')}
              >
                {t('tasksDatePreset30d')}
              </button>
            </div>
            <div className={styles.tbDateRangeFields}>
              <label className={styles.tbDateRangeField}>
                <span className={styles.muted} style={{ fontSize: 11.5 }}>{t('tasksDateStartLabel')}</span>
                <input
                  type="date"
                  aria-label={`${teamName} ${t('tasksDateStartLabel')}`}
                  className={styles.tbTaskInput}
                  style={{ padding: '5px 8px', fontSize: 12 }}
                  value={filter.startDate}
                  max={filter.endDate || undefined}
                  onChange={e => onChange({ ...filter, startDate: e.target.value })}
                />
              </label>
              <label className={styles.tbDateRangeField}>
                <span className={styles.muted} style={{ fontSize: 11.5 }}>{t('tasksDateEndLabel')}</span>
                <input
                  type="date"
                  aria-label={`${teamName} ${t('tasksDateEndLabel')}`}
                  className={styles.tbTaskInput}
                  style={{ padding: '5px 8px', fontSize: 12 }}
                  value={filter.endDate}
                  min={filter.startDate || undefined}
                  onChange={e => onChange({ ...filter, endDate: e.target.value })}
                />
              </label>
            </div>
            <div className={styles.tbFilterFooter}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                style={{ padding: '3px 10px', fontSize: 11.5 }}
                onClick={() => setOpenPopover(null)}
              >
                {t('tasksDateDone')}
              </button>
            </div>
          </>
        )}
      </div>
    ) : null

  return (
    <div
      className={styles.row}
      style={{ gap: 6 }}
      data-tb-project-filters={teamId}
      onClick={e => e.stopPropagation()}
    >
      <button
        ref={criteriaBtnRef}
        type="button"
        className={`${styles.tbFilterBtn} ${activeCriteriaCount > 0 ? styles.tbFilterBtnActive : ''}`}
        aria-expanded={openPopover === 'criteria'}
        aria-haspopup="dialog"
        onClick={toggleCriteria}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 4h12M4.5 8h7M6.5 12h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span>
          {t('tasksFilterBtn')}
          {activeCriteriaCount > 0 ? ` (${activeCriteriaCount})` : ''}
        </span>
      </button>

      <button
        ref={dateBtnRef}
        type="button"
        className={`${styles.tbFilterBtn} ${hasDateFilter ? styles.tbFilterBtnActive : ''}`}
        aria-expanded={openPopover === 'date'}
        aria-haspopup="dialog"
        onClick={toggleDate}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="3" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
          <path d="M5 1.8v2.4M11 1.8v2.4M2 6.5h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span>{dateButtonText}</span>
      </button>

      {popoverNode && typeof document !== 'undefined' && document.body
        ? createPortal(popoverNode, document.body)
        : popoverNode}
    </div>
  )
}
