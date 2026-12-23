/**
 * DSH 0.2.2-rc.5 Web Client Plugin Entry (`@dsh-team-buddy/dsh-team-buddy/client`).
 *
 * - Mounts the `teamBuddy` Typert Remote and subscribes to DSH `ctx.locale` (zh -> Chinese, others -> English).
 * - Registers the `sidebar.panellist` entry (`team-buddy`) and keyed `main` panel (`team-buddy`).
 * - When entering Team Buddy mode, shadows `sidebar.workspaces` with `TeamBuddySidebar` (grouped by Project ->
 *   Main Conversation + sub-conversations, plus Team Management, Task Board, Approvals, Settings & Health).
 * - When opening a Project Conversation, binds a lightweight DSH anchor session at the project's working directory
 *   and mounts Team Buddy's title in `conversation.header.leading` + `StreamPage` inside `conversation.hero.frame`
 *   (with explicit `id`) while keeping DSH's native `ConversationHeader` corner (`conversation.session.header.corner`)
 *   and native Right Sidebar (`rightbar` / Better Sidebar: File Tree, Git Diff, Terminal, Preview) 100% live.
 */

import React, { useSyncExternalStore } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import teamBuddyRemote from '@dsh-team-buddy/dsh-team-buddy/remote'
import { TeamBuddyApp } from './TeamBuddyApp.js'
import { TeamBuddySidebar } from './TeamBuddySidebar.js'
import { StreamPage } from './pages/StreamPage.js'
import { en, I18nProvider, resolveUiLanguage, zh, type UiLanguage } from './i18n.js'
import { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
import type { DshWorkspaceChoice, TeamBuddyClientApi, TeamBuddyPage } from './types.js'
import styles from './styles.module.css'

export const TEAM_BUDDY_PANEL_ID = 'team-buddy'
export const TEAM_BUDDY_LOCALE_NS = 'teamBuddy'
export const inject = ['slots', 'remote', 'locale', 'layout', 'workspaces', 'sessions', 'uiWorkspace']

export { TeamBuddyApp } from './TeamBuddyApp.js'
export { TeamBuddySidebar } from './TeamBuddySidebar.js'
export { TeamBuddyDataStore, TeamBuddyNavigation } from './navigation.js'
export { resolveUiLanguage, type UiLanguage } from './i18n.js'
export type {
  DshWorkspaceChoice,
  ProjectSpecSubTab,
  TeamBuddyClientApi,
  TeamBuddyPage,
  TeamBuddyTab,
  TeamManagementSubTab,
} from './types.js'

interface RemoteMethodResult<T> {
  ok: boolean
  value?: T
  error?: { message?: string }
}

interface DshLocaleLike {
  getSnapshot?: () => { active?: string; revision?: number }
  subscribe?: (fn: () => void) => () => void
  register?: (ns: string, locale: string, dict: Record<string, string>) => () => void
}

interface DshSessionSummaryLike {
  id: string
  cwd?: string
  retainedBy?: { mainView?: number }
}

interface DshClientCtxLike {
  get?: (name: string) => unknown
  slots: {
    inject: (name: string, fn: () => () => void) => void
    register: (meta: Record<string, unknown>, component: unknown) => () => void
  }
  remote: {
    teamBuddy?: Record<string, (...args: unknown[]) => Promise<unknown>>
  }
  locale?: DshLocaleLike
  effect?: (fn: () => () => void, label?: string) => void
  workspaces?: {
    list?: {
      getSnapshot?: () => {
        items?: readonly {
          workspaceId?: string
          title?: string
          name?: string
          path?: string
          workingDirectory?: string
          cwd?: string
        }[]
      }
    }
  }
  sessions?: {
    list?: {
      getSnapshot?: () => { byId?: Record<string, DshSessionSummaryLike> }
    }
    refresh?: () => Promise<void>
  }
  uiWorkspace?: {
    openSession?: (sessionId: string) => void
    pickDirectory?: () => Promise<string | null>
  }
  layout?: {
    panelInfo?: {
      getSnapshot?: () => { activePanelId: string | null }
      subscribe?: (fn: () => void) => () => void
    }
    selectPanel?: (panelId: string | null) => void
    openRightbar?: (track: boolean, fullscreen: boolean) => void
    closeRightbar?: () => void
  }
}

function unwrap<T>(res: RemoteMethodResult<T> | T): T {
  if (typeof res === 'object' && res !== null && 'ok' in res) {
    const r = res as RemoteMethodResult<T>
    if (!r.ok) throw new Error(r.error?.message ?? 'Team Buddy remote call failed')
    return r.value as T
  }
  return res as T
}

function TeamBuddyIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 },
    React.createElement('circle', { cx: 8, cy: 8, r: 3 }),
    React.createElement('circle', { cx: 16, cy: 8, r: 3 }),
    React.createElement('path', { d: 'M3 20c0-3 2.5-5 5-5s5 2 5 5' }),
    React.createElement('path', { d: 'M13 20c0-2.5 2-4.5 4.5-4.5S22 17.5 22 20' }),
  )
}

