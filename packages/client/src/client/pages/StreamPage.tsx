import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Member, Message, Run, RunEvent, Task, TeamSnapshot, Thread } from '@magic-agents/dsh-team-craft/shared'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID, type TeamCraftClientApi } from '../types.js'
import { formatMemberState, formatRunStatus, formatRuntime, formatTaskStatus, useI18n } from '../i18n.js'
import { MemberAvatar, resolveMemberAvatarId } from '../MemberAvatar.js'
import { buildMemberColorIndexMap } from '../member-colors.js'
import styles from '../styles.module.css'

export interface StreamPageProps {
  readonly snapshot: TeamSnapshot
  readonly activeThreadId?: string
  readonly rightSidebarOpen?: boolean
  /** True when mounted inside DSH's native ConversationHeader (which already renders title + native Right Sidebar button). */
  readonly hideHeader?: boolean
  readonly api: TeamCraftClientApi
  readonly onToggleRightSidebar?: (teamId: string) => void
  readonly onRefresh: () => Promise<void>
}

interface MentionCandidate {
  readonly handle: string
  readonly label: string
  readonly meta: string
  readonly isHuman?: boolean
}

function RightSidebarIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 17,
      height: 17,
      viewBox: '0 0 20 20',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    React.createElement('rect', { x: 2.5, y: 3.5, width: 15, height: 13, rx: 2.2 }),
    React.createElement('path', { d: 'M12.5 3.5v13' }),
  )
}

