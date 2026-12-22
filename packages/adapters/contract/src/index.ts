/** Unified RuntimeAdapter contract shared by DSH, Codex, Antigravity, and fake test runtimes. */

import type {
  LoadedRolePack,
  Member,
  MemberState,
  PermissionDecision,
  RuntimeEvent,
  RuntimeKind,
  RuntimeModelInfo,
  RuntimeProbeResult,
  RuntimeRef,
  SessionOrigin,
  Team,
} from '@dsh-team-buddy/dsh-team-buddy/shared'

export interface RuntimeProfile {
  readonly executable?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly dshVersion?: string
}

export interface BridgeConnectionSpec {
  readonly endpoint: string
  readonly token: string
  readonly memberId: string
  readonly bridgeScriptPath: string
  readonly allowedTools: readonly string[]
}

export interface MaterializeRequest {
  readonly team: Team
  readonly member: Member
  readonly role: LoadedRolePack
  readonly worktreePath: string
  readonly memberRootDir: string
  readonly runtimeDir: string
  readonly stableInstructions: string
  /** Optional explicit `tb_*` tool allow-list (defaults to core `TB_TOOL_NAMES`). */
  readonly allowedTbTools?: readonly string[]
  readonly bridge?: BridgeConnectionSpec
  readonly resolveSecret: (key: string) => string | undefined
}

export interface MaterializedRuntime {
  readonly runtime: RuntimeKind
  readonly packHash: string
  readonly runtimeDir: string
  readonly configPreview: string
  readonly managedWorktreePaths: readonly string[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface StartRequest {
  readonly team: Team
  readonly member: Member
  readonly role: LoadedRolePack
  readonly materialized: MaterializedRuntime
  readonly resumeBinding?: RuntimeRef
  readonly bridge?: BridgeConnectionSpec
  readonly onPermissionRequest?: (
    requestId: string,
    decisionPromise: Promise<PermissionDecision>,
  ) => void
}

export interface DeliveryBatch {
  readonly deliveryId: string
  readonly runId: string
  readonly prompt: string
  readonly messageIds: readonly string[]
  readonly threadIds: readonly string[]
}

export interface DeliveryReceipt {
  readonly deliveryId: string
  readonly accepted: boolean
  readonly mode: 'queue' | 'steer'
  readonly nativeTurnId?: string
}

export interface RuntimeSnapshot {
  readonly runtime: RuntimeKind
  readonly sessionId: string
  readonly state: MemberState
  readonly binding?: RuntimeRef
  readonly activeRunId?: string
  readonly startedAt: string
  readonly lastActivityAt: string
}

export interface RuntimeSession {
  readonly id: string
  readonly runtime: RuntimeKind
  readonly memberId: string
  readonly binding?: RuntimeRef
  /** Indicates whether start() resumed an existing native session or created a fresh/fallback one. */
  readonly sessionOrigin?: SessionOrigin
  /** Optional hook to respond to a pending permission request from the runtime (e.g. Antigravity ACP). */
  respondPermission?(requestId: string, decision: PermissionDecision): Promise<void>
}

export interface RuntimeAdapter {
  readonly kind: RuntimeKind

  /** Probe binary, version, authentication, and capabilities without side effects. */
  probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult>

  /** Optional live discovery of available models for this runtime. */
  listModels?(profile?: RuntimeProfile): Promise<RuntimeModelInfo[]>

  /** Materialize RolePack + project skills into runtime-native config (idempotent). */
  materialize(req: MaterializeRequest): Promise<MaterializedRuntime>

  /** Start or resume a persistent member runtime session. */
  start(req: StartRequest): Promise<RuntimeSession>

  /** Deliver an unread batch (queued by default, or steer during active run). */
  deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt>

  /** Cancel the active run. */
  cancel(session: RuntimeSession): Promise<void>

  /** Dispose process/session while retaining durable binding for later resume. */
  dispose(session: RuntimeSession): Promise<void>

  /** Normalized async stream of RuntimeEvents. */
  events(session: RuntimeSession): AsyncIterable<RuntimeEvent>

  /** Current session snapshot. */
  snapshot(session: RuntimeSession): RuntimeSnapshot
}

/**
 * Simple async event channel used by adapters to bridge callback/stream events to AsyncIterable.
 */
export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = []
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = []
  private closed = false

  push(item: T): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter({ value: item, done: false })
    } else {
      this.buffer.push(item)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()
      waiter?.({ value: undefined as never, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift() as T, done: false })
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as never, done: true })
        }
        return new Promise<IteratorResult<T>>(resolve => {
          this.waiters.push(resolve)
        })
      },
    }
  }
}