function subscribeNoop(): () => void {
  return () => {}
}

function isUnknownSessionError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('sessions.retain: unknown session ')
}

function registerUi(ctx: ClientContext): void {
  const anyCtx = ctx as unknown as DshClientCtxLike

  if (typeof anyCtx.locale?.register === 'function') {
    const disposeZh = anyCtx.locale.register(TEAM_BUDDY_LOCALE_NS, 'zh', { sidebarLabel: zh.sidebarLabel })
    const disposeEn = anyCtx.locale.register(TEAM_BUDDY_LOCALE_NS, 'en', { sidebarLabel: en.sidebarLabel })
    anyCtx.effect?.(() => () => {
      disposeZh()
      disposeEn()
    }, 'team-buddy: locale')
  }

  const getCurrentLanguage = (): UiLanguage => {
    const active = anyCtx.locale?.getSnapshot?.()?.active
    if (active) return resolveUiLanguage(active)
    if (typeof navigator !== 'undefined' && navigator.language) {
      return resolveUiLanguage(navigator.language)
    }
    return 'en'
  }

  const subscribeLocale = (onStoreChange: () => void): (() => void) => {
    if (typeof anyCtx.locale?.subscribe === 'function') {
      return anyCtx.locale.subscribe(onStoreChange)
    }
    return subscribeNoop()
  }

  const callRemote = async <T,>(method: string, ...args: unknown[]): Promise<T> => {
    const svc = anyCtx.remote.teamBuddy
    if (!svc || typeof svc[method] !== 'function') {
      throw new Error(`Remote service "teamBuddy.${method}" is not mounted yet.`)
    }
    return unwrap<T>((await svc[method](...args)) as RemoteMethodResult<T>)
  }

  const listDshWorkspaces = (): DshWorkspaceChoice[] => {
    try {
      const items = anyCtx.workspaces?.list?.getSnapshot?.()?.items ?? []
      return items
        .map(item => {
          const path = item.path ?? item.workingDirectory ?? item.cwd ?? ''
          if (!path) return null
          return {
            id: item.workspaceId ?? `ws-${path}`,
            name: item.title ?? item.name ?? path.split(/[\\/]/).pop() ?? 'Project',
            path,
          }
        })
        .filter((x): x is DshWorkspaceChoice => x !== null)
    } catch {
      return []
    }
  }

  const currentMainSessionId = (): string | undefined => {
    try {
      const byId = anyCtx.sessions?.list?.getSnapshot?.()?.byId ?? {}
      return Object.values(byId).find(s => (s.retainedBy?.mainView ?? 0) > 0)?.id
    } catch {
      return undefined
    }
  }

  const openDshSessionSafely = async (sessionId: string): Promise<boolean> => {
    if (!anyCtx.uiWorkspace?.openSession) return false
    try {
      anyCtx.uiWorkspace.openSession(sessionId)
      return true
    } catch (err) {
      if (!isUnknownSessionError(err) || typeof anyCtx.sessions?.refresh !== 'function') {
        return false
      }
      try {
        await anyCtx.sessions.refresh()
        anyCtx.uiWorkspace.openSession(sessionId)
        return true
      } catch {
        return false
      }
    }
  }

  const navigation = new TeamBuddyNavigation({ mode: 'normal', page: 'conversation' })

  const api: TeamBuddyClientApi = {
    listTeams: () => callRemote('listTeams'),
    initTeam: req => callRemote('initTeam', req),
    removeTeam: async req => {
      await callRemote('removeTeam', req)
    },
    snapshot: teamId => callRemote('snapshot', { teamId }),
    addMember: req => callRemote('addMember', req),
    setMemberState: req => callRemote('setMemberState', req),
    clearMemberQueue: req => callRemote('clearMemberQueue', req),
    renameMember: req => callRemote('renameMember', req),
    updateMember: req => callRemote('updateMember', req),
    deleteMember: async req => {
      await callRemote('deleteMember', req)
    },
    rebuildMemberSession: (teamId, memberId) => callRemote('rebuildMemberSession', { teamId, memberId }),
    createThread: req => callRemote('createThread', req),
    deleteThread: async req => {
      await callRemote('deleteThread', req)
    },
    postMessage: req => callRemote('postMessage', req),
    createTask: req => callRemote('createTask', req),
    updateTask: req => callRemote('updateTask', req),
    deleteTask: async req => {
      await callRemote('deleteTask', req)
    },
    reviewTask: req => callRemote('reviewTask', req),
    mergeTaskToMain: req => callRemote('mergeTaskToMain', req),
    saveRolePack: req => callRemote('saveRolePack', req),
    setRoleArchived: req => callRemote('setRoleArchived', req),
    deleteRolePack: async req => {
      await callRemote('deleteRolePack', req)
    },
    previewRolePack: (teamId, roleId, scope) => callRemote('previewRolePack', { teamId, roleId, scope }),
    listRunEvents: (runId, afterSeq) => callRemote('listRunEvents', { runId, afterSeq }),
    cancelRun: async (teamId, runId) => {
      await callRemote('cancelRun', { teamId, runId })
    },
    decideApproval: req => callRemote('decideApproval', req),
    emergencyStop: async teamId => {
      await callRemote('emergencyStop', { teamId })
    },
    resumeScheduling: async teamId => {
      await callRemote('resumeScheduling', { teamId })
    },
    updateSettings: (teamId, settings) => callRemote('updateSettings', { teamId, settings }),
    listWorkflowTemplates: () => callRemote('listWorkflowTemplates'),
    saveWorkflowTemplate: req => callRemote('saveWorkflowTemplate', req),
    deleteWorkflowTemplate: async req => {
      await callRemote('deleteWorkflowTemplate', req)
    },
    saveProjectSpec: req => callRemote('saveProjectSpec', req),
    scanProjectSpec: req => callRemote('scanProjectSpec', req),
    getTaskDiff: req => callRemote('getTaskDiff', req),
    detectProjectVerificationCommands: req => callRemote('detectProjectVerificationCommands', req),
    probeHealth: () => callRemote('probeHealth'),
    listRuntimeModels: req => callRemote('listRuntimeModels', req ?? {}),
    pickDirectory: async () => {
      const desktopPicker = (
        globalThis as { __DSH_DIRECTORY_PICKER__?: { pick?: () => Promise<string | null> } }
      ).__DSH_DIRECTORY_PICKER__
      if (typeof desktopPicker?.pick === 'function') {
        return desktopPicker.pick()
      }
      if (typeof anyCtx.uiWorkspace?.pickDirectory === 'function') {
        return anyCtx.uiWorkspace.pickDirectory()
      }
      throw new Error('System directory picker is not available in this DSH runtime.')
    },
    ensureProjectSession: teamId => callRemote('ensureProjectSession', { teamId }),
    openNativeSession: sessionId => {
      navigation.openMemberSession(sessionId)
      anyCtx.layout?.selectPanel?.(null)
      void openDshSessionSafely(sessionId)
    },
  }

  const dataStore = new TeamBuddyDataStore(api)
  const boundSessionByTeamId = new Map<string, string>()
  let heroFrameSlotReady = false
  let heroFrameShadowMounted = false
  let rightbarExpanded = false
  const rightbarListeners = new Set<() => void>()
  const setRightbarExpanded = (next: boolean) => {
    if (rightbarExpanded === next) return
    rightbarExpanded = next
    for (const fn of rightbarListeners) fn()
  }
  const subscribeRightbar = (fn: () => void) => {
    rightbarListeners.add(fn)
    return () => {
      rightbarListeners.delete(fn)
    }
  }

  const readNativeRightbarOpen = (): boolean => {
    if (typeof document === 'undefined') return rightbarExpanded
    const col = document.querySelector('[data-rightbar-col]')
    const frame = col?.parentElement
    if (!frame) return rightbarExpanded
    return !frame.hasAttribute('data-rightbar-collapsed')
  }

  const findMatchingExistingSessionId = (workspacePath: string): string | undefined => {
    try {
      const normalized = workspacePath.trim().replace(/[\\/]+$/, '').toLowerCase()
      const byId = anyCtx.sessions?.list?.getSnapshot?.()?.byId ?? {}
      const match = Object.values(byId).find(
        s => typeof s.cwd === 'string' && s.cwd.trim().replace(/[\\/]+$/, '').toLowerCase() === normalized,
      )
      return match?.id
    } catch {
      return undefined
    }
  }

  const ensureAndBindProjectSession = async (teamId: string): Promise<boolean> => {
    if (!heroFrameSlotReady) return false

    const byId = anyCtx.sessions?.list?.getSnapshot?.()?.byId ?? {}
    let sessionId: string | null | undefined = boundSessionByTeamId.get(teamId)
    if (sessionId && !byId[sessionId]) {
      sessionId = null
      boundSessionByTeamId.delete(teamId)
    }

    if (!sessionId) {
      try {
        const res = await api.ensureProjectSession?.(teamId)
        sessionId = res?.sessionId ?? null
      } catch {
        sessionId = null
      }
    }
    if (!sessionId) {
      const team = dataStore.getSnapshot().teams.find(t => t.id === teamId)
      if (team) {
        sessionId = findMatchingExistingSessionId(team.workspacePath) ?? null
      }
    }
    if (!sessionId) return false

    const navNow = navigation.getSnapshot()
    if (navNow.mode !== 'team-buddy' || navNow.page !== 'conversation' || navNow.viewingMemberSessionId) {
      return false
    }

    // Mount our `conversation.hero.frame` HOC BEFORE switching `activePanelId` to `null`
    // so DSH's raw native Hero/Composer never flashes or takes over the main pane.
    navigation.setNativeHostActive(true)
    if (!heroFrameShadowMounted) {
      navigation.setNativeHostActive(false)
      return false
    }

    const alreadyActiveSession = currentMainSessionId() === sessionId
    const alreadyInConversationSlot = (anyCtx.layout?.panelInfo?.getSnapshot?.()?.activePanelId ?? null) === null
    if (alreadyActiveSession && alreadyInConversationSlot) {
      boundSessionByTeamId.set(teamId, sessionId)
      return true
    }

    const opened = await openDshSessionSafely(sessionId)
    if (!opened) {
      navigation.setNativeHostActive(false)
      return false
    }
    boundSessionByTeamId.set(teamId, sessionId)
    anyCtx.layout?.selectPanel?.(null)
    return true
  }

  const triggerNativeRightSidebarToggle = (wantOpen: boolean): void => {
    // 1. Prefer clicking DSH's real native Right Sidebar toggle button inside `conversation.session.header.corner`.
    if (typeof document !== 'undefined') {
      const nativeCornerBtn = document.querySelector<HTMLButtonElement>('[data-conversation-header-corner] button')
      if (nativeCornerBtn) {
        nativeCornerBtn.click()
        return
      }
    }

    // 2. Fallback: open a genuinely registered tab kind via `sidebarRight` (never widen an empty track alone).
    const sidebarRight = anyCtx.get?.('sidebarRight') as
      | {
          openTab?: (kind: string, opts?: Record<string, unknown>) => void
          openTabs?: { getSnapshot?: () => readonly { sessionId?: string; kind?: string; tabId?: string }[] }
          mounted?: { getSnapshot?: () => string | undefined }
        }
      | undefined
    const sidebarRightTabs = anyCtx.get?.('sidebarRightTabs') as
      | { guide?: () => readonly { kind?: string }[] }
      | undefined

    if (wantOpen) {
      if (typeof sidebarRight?.openTab === 'function') {
        const guideKinds = (sidebarRightTabs?.guide?.() ?? [])
          .map(entry => entry.kind)
          .filter((k): k is string => typeof k === 'string' && k.length > 0)
        const preferredKind = guideKinds.find(k => k === 'files') ?? guideKinds[0]
        if (preferredKind) {
          try {
            sidebarRight.openTab(preferredKind, { params: {}, revealIfOpened: true })
          } catch {
            // ignore if tab cannot open for this session
          }
        }
      }
      return
    }
    anyCtx.layout?.closeRightbar?.()
  }

  const toggleRightSidebar = (teamId: string): void => {
    const nextOpen = !readNativeRightbarOpen()
    setRightbarExpanded(nextOpen)
    void (async () => {
      if (!navigation.getSnapshot().nativeHostActive) {
        const bound = await ensureAndBindProjectSession(teamId)
        if (!bound) {
          setRightbarExpanded(false)
          return
        }
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
      }
      triggerNativeRightSidebarToggle(nextOpen)
      requestAnimationFrame(() => {
        setRightbarExpanded(readNativeRightbarOpen())
      })
    })()
  }

  const openProjectConversation = (teamId: string, threadId: string): void => {
    navigation.selectConversation(teamId, threadId)
    void dataStore.refreshTeam(teamId)
    void (async () => {
      const bound = await ensureAndBindProjectSession(teamId)
      if (navigation.getSnapshot().mode !== 'team-buddy' || navigation.getSnapshot().page !== 'conversation') return
      if (!bound) {
        navigation.setNativeHostActive(false)
        anyCtx.layout?.selectPanel?.(TEAM_BUDDY_PANEL_ID)
      }
    })()
  }

  const selectPage = (page: TeamBuddyPage): void => {
    navigation.selectPage(page)
    anyCtx.layout?.selectPanel?.(TEAM_BUDDY_PANEL_ID)
  }

  const leaveTeamBuddy = (): void => {
    const returnTo = navigation.getSnapshot().returnToSessionId
    navigation.leaveTeamBuddy()
    anyCtx.layout?.selectPanel?.(null)
    if (returnTo) {
      const byId = anyCtx.sessions?.list?.getSnapshot?.()?.byId
      if (byId && byId[returnTo]) {
        void openDshSessionSafely(returnTo)
      }
    }
  }

  // Sync HTML attributes so CSS hides DSH's ordinary New Session / panel rail in Team Buddy mode
  // and styles DSH's native ConversationHeader cleanly while hosting a Team Buddy conversation.
  anyCtx.effect?.(() => {
    const syncAttr = () => {
      if (typeof document === 'undefined') return
      const nav = navigation.getSnapshot()
      if (nav.mode === 'team-buddy') {
        document.documentElement.dataset.teamBuddyMode = 'active'
      } else {
        delete document.documentElement.dataset.teamBuddyMode
      }
      if (nav.mode === 'team-buddy' && nav.page === 'conversation' && nav.nativeHostActive && !nav.viewingMemberSessionId) {
        document.documentElement.dataset.teamBuddyConv = 'active'
      } else {
        delete document.documentElement.dataset.teamBuddyConv
      }
    }
    const unsub = navigation.subscribe(syncAttr)
    syncAttr()
    return () => {
      unsub()
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.teamBuddyMode
        delete document.documentElement.dataset.teamBuddyConv
      }
    }
  }, 'team-buddy: mode marker')

  // Keep rightSidebarOpen indicator synced with DSH's AppFrame `data-rightbar-collapsed` attribute.
  anyCtx.effect?.(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}
    const sync = () => {
      setRightbarExpanded(readNativeRightbarOpen())
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-rightbar-collapsed'],
    })
    sync()
    return () => observer.disconnect()
  }, 'team-buddy: rightbar sync')

  // Track DSH main panel selection: clicking Team Buddy enters Team Buddy mode; selecting another panel exits.
  anyCtx.effect?.(() => {
    const syncPanel = () => {
      const active = anyCtx.layout?.panelInfo?.getSnapshot?.()?.activePanelId ?? null
      const nav = navigation.getSnapshot()
      if (active === TEAM_BUDDY_PANEL_ID) {
        if (nav.mode !== 'team-buddy') {
          const priorSession = currentMainSessionId()
          navigation.enterTeamBuddy(priorSession)
          void dataStore.refreshAll().then(() => {
            const st = dataStore.getSnapshot()
            const cur = navigation.getSnapshot()
            if (cur.mode === 'team-buddy' && cur.page === 'conversation' && !cur.showNewProjectModal && st.teams.length > 0) {
              const targetTeamId = cur.activeTeamId || st.teams[0]!.id
              const snap = st.snapshots[targetTeamId]
              const mainThread = snap?.threads.find(th => th.kind === 'main') ?? snap?.threads[0]
              if (mainThread) {
                openProjectConversation(targetTeamId, cur.activeThreadId || mainThread.id)
              }
            }
          })
        } else if (nav.viewingMemberSessionId) {
          navigation.exitMemberSession()
        }
        return
      }
      if (active !== null && nav.mode === 'team-buddy') {
        navigation.leaveTeamBuddy()
      }
    }
    const unsub = anyCtx.layout?.panelInfo?.subscribe?.(syncPanel) ?? subscribeNoop()
    syncPanel()
    return unsub
  }, 'team-buddy: panel ownership')

  function TeamBuddyMainPanel(): React.ReactElement {
    const lang = useSyncExternalStore(subscribeLocale, getCurrentLanguage, getCurrentLanguage)
    const isRightbarOpen = useSyncExternalStore(subscribeRightbar, () => rightbarExpanded, () => rightbarExpanded)
    const dshWorkspaces = listDshWorkspaces()
    return React.createElement(TeamBuddyApp, {
      api,
      activeWorkspace: dshWorkspaces[0],
      availableWorkspaces: dshWorkspaces,
      locale: lang,
      navigation,
      dataStore,
      embeddedInDshSidebar: true,
      rightSidebarOpen: isRightbarOpen,
      onToggleRightSidebar: toggleRightSidebar,
      onOpenConversation: openProjectConversation,
      onSelectPage: selectPage,
      onLeaveTeamBuddy: leaveTeamBuddy,
    })
  }

  function TeamBuddySidebarSlot(props: { wide?: boolean; expandSidebar?: () => void }): React.ReactElement {
    const lang = useSyncExternalStore(subscribeLocale, getCurrentLanguage, getCurrentLanguage)
    return React.createElement(
      I18nProvider,
      { lang },
      React.createElement(TeamBuddySidebar, {
        wide: props.wide ?? true,
        ...(props.expandSidebar ? { expandSidebar: props.expandSidebar } : {}),
        navigation,
        dataStore,
        api,
        onOpenConversation: openProjectConversation,
        onSelectPage: selectPage,
        onLeaveTeamBuddy: leaveTeamBuddy,
      }),
    )
  }

  function TeamBuddyNativeHeaderLeading(): React.ReactElement | null {
    const lang = useSyncExternalStore(subscribeLocale, getCurrentLanguage, getCurrentLanguage)
    const nav = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
    const data = useSyncExternalStore(dataStore.subscribe, dataStore.getSnapshot, dataStore.getSnapshot)
    const snap = data.snapshots[nav.activeTeamId] ?? Object.values(data.snapshots)[0]
    if (!snap) return null
    const mainThread = snap.threads.find(th => th.kind === 'main') ?? snap.threads[0]
    const activeThread = snap.threads.find(th => th.id === nav.activeThreadId) ?? mainThread
    const dict = lang === 'zh' ? zh : en
    const title =
      activeThread?.kind === 'main'
        ? `# ${dict.sidebarMainChat}`
        : activeThread?.kind === 'dm'
          ? `@${activeThread.title}`
          : `💬 ${activeThread?.title ?? ''}`

    return React.createElement(
      'div',
      { className: styles.nativeHeaderTitle, 'data-tb-conv-header': '' },
      React.createElement('h3', { className: styles.convTitle }, title),
      React.createElement('span', { className: styles.badge }, snap.team.name),
    )
  }

  function TeamBuddyNativeConversationFrame({ children }: { children?: React.ReactNode }): React.ReactElement {
    const lang = useSyncExternalStore(subscribeLocale, getCurrentLanguage, getCurrentLanguage)
    const nav = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
    const data = useSyncExternalStore(dataStore.subscribe, dataStore.getSnapshot, dataStore.getSnapshot)
    const isRightbarOpen = useSyncExternalStore(subscribeRightbar, () => rightbarExpanded, () => rightbarExpanded)

    if (nav.mode !== 'team-buddy' || nav.page !== 'conversation' || !nav.nativeHostActive || nav.viewingMemberSessionId) {
      return React.createElement(React.Fragment, null, children)
    }

    const snap = data.snapshots[nav.activeTeamId] ?? Object.values(data.snapshots)[0]
    if (!snap) {
      return React.createElement(
        I18nProvider,
        { lang },
        React.createElement('div', { style: { padding: 24, opacity: 0.7 } }, lang === 'zh' ? zh.loading : en.loading),
      )
    }

    return React.createElement(
      I18nProvider,
      { lang },
      React.createElement(StreamPage, {
        snapshot: snap,
        activeThreadId: nav.activeThreadId,
        rightSidebarOpen: isRightbarOpen,
        hideHeader: true,
        api,
        onToggleRightSidebar: toggleRightSidebar,
        onRefresh: () => dataStore.refreshTeam(snap.team.id),
      }),
    )
  }

  // 1. Permanent sidebar launcher entry
  anyCtx.slots.inject('sidebar.panellist', () =>
    anyCtx.slots.register(
      {
        name: 'sidebar.panellist',
        id: TEAM_BUDDY_PANEL_ID,
        order: 25,
        label: () => (getCurrentLanguage() === 'zh' ? zh.sidebarLabel : en.sidebarLabel),
        locale: TEAM_BUDDY_LOCALE_NS,
      },
      TeamBuddyIcon,
    ),
  )

  // 2. Permanent keyed main panel for Team Management / Tasks / Approvals / Settings / Fallback Conversation
  anyCtx.slots.inject('main', () =>
    anyCtx.slots.register(
      {
        name: 'main',
        key: TEAM_BUDDY_PANEL_ID,
        priority: -100,
        locale: TEAM_BUDDY_LOCALE_NS,
      },
      TeamBuddyMainPanel,
    ),
  )

  // 3. Dynamic left-sidebar shadow (`sidebar.workspaces`) while in Team Buddy mode
  anyCtx.slots.inject('sidebar.workspaces', () => {
    let dispose: (() => void) | undefined
    const reconcile = () => {
      const active = navigation.getSnapshot().mode === 'team-buddy'
      if (active && !dispose) {
        dispose = anyCtx.slots.register(
          {
            name: 'sidebar.workspaces',
            priority: -100,
            locale: TEAM_BUDDY_LOCALE_NS,
          },
          TeamBuddySidebarSlot,
        )
      } else if (!active && dispose) {
        dispose()
        dispose = undefined
      }
    }
    const unsub = navigation.subscribe(reconcile)
    reconcile()
    return () => {
      unsub()
      dispose?.()
      dispose = undefined
    }
  })

  // 4a. Dynamic `conversation.header.leading` shadow so DSH's native ConversationHeader displays
  //     the active Team Buddy conversation title on the left while preserving DSH's real native
  //     Right Sidebar toggle button in `conversation.session.header.corner` on the right.
  anyCtx.slots.inject('conversation.header.leading', () => {
    let dispose: (() => void) | undefined
    const reconcile = () => {
      const nav = navigation.getSnapshot()
      const active =
        nav.mode === 'team-buddy' &&
        nav.page === 'conversation' &&
        nav.nativeHostActive &&
        !nav.viewingMemberSessionId
      if (active && !dispose) {
        try {
          dispose = anyCtx.slots.register(
            {
              name: 'conversation.header.leading',
              priority: -100,
              locale: TEAM_BUDDY_LOCALE_NS,
            },
            TeamBuddyNativeHeaderLeading,
          )
        } catch {
          dispose = undefined
        }
      } else if (!active && dispose) {
        dispose()
        dispose = undefined
      }
    }
    const unsub = navigation.subscribe(reconcile)
    reconcile()
    return () => {
      unsub()
      dispose?.()
      dispose = undefined
    }
  })

  // 4b. Dynamic `conversation.hero.frame` HOC (with required `id`) while displaying a Project Conversation.
  //     Replaces DSH's native conversation scroll body & composer with Team Buddy's `StreamPage` while keeping
  //     DSH's real `ConversationRoot`, `ConversationHeader` corner button, and native Right Sidebar (`rightbar`
  //     / Better Sidebar) 100% live and bound to the project working directory!
  anyCtx.slots.inject('conversation.hero.frame', () => {
    heroFrameSlotReady = true
    let dispose: (() => void) | undefined
    const reconcile = () => {
      const nav = navigation.getSnapshot()
      const active =
        nav.mode === 'team-buddy' &&
        nav.page === 'conversation' &&
        nav.nativeHostActive &&
        !nav.viewingMemberSessionId
      if (active && !dispose) {
        try {
          dispose = anyCtx.slots.register(
            {
              name: 'conversation.hero.frame',
              id: 'team-buddy-conversation',
              priority: -100,
              order: -100,
              locale: TEAM_BUDDY_LOCALE_NS,
            },
            TeamBuddyNativeConversationFrame,
          )
          heroFrameShadowMounted = true
        } catch {
          dispose = undefined
          heroFrameShadowMounted = false
        }
      } else if (!active && dispose) {
        dispose()
        dispose = undefined
        heroFrameShadowMounted = false
      }
    }
    const unsub = navigation.subscribe(reconcile)
    reconcile()
    return () => {
      unsub()
      dispose?.()
      dispose = undefined
      heroFrameShadowMounted = false
      heroFrameSlotReady = false
    }
  })
}

export async function apply(ctx: ClientContext): Promise<void> {
  const anyCtx = ctx as unknown as {
    remote?: { $mount?: (info: unknown) => Promise<() => Promise<void>> }
    effect: (fn: () => () => void, label?: string) => void
    inject: (deps: string[], cb: (ready: ClientContext) => void) => void
  }

  if (typeof anyCtx.remote?.$mount === 'function') {
    const disposeRemote = await anyCtx.remote.$mount(teamBuddyRemote)
    anyCtx.effect(() => () => { void disposeRemote() }, 'team-buddy: remote')
    anyCtx.inject(['remote.teamBuddy'], ready => {
      registerUi(ready)
    })
  } else {
    registerUi(ctx)
  }
}