function findActiveMention(text: string, caret: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = /(?:^|[\s(（【\[])@([^\s@]*)$/.exec(before)
  if (!match) return null
  const query = match[1] ?? ''
  const atIndex = before.lastIndexOf('@')
  if (atIndex < 0) return null
  return { start: atIndex, end: caret, query }
}

function sortThreads(threads: readonly Thread[]): Thread[] {
  return [...threads].sort((a, b) => {
    if (a.kind === 'main' && b.kind !== 'main') return -1
    if (b.kind === 'main' && a.kind !== 'main') return 1
    return a.createdAt.localeCompare(b.createdAt)
  })
}

const HUMAN_MENTION_HANDLES = new Set(['human', 'user', '用户'])

const MEMBER_TONE_CLASSES: readonly string[] = [
  styles.convMemberTone0 ?? '',
  styles.convMemberTone1 ?? '',
  styles.convMemberTone2 ?? '',
  styles.convMemberTone3 ?? '',
  styles.convMemberTone4 ?? '',
  styles.convMemberTone5 ?? '',
  styles.convMemberTone6 ?? '',
]

function renderMessageBodyWithMentions(
  body: string,
  memberColorByHandle: ReadonlyMap<string, number>,
): React.ReactNode {
  if (!body || !body.includes('@')) return body
  const pattern = /(^|[\s(（[【「『《,，:：;；、/\-—*`~'"_>])@([A-Za-z0-9\u4e00-\u9fa5](?:[A-Za-z0-9_\-\u4e00-\u9fa5]*[A-Za-z0-9\u4e00-\u9fa5])?)/g
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let keyIdx = 0

  while ((match = pattern.exec(body)) !== null) {
    const prefix = match[1] ?? ''
    const handle = match[2] ?? ''
    const lower = handle.toLowerCase()
    const isHumanToken = HUMAN_MENTION_HANDLES.has(lower)
    const memberToneIdx = memberColorByHandle.get(lower)
    const isAllToken = lower === 'all'
    if (!isHumanToken && memberToneIdx === undefined && !isAllToken) {
      continue
    }

    const tokenStart = match.index + prefix.length
    if (tokenStart > lastIndex) {
      nodes.push(body.slice(lastIndex, tokenStart))
    }
    const toneClass = isHumanToken
      ? styles.convMentionTokenHuman
      : memberToneIdx !== undefined
        ? MEMBER_TONE_CLASSES[memberToneIdx]
        : styles.convMentionTokenAll
    const colorAttr = isHumanToken ? 'human' : memberToneIdx !== undefined ? String(memberToneIdx) : 'all'
    nodes.push(
      <strong
        key={`m-${keyIdx++}`}
        className={`${styles.convMentionToken} ${toneClass}`}
        data-mention-handle={lower}
        data-mention-color={colorAttr}
      >
        @{handle}
      </strong>,
    )
    lastIndex = tokenStart + 1 + handle.length
  }

  if (nodes.length === 0) return body
  if (lastIndex < body.length) {
    nodes.push(body.slice(lastIndex))
  }
  return nodes
}

const LEGACY_TASK_ID_RE = /(?:on task |Task "[^"]+" \()`(task-[a-z0-9-]+)`/i

export function findConfirmTaskForMessage(msg: Message, tasks: readonly Task[]): Task | undefined {
  if (msg.taskId) {
    const exact = tasks.find(
      task => task.id === msg.taskId && (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID),
    )
    if (exact) return exact
  }
  const legacyMatch = LEGACY_TASK_ID_RE.exec(msg.body)
  if (legacyMatch?.[1]) {
    const byBodyId = tasks.find(
      task => task.id === legacyMatch[1] && (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID),
    )
    if (byBodyId) return byBodyId
  }
  const normalizedBody = msg.body.trim()
  return tasks.find(
    task =>
      task.reviewerMemberId === HUMAN_ACTOR_ID &&
      normalizedBody.length > 0 &&
      task.description.trim() === normalizedBody,
  )
}

export function StreamPage({
  snapshot,
  activeThreadId: controlledThreadId,
  rightSidebarOpen = false,
  hideHeader = false,
  api,
  onToggleRightSidebar,
  onRefresh,
}: StreamPageProps): React.ReactElement {
  const { t, lang } = useI18n()
  const sortedThreads = useMemo(() => sortThreads(snapshot.threads), [snapshot.threads])
  const mainThread = sortedThreads.find(th => th.kind === 'main') ?? sortedThreads[0]

  const activeThreadId =
    (controlledThreadId && sortedThreads.some(th => th.id === controlledThreadId)
      ? controlledThreadId
      : mainThread?.id) ?? ''
  const activeThread = sortedThreads.find(th => th.id === activeThreadId) ?? mainThread

  const [body, setBody] = useState('')
  const [caret, setCaret] = useState(0)
  const [highlightIdx, setHighlightIdx] = useState(0)
  const [steer, setSteer] = useState(false)
  const [sending, setSending] = useState(false)
  const [convertingMsgId, setConvertingMsgId] = useState<string | null>(null)
  const [memberControlBusy, setMemberControlBusy] = useState(false)
  const [memberDockExpanded, setMemberDockExpanded] = useState(false)
  const [memberDockTab, setMemberDockTab] = useState<'queue' | 'tasks'>('queue')
  const [expandedRunIds, setExpandedRunIds] = useState<ReadonlySet<string>>(() => new Set())
  const [runEventsByRunId, setRunEventsByRunId] = useState<Readonly<Record<string, readonly RunEvent[]>>>({})
  const [loadingRunEventsId, setLoadingRunEventsId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const timelineEndRef = useRef<HTMLDivElement>(null)

  const threadMessages = snapshot.messages.filter(m => m.threadId === activeThreadId)
  const messageById = useMemo(() => new Map(snapshot.messages.map(m => [m.id, m])), [snapshot.messages])
  const memberById = new Map(snapshot.members.map(m => [m.id, m]))
  const memberColorByHandle = useMemo(() => buildMemberColorIndexMap(snapshot.members), [snapshot.members])
  const activeMembers = snapshot.members.filter(m => m.state !== 'archived')
  const isMainThread = activeThread?.kind === 'main'
  const dmMember = useMemo(() => {
    if (activeThread?.kind !== 'dm') return undefined
    const byDm = snapshot.members.find(m => m.dmThreadId === activeThread.id)
    if (byDm) return byDm
    if (!activeThread.participants.includes(HUMAN_ACTOR_ID)) return undefined
    return (
      snapshot.members.find(m => m.handle.toLowerCase() === activeThread.title.toLowerCase()) ??
      snapshot.members.find(m => activeThread.participants.includes(m.id))
    )
  }, [activeThread, snapshot.members])
  const dmTargetLabel = dmMember
    ? dmMember.displayName && dmMember.displayName !== dmMember.handle
      ? `${dmMember.handle} (${dmMember.displayName})`
      : dmMember.handle
    : activeThread?.title ?? ''

  const memberTasks = useMemo(
    () => (dmMember ? snapshot.tasks.filter(task => task.ownerMemberId === dmMember.id) : []),
    [dmMember, snapshot.tasks],
  )
  const memberRuns = useMemo(
    () => (dmMember ? snapshot.runs.filter(run => run.memberId === dmMember.id) : []),
    [dmMember, snapshot.runs],
  )
  const dmPendingBuckets = dmMember?.pendingBuckets ?? []
  const dmPendingCount = dmMember?.pendingQueueCount ?? dmPendingBuckets.length

  useEffect(() => {
    setMemberDockExpanded(false)
    setMemberDockTab(dmPendingCount > 0 ? 'queue' : 'tasks')
  }, [activeThreadId])

  type TimelineEntry =
    | { readonly kind: 'message'; readonly at: string; readonly msg: Message }
    | { readonly kind: 'run'; readonly at: string; readonly run: Run }

  const timelineEntries = useMemo<readonly TimelineEntry[]>(() => {
    const entries: TimelineEntry[] = threadMessages.map(msg => ({
      kind: 'message',
      at: msg.createdAt,
      msg,
    }))
    if (dmMember) {
      for (const run of memberRuns) {
        entries.push({ kind: 'run', at: run.startedAt, run })
      }
      entries.sort((a, b) => a.at.localeCompare(b.at))
    }
    return entries
  }, [threadMessages, dmMember, memberRuns])

  const toggleRunSteps = async (runId: string) => {
    if (expandedRunIds.has(runId)) {
      setExpandedRunIds(prev => {
        const next = new Set(prev)
        next.delete(runId)
        return next
      })
      return
    }
    setExpandedRunIds(prev => new Set(prev).add(runId))
    if (runEventsByRunId[runId]) return
    setLoadingRunEventsId(runId)
    try {
      const list = await api.listRunEvents(runId)
      setRunEventsByRunId(prev => ({ ...prev, [runId]: list }))
    } catch {
      setRunEventsByRunId(prev => ({ ...prev, [runId]: [] }))
    } finally {
      setLoadingRunEventsId(cur => (cur === runId ? null : cur))
    }
  }

  const pendingConfirmTasks = snapshot.tasks.filter(
    task =>
      task.status === 'review' &&
      (!task.reviewerMemberId || task.reviewerMemberId === HUMAN_ACTOR_ID) &&
      (isMainThread || task.threadId === activeThreadId),
  )

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    if (!isMainThread) return []
    const list: MentionCandidate[] = activeMembers.map(m => ({
      handle: m.handle,
      label: `@${m.handle}`,
      meta: `${formatRuntime(t, m.runtime)} · ${formatMemberState(t, m.state)}`,
    }))
    list.push({
      handle: lang === 'zh' ? '用户' : 'user',
      label: lang === 'zh' ? '@用户' : '@user',
      meta: t('humanMemberLabel'),
      isHuman: true,
    })
    return list
  }, [isMainThread, activeMembers, lang, t])

  const activeMention = isMainThread ? findActiveMention(body, caret) : null
  const filteredMentions = useMemo(() => {
    if (!activeMention) return []
    const q = activeMention.query.toLowerCase()
    return mentionCandidates.filter(
      c => c.handle.toLowerCase().includes(q) || c.meta.toLowerCase().includes(q),
    )
  }, [activeMention, mentionCandidates])

  useEffect(() => {
    setHighlightIdx(0)
  }, [activeMention?.query])

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView?.({ block: 'end' })
  }, [timelineEntries.length, activeThreadId])

  const insertMention = (handle: string) => {
    if (activeMention) {
      const before = body.slice(0, activeMention.start)
      const after = body.slice(activeMention.end)
      const inserted = `@${handle} `
      const next = `${before}${inserted}${after}`
      const nextCaret = before.length + inserted.length
      setBody(next)
      setCaret(nextCaret)
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret)
      })
      return
    }
    const prefix = body.length > 0 && !/\s$/.test(body) ? `${body} ` : body
    const next = `${prefix}@${handle} `
    setBody(next)
    setCaret(next.length)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(next.length, next.length)
    })
  }

  const submitMessage = async () => {
    if (!body.trim() || !activeThreadId || sending) return
    setSending(true)
    setError(null)
    try {
      await api.postMessage({
        teamId: snapshot.team.id,
        threadId: activeThreadId,
        body: body.trim(),
        steer,
      })
      setBody('')
      setCaret(0)
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (filteredMentions.length > 0 && activeMention) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightIdx(idx => (idx + 1) % filteredMentions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightIdx(idx => (idx - 1 + filteredMentions.length) % filteredMentions.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const picked = filteredMentions[highlightIdx] ?? filteredMentions[0]
        if (picked) insertMention(picked.handle)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setCaret(0)
        return
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submitMessage()
    }
  }

  return (
    <div className={`${styles.convShell} ${hideHeader ? styles.convShellNoHeader : ''}`}>
      {!hideHeader && (
        <header className={styles.convHeader} data-tc-conv-header="">
          <div className={styles.row}>
            <h3 className={styles.convTitle}>
              {activeThread?.kind === 'main'
                ? `# ${t('sidebarMainChat')}`
                : activeThread?.kind === 'dm'
                  ? `@${activeThread.title}`
                  : `💬 ${activeThread?.title ?? ''}`}
            </h3>
            <span className={styles.badge}>{snapshot.team.name}</span>
          </div>

          <div className={styles.row}>
            <button
              type="button"
              className={`${styles.rightbarToggleBtn} ${rightSidebarOpen ? styles.rightbarToggleBtnActive : ''}`}
              title={t('toggleRightSidebarBtn')}
              aria-label={t('toggleRightSidebarBtn')}
              aria-pressed={rightSidebarOpen}
              onClick={() => onToggleRightSidebar?.(snapshot.team.id)}
            >
              <RightSidebarIcon />
            </button>
          </div>
        </header>
      )}

      <div className={styles.convTimeline}>
        <div className={styles.convColumn}>
          {pendingConfirmTasks.length > 0 && (
            <div className={styles.card} style={{ borderColor: 'var(--dsw-alias-state-warn-primary, #9a6700)' }}>
              <div className={styles.row} style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <strong>
                  {t('taskNeedsHumanConfirm')} ({pendingConfirmTasks.length})
                </strong>
              </div>
              {pendingConfirmTasks.map(task => (
                <div
                  key={task.id}
                  className={styles.row}
                  style={{
                    justifyContent: 'space-between',
                    padding: '6px 0',
                    borderTop: '1px solid var(--dsw-alias-border-l2, #eaeef2)',
                  }}
                >
                  <div>
                    <strong>{task.title}</strong>
                    {task.description && <div className={styles.muted}>{task.description}</div>}
                  </div>
                  <div className={styles.row}>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      onClick={async () => {
                        await api.reviewTask({
                          teamId: snapshot.team.id,
                          taskId: task.id,
                          approved: true,
                          note: t('tasksApprovedNote'),
                        })
                        await onRefresh()
                      }}
                    >
                      {t('tasksApprove')}
                    </button>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={async () => {
                        await api.reviewTask({
                          teamId: snapshot.team.id,
                          taskId: task.id,
                          approved: false,
                          note: t('tasksChangesRequestedNote'),
                        })
                        await onRefresh()
                      }}
                    >
                      {t('tasksRequestChanges')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {dmMember &&
            (dmMember.state === 'paused' ||
              dmMember.state === 'error' ||
              dmPendingCount > 0 ||
              memberTasks.length > 0 ||
              Boolean(dmMember.waitingDirLockBy)) && (() => {
              const isWarn = dmMember.state === 'paused' || dmMember.state === 'error' || dmPendingCount > 0
              const hasExpandable = dmPendingCount > 0 || memberTasks.length > 0
              const effectiveTab: 'queue' | 'tasks' =
                memberDockTab === 'queue' && dmPendingCount > 0
                  ? 'queue'
                  : memberDockTab === 'tasks' && memberTasks.length > 0
                    ? 'tasks'
                    : dmPendingCount > 0
                      ? 'queue'
                      : 'tasks'

              return (
                <div
                  className={`${styles.convMemberDock} ${isWarn ? styles.convMemberDockWarn : ''}`}
                  data-member-dock={dmMember.handle}
                  data-member-status-banner={isWarn ? dmMember.handle : undefined}
                >
                  <div className={styles.convMemberDockBar}>
                    <div className={styles.convMemberDockSummary}>
                      <span
                        className={`${styles.badge} ${
                          dmMember.state === 'paused' || dmMember.state === 'error' ? styles.badgeWarn : ''
                        }`}
                      >
                        {formatMemberState(t, dmMember.state)}
                      </span>
                      {dmMember.waitingDirLockBy && (
                        <span className={`${styles.badge} ${styles.badgeWarn}`}>
                          {t('membersWaitingDirLock', { holders: dmMember.waitingDirLockBy })}
                        </span>
                      )}
                      {dmPendingCount > 0 && (
                        <button
                          type="button"
                          className={`${styles.convMemberDockPillBtn} ${
                            memberDockExpanded && effectiveTab === 'queue' ? styles.convMemberDockPillBtnActive : ''
                          }`}
                          onClick={() => {
                            if (memberDockExpanded && effectiveTab === 'queue') {
                              setMemberDockExpanded(false)
                            } else {
                              setMemberDockTab('queue')
                              setMemberDockExpanded(true)
                            }
                          }}
                        >
                          {t('memberBannerQueueSummary', { count: dmPendingCount })}
                        </button>
                      )}
                      {memberTasks.length > 0 && (
                        <button
                          type="button"
                          className={`${styles.convMemberDockPillBtn} ${
                            memberDockExpanded && effectiveTab === 'tasks' ? styles.convMemberDockPillBtnActive : ''
                          }`}
                          onClick={() => {
                            if (memberDockExpanded && effectiveTab === 'tasks') {
                              setMemberDockExpanded(false)
                            } else {
                              setMemberDockTab('tasks')
                              setMemberDockExpanded(true)
                            }
                          }}
                        >
                          {t('memberBannerTasksSummary', { count: memberTasks.length })}
                        </button>
                      )}
                    </div>
                    <div className={styles.row} style={{ gap: 6 }}>
                      {dmPendingCount > 0 && api.clearMemberQueue && (
                        <button
                          type="button"
                          className={styles.btn}
                          disabled={memberControlBusy}
                          onClick={async () => {
                            setMemberControlBusy(true)
                            setError(null)
                            try {
                              await api.clearMemberQueue!({ teamId: snapshot.team.id, memberId: dmMember.id })
                              await onRefresh()
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err))
                            } finally {
                              setMemberControlBusy(false)
                            }
                          }}
                        >
                          {t('membersClearQueueBtn', { count: dmPendingCount })}
                        </button>
                      )}
                      {(dmMember.state === 'paused' || dmMember.state === 'error') && (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnPrimary}`}
                          disabled={memberControlBusy}
                          onClick={async () => {
                            setMemberControlBusy(true)
                            setError(null)
                            try {
                              await api.setMemberState({
                                teamId: snapshot.team.id,
                                memberId: dmMember.id,
                                state: 'idle',
                              })
                              await onRefresh()
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err))
                            } finally {
                              setMemberControlBusy(false)
                            }
                          }}
                        >
                          {t('membersResume')}
                        </button>
                      )}
                      {hasExpandable && (
                        <button
                          type="button"
                          className={styles.btn}
                          aria-expanded={memberDockExpanded}
                          onClick={() => setMemberDockExpanded(prev => !prev)}
                        >
                          {memberDockExpanded ? `${t('memberBannerCollapse')} ▴` : `${t('memberBannerExpand')} ▾`}
                        </button>
                      )}
                    </div>
                  </div>

                  {dmMember.lastError && (
                    <div className={styles.convMemberDockReason}>
                      {t('memberDmPausedReason', { reason: dmMember.lastError })}
                    </div>
                  )}

                  {memberDockExpanded && hasExpandable && (
                    <div className={styles.convMemberDockBody}>
                      {dmPendingCount > 0 && memberTasks.length > 0 && (
                        <div className={styles.convMemberDockTabs}>
                          <button
                            type="button"
                            className={`${styles.convMemberDockPillBtn} ${
                              effectiveTab === 'queue' ? styles.convMemberDockPillBtnActive : ''
                            }`}
                            onClick={() => setMemberDockTab('queue')}
                          >
                            {t('memberBannerTabQueue', { count: dmPendingCount })}
                          </button>
                          <button
                            type="button"
                            className={`${styles.convMemberDockPillBtn} ${
                              effectiveTab === 'tasks' ? styles.convMemberDockPillBtnActive : ''
                            }`}
                            onClick={() => setMemberDockTab('tasks')}
                          >
                            {t('memberBannerTabTasks', { count: memberTasks.length })}
                          </button>
                        </div>
                      )}

                      {effectiveTab === 'queue' ? (
                        dmPendingBuckets.length === 0 ? (
                          <div className={styles.muted}>{t('queueModalEmpty')}</div>
                        ) : (
                          dmPendingBuckets.map(bucket => {
                            const linkedTask = bucket.taskId
                              ? snapshot.tasks.find(tk => tk.id === bucket.taskId)
                              : undefined
                            return (
                              <div key={bucket.queueId} className={styles.tcQueueBucketCard}>
                                <div className={styles.row} style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                                  <div className={styles.row} style={{ gap: 6, flexWrap: 'wrap' }}>
                                    <span
                                      className={`${styles.badge} ${
                                        bucket.priority === 0
                                          ? styles.tcQueueP0
                                          : bucket.priority === 1
                                            ? styles.tcQueueP1
                                            : styles.tcQueueP2
                                      }`}
                                    >
                                      {bucket.priorityLabel}
                                    </span>
                                    <span className={styles.muted}>
                                      {t('queueBucketFrom', { from: bucket.fromHandles.map(h => `@${h}`).join(', ') })}
                                    </span>
                                    <span className={styles.badge}>
                                      {t('queueBucketMsgs', { count: bucket.messageCount })}
                                    </span>
                                  </div>
                                  <span className={styles.muted} style={{ fontSize: 11 }}>
                                    {new Date(bucket.createdAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US')}
                                  </span>
                                </div>
                                {bucket.taskId && (
                                  <div className={`${styles.muted} ${styles.mono}`} style={{ marginTop: 3, fontSize: 11 }}>
                                    {t('queueBucketTask', {
                                      taskId: linkedTask ? `${linkedTask.title} (${bucket.taskId.slice(0, 12)})` : bucket.taskId,
                                    })}
                                  </div>
                                )}
                                <div className={styles.tcQueueBucketPreview}>{bucket.preview}</div>
                              </div>
                            )
                          })
                        )
                      ) : (
                        <div data-member-tasks={dmMember.handle}>
                          {memberTasks.map(task => (
                            <div key={task.id} className={styles.convMemberTaskCompactRow}>
                              <span
                                className={`${styles.badge} ${
                                  task.status === 'done'
                                    ? styles.badgeOk
                                    : task.status === 'review' || task.status === 'blocked' || task.status === 'paused'
                                      ? styles.badgeWarn
                                      : ''
                                }`}
                              >
                                {formatTaskStatus(t, task.status)}
                              </span>
                              <span className={styles.convMemberTaskTitle} title={task.title}>
                                {task.title}
                              </span>
                              {task.stage && <span className={styles.muted} style={{ fontSize: 11 }}>[{task.stage}]</span>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}

          {timelineEntries.length === 0 && memberTasks.length === 0 ? (
            <div className={styles.card} style={{ textAlign: 'center', padding: 28 }}>
              <p className={styles.muted} style={{ margin: 0 }}>
                {isMainThread
                  ? t('streamEmptyMessages')
                  : t('streamEmptyDmMessages', { target: dmTargetLabel || activeThread?.title || '' })}
              </p>
              {isMainThread && activeMembers.length > 0 && (
                <div className={styles.row} style={{ justifyContent: 'center', marginTop: 12 }}>
                  {activeMembers.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className={styles.btn}
                      onClick={() => insertMention(m.handle)}
                    >
                      @{m.handle} ({formatRuntime(t, m.runtime)})
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            timelineEntries.map(entry => {
              if (entry.kind === 'run') {
                const run = entry.run
                const totalTokens = (run.usage?.inputTokens ?? 0) + (run.usage?.outputTokens ?? 0)
                const postedMsgs = run.postedMessageIds
                  .map(id => messageById.get(id))
                  .filter((m): m is Message => m !== undefined && m.threadId !== activeThreadId)
                const stepsExpanded = expandedRunIds.has(run.id)
                const steps = runEventsByRunId[run.id]
                const runCardClass = `${styles.convMessage} ${styles.convRunCard} ${
                  run.status === 'running'
                    ? styles.convRunCardRunning
                    : run.status === 'failed'
                      ? styles.convRunCardFailed
                      : ''
                }`
                const dmMemberToneIdx = dmMember ? memberColorByHandle.get(dmMember.handle.toLowerCase()) : undefined
                return (
                  <div key={`run:${run.id}`} className={runCardClass} data-member-run={run.id}>
                    <MemberAvatar
                      kind={dmMember ? 'member' : 'system'}
                      avatarId={dmMember ? resolveMemberAvatarId(dmMember, dmMemberToneIdx) : undefined}
                      runtime={dmMember?.runtime}
                      size={34}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className={styles.row} style={{ flexWrap: 'wrap' }}>
                        <strong>@{dmMember?.handle ?? run.memberId}</strong>
                        {dmMember && <span className={styles.badge}>{formatRuntime(t, dmMember.runtime)}</span>}
                        <span className={styles.badge}>{t('memberRunCardLabel')}</span>
                        <span
                          className={`${styles.badge} ${
                            run.status === 'completed'
                              ? styles.badgeOk
                              : run.status === 'failed'
                                ? styles.badgeDanger
                                : styles.badgeWarn
                          }`}
                        >
                          {formatRunStatus(t, run.status)}
                        </span>
                        {totalTokens > 0 && (
                          <span className={styles.muted}>{t('memberRunTokens', { count: totalTokens })}</span>
                        )}
                        <span className={styles.muted}>
                          {new Date(run.startedAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US')}
                        </span>
                      </div>

                      {run.status === 'running' && (
                        <div className={styles.row} style={{ marginTop: 8, gap: 6 }}>
                          <span className={styles.tcRunningSpinner} aria-hidden="true" />
                          <span className={styles.muted}>{t('memberRunRunningText')}</span>
                        </div>
                      )}

                      {run.error && (
                        <div
                          style={{
                            color: 'var(--dsw-alias-state-error-primary, #cf222e)',
                            marginTop: 6,
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {run.error.code}: {run.error.message}
                        </div>
                      )}

                      {run.finalOutput && (
                        <div style={{ whiteSpace: 'pre-wrap', marginTop: 6, lineHeight: 1.55 }}>{run.finalOutput}</div>
                      )}

                      {postedMsgs.map(pm => (
                        <div key={pm.id} className={styles.convRunPostedBox}>
                          <div className={styles.muted} style={{ fontSize: 11, marginBottom: 4 }}>
                            {t('memberRunSyncedToMain')}
                          </div>
                          <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                            {renderMessageBodyWithMentions(pm.body, memberColorByHandle)}
                          </div>
                        </div>
                      ))}

                      {run.status !== 'running' && !run.error && !run.finalOutput && postedMsgs.length === 0 && (
                        <div className={styles.muted} style={{ marginTop: 6 }}>
                          {t('memberRunNoTextOutput')}
                        </div>
                      )}

                      <div className={styles.row} style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className={styles.tcMiniBtn}
                          onClick={() => void toggleRunSteps(run.id)}
                        >
                          {stepsExpanded ? t('memberRunHideSteps') : t('memberRunShowSteps')}
                        </button>
                      </div>

                      {stepsExpanded && (
                        <div className={styles.convRunStepsBox}>
                          {loadingRunEventsId === run.id ? (
                            <span className={styles.muted}>{t('memberRunLoadingSteps')}</span>
                          ) : !steps || steps.length === 0 ? (
                            <span className={styles.muted}>{t('memberRunNoSteps')}</span>
                          ) : (
                            steps.map(ev => (
                              <div
                                key={ev.seq}
                                style={{
                                  padding: '4px 0',
                                  borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14))',
                                  overflowWrap: 'anywhere',
                                  wordBreak: 'break-word',
                                }}
                              >
                                <span className={styles.badge}>{ev.kind}</span>{' '}
                                <span className={styles.mono}>{JSON.stringify(ev.payload)}</span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              }

              const msg = entry.msg
              const isHuman = msg.author === HUMAN_ACTOR_ID
              const member = memberById.get(msg.author)
              const authorLabel = isHuman ? t('humanMemberLabel') : `@${member?.handle ?? msg.author}`
              const authorToneIdx = member ? memberColorByHandle.get(member.handle.toLowerCase()) : undefined
              const mentionsHuman = !isHuman && msg.author !== 'system' && msg.mentions.includes(HUMAN_ACTOR_ID)
              const linkedConfirmTask = mentionsHuman ? findConfirmTaskForMessage(msg, snapshot.tasks) : undefined
              const needsHumanAction = mentionsHuman && !linkedConfirmTask
              const isConverting = convertingMsgId === msg.id

              return (
                <div
                  key={msg.id}
                  data-message-side={isHuman ? 'right' : 'left'}
                  className={`${styles.convMessage} ${isHuman ? styles.convMessageHuman : ''} ${
                    needsHumanAction ? styles.convMessageHumanMention : ''
                  }`}
                >
                  <MemberAvatar
                    kind={isHuman ? 'human' : member ? 'member' : 'system'}
                    avatarId={member ? resolveMemberAvatarId(member, authorToneIdx) : undefined}
                    runtime={member?.runtime}
                    size={34}
                  />
                  <div className={`${styles.convMessageContent} ${isHuman ? styles.convMessageContentHuman : ''}`}>
                    {isHuman ? (
                      <div className={styles.convMessageHeaderHuman}>
                        <span className={styles.muted}>
                          {new Date(msg.createdAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US')}
                        </span>
                        <strong>{authorLabel}</strong>
                      </div>
                    ) : (
                      <div className={styles.row} style={{ flexWrap: 'wrap' }}>
                        <strong>{authorLabel}</strong>
                        {member && <span className={styles.badge}>{formatRuntime(t, member.runtime)}</span>}
                        {needsHumanAction && (
                          <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('humanMentionBadge')}</span>
                        )}
                        {linkedConfirmTask && (
                          <span
                            className={`${styles.badge} ${
                              linkedConfirmTask.status === 'done'
                                ? styles.badgeOk
                                : linkedConfirmTask.status === 'review'
                                  ? styles.badgeWarn
                                  : ''
                            }`}
                          >
                            {linkedConfirmTask.status === 'done'
                              ? t('confirmedTaskBadge')
                              : linkedConfirmTask.status === 'in_progress'
                                ? t('changesRequestedTaskBadge')
                                : t('convertedToConfirmTaskBadge')}
                          </span>
                        )}
                        <span className={styles.muted}>
                          {new Date(msg.createdAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US')}
                        </span>
                      </div>
                    )}
                    <div
                      className={isHuman ? styles.convMessageBubbleHuman : undefined}
                      style={isHuman ? undefined : { whiteSpace: 'pre-wrap', marginTop: 6, lineHeight: 1.55 }}
                      data-tc-message-body=""
                    >
                      {isMainThread ? renderMessageBodyWithMentions(msg.body, memberColorByHandle) : msg.body}
                    </div>
                    {needsHumanAction && (
                      <div className={styles.row} style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className={styles.btn}
                          disabled={isConverting}
                          onClick={async () => {
                            if (convertingMsgId) return
                            setConvertingMsgId(msg.id)
                            setError(null)
                            try {
                              const title =
                                msg.body.split(/\r?\n/)[0]?.replace(/@\S+\s*/g, '').trim().slice(0, 80) || msg.id
                              const created = await api.createTask({
                                teamId: snapshot.team.id,
                                title,
                                description: msg.body,
                                acceptance: t('taskNeedsHumanConfirm'),
                                ownerMemberId: member?.id,
                                reviewerMemberId: HUMAN_ACTOR_ID,
                              })
                              await api.updateTask({
                                teamId: snapshot.team.id,
                                taskId: created.id,
                                status: 'in_progress',
                              })
                              await api.updateTask({
                                teamId: snapshot.team.id,
                                taskId: created.id,
                                status: 'review',
                              })
                              await onRefresh()
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err))
                            } finally {
                              setConvertingMsgId(null)
                            }
                          }}
                        >
                          {isConverting ? t('convertingConfirmTask') : t('convertToConfirmTask')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })
          )}
          <div ref={timelineEndRef} />
        </div>
      </div>

      <div className={styles.convComposerWrap}>
        <form
          className={styles.convComposerCard}
          onSubmit={e => {
            e.preventDefault()
            void submitMessage()
          }}
        >
          {activeMention && filteredMentions.length > 0 && (
            <div className={styles.convMentionMenu} role="listbox" aria-label={t('mentionPopupHeading')}>
              <div className={styles.muted} style={{ padding: '4px 10px' }}>
                {t('mentionPopupHeading')}
              </div>
              {filteredMentions.map((cand, idx) => (
                <button
                  key={cand.handle}
                  type="button"
                  role="option"
                  aria-selected={idx === highlightIdx}
                  className={`${styles.convMentionOption} ${idx === highlightIdx ? styles.convMentionOptionActive : ''}`}
                  onMouseDown={e => {
                    e.preventDefault()
                    insertMention(cand.handle)
                  }}
                >
                  <strong>{cand.label}</strong>
                  <span className={styles.muted}>{cand.meta}</span>
                </button>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            aria-label={t('streamComposerAria')}
            className={styles.convComposerTextarea}
            rows={3}
            placeholder={
              isMainThread
                ? t('streamComposerPlaceholder')
                : t('streamDmComposerPlaceholder', { target: dmTargetLabel || activeThread?.title || '' })
            }
            value={body}
            onChange={e => {
              setBody(e.target.value)
              setCaret(e.target.selectionStart ?? e.target.value.length)
            }}
            onClick={e => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? body.length)}
            onKeyUp={e => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? body.length)}
            onKeyDown={handleComposerKeyDown}
          />

          <div className={styles.convComposerFooter}>
            <div className={styles.convComposerControls}>
              {isMainThread &&
                activeMembers.map(m => (
                  <button
                    key={m.id}
                    type="button"
                    className={styles.tcMiniBtn}
                    onClick={() => insertMention(m.handle)}
                  >
                    @{m.handle}
                  </button>
                ))}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' }}>
                <input type="checkbox" checked={steer} onChange={e => setSteer(e.target.checked)} />
                <span className={styles.muted}>{t('streamSteerCompact')}</span>
              </label>
            </div>

            <div className={styles.convComposerActions}>
              <span className={styles.muted}>{t('composerEnterCompact')}</span>
              <button
                type="submit"
                aria-label={sending ? t('streamSending') : t('streamSend')}
                title={sending ? t('streamSending') : t('streamSend')}
                className={styles.convSendBtn}
                disabled={sending || !body.trim()}
              >
                {sending ? '…' : '↑'}
              </button>
            </div>
          </div>

          {error && (
            <p style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)', margin: '4px 0 0' }}>{error}</p>
          )}
        </form>
      </div>
    </div>
  )
}
