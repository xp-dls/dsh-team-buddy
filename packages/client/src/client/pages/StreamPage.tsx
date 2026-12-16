import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { TeamSnapshot, Thread } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { CLIENT_HUMAN_ACTOR_ID as HUMAN_ACTOR_ID, type TeamBuddyClientApi } from '../types.js'
import { formatMemberState, formatRuntime, useI18n } from '../i18n.js'
import styles from '../styles.module.css'

export interface StreamPageProps {
  readonly snapshot: TeamSnapshot
  readonly activeThreadId?: string
  readonly rightSidebarOpen?: boolean
  /** True when mounted inside DSH's native ConversationHeader (which already renders title + native Right Sidebar button). */
  readonly hideHeader?: boolean
  readonly api: TeamBuddyClientApi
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
  const [error, setError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const timelineEndRef = useRef<HTMLDivElement>(null)

  const threadMessages = snapshot.messages.filter(m => m.threadId === activeThreadId)
  const memberById = new Map(snapshot.members.map(m => [m.id, m]))
  const activeMembers = snapshot.members.filter(m => m.state !== 'archived')
  const isMainThread = activeThread?.kind === 'main'
  const dmMember = useMemo(() => {
    if (activeThread?.kind !== 'dm') return undefined
    return (
      snapshot.members.find(m => m.dmThreadId === activeThread.id) ??
      snapshot.members.find(m => m.handle.toLowerCase() === activeThread.title.toLowerCase()) ??
      snapshot.members.find(m => activeThread.participants.includes(m.id))
    )
  }, [activeThread, snapshot.members])
  const dmTargetLabel = dmMember
    ? dmMember.displayName && dmMember.displayName !== dmMember.handle
      ? `${dmMember.handle} (${dmMember.displayName})`
      : dmMember.handle
    : activeThread?.title ?? ''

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
  }, [threadMessages.length, activeThreadId])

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
        <header className={styles.convHeader} data-tb-conv-header="">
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

          {threadMessages.length === 0 ? (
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
            threadMessages.map(msg => {
              const isHuman = msg.author === HUMAN_ACTOR_ID
              const member = memberById.get(msg.author)
              const authorLabel = isHuman ? t('humanMemberLabel') : `@${member?.handle ?? msg.author}`
              const mentionsHuman = !isHuman && msg.mentions.includes(HUMAN_ACTOR_ID)

              return (
                <div
                  key={msg.id}
                  className={`${styles.convMessage} ${mentionsHuman ? styles.convMessageHumanMention : ''}`}
                >
                  <div className={`${styles.convAvatar} ${isHuman ? styles.convAvatarHuman : ''}`}>
                    {isHuman ? 'U' : (member?.handle ?? msg.author).slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                      <div className={styles.row}>
                        <strong>{authorLabel}</strong>
                        {member && <span className={styles.badge}>{formatRuntime(t, member.runtime)}</span>}
                        {mentionsHuman && (
                          <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('humanMentionBadge')}</span>
                        )}
                      </div>
                      <span className={styles.muted}>
                        {new Date(msg.createdAt).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US')}
                      </span>
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 6, lineHeight: 1.55 }}>{msg.body}</div>
                    {mentionsHuman && (
                      <div className={styles.row} style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className={styles.btn}
                          onClick={async () => {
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
                          }}
                        >
                          {t('convertToConfirmTask')}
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
                    className={styles.tbMiniBtn}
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
