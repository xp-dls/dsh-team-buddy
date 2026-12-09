/**
 * Codex RuntimeAdapter implementing persistent multi-turn member threads via
 * `codex app-server --stdio` (with `-c` MCP injection and two-step `thread/resume` -> `turn/start`),
 * plus an optional `@botiverse/oar` backend seam for P0 S3 comparison.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  classifyRuntimeError,
  type MemberState,
  type RuntimeEvent,
  type RuntimeProbeResult,
  type RuntimeRef,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import {
  AsyncEventQueue,
  type DeliveryBatch,
  type DeliveryReceipt,
  type MaterializedRuntime,
  type MaterializeRequest,
  type RuntimeAdapter,
  type RuntimeProfile,
  type RuntimeSession,
  type RuntimeSnapshot,
  type StartRequest,
} from '@dsh-team-buddy/dsh-team-buddy/adapters/contract'
import { buildCodexCliOverrides, buildCodexMcpServersMap } from './config-builder.js'
import type {
  CodexApprovalPolicy,
  CodexSandboxMode,
  CodexThreadStartResponse,
  CodexTurnStartResponse,
} from './protocol.js'

const execFileAsync = promisify(execFile)

export interface CodexAdapterOptions {
  readonly executable?: string
  readonly backend?: 'app-server' | 'oar'
  readonly useCliOverrides?: boolean
  readonly graceShutdownMs?: number
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
}

interface CodexLiveSession extends RuntimeSession {
  readonly proc: ChildProcess
  readonly queue: AsyncEventQueue<RuntimeEvent>
  readonly pending: Map<number, PendingRpc>
  nextRpcId: number
  state: MemberState
  binding?: RuntimeRef
  activeRunId?: string
  activeTurnId?: string
  finalAnswerCandidate?: string
  fallbackAnswerCandidate?: string
  readonly startedAt: string
  lastActivityAt: string
  buffer: string
  disposed: boolean
}

function spawnCodexProcess(executable: string, args: readonly string[], cwd: string): ChildProcess {
  if (process.platform === 'win32') {
    const quoted = [executable, ...args].map(a => (/\s|"/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a)).join(' ')
    return spawn(quoted, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })
  }
  return spawn(executable, [...args], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  })
}

async function terminateProcessTree(proc: ChildProcess, graceMs: number): Promise<void> {
  if (proc.exitCode !== null || proc.killed) return
  try {
    proc.stdin?.end()
  } catch {
    // ignore
  }
  await new Promise<void>(resolveWait => {
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && proc.pid) {
          spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true })
        } else {
          proc.kill('SIGKILL')
        }
      } catch {
        // ignore
      }
      resolveWait()
    }, graceMs)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolveWait()
    })
    try {
      proc.kill('SIGTERM')
    } catch {
      // ignore
    }
  })
}

export class CodexRuntimeAdapter implements RuntimeAdapter {
  readonly kind = 'codex' as const
  private readonly sessions = new Map<string, CodexLiveSession>()
  private readonly executable: string
  private readonly backend: 'app-server' | 'oar'
  private readonly useCliOverrides: boolean
  private readonly graceShutdownMs: number

  constructor(options: CodexAdapterOptions = {}) {
    this.executable = options.executable ?? 'codex'
    this.backend = options.backend ?? 'app-server'
    this.useCliOverrides = options.useCliOverrides ?? true
    this.graceShutdownMs = options.graceShutdownMs ?? 3_000
  }

  async probe(profile?: RuntimeProfile): Promise<RuntimeProbeResult> {
    const exe = profile?.executable ?? this.executable
    const checkedAt = new Date().toISOString()
    try {
      const { stdout } = await execFileAsync(exe, ['--version'], {
        shell: process.platform === 'win32',
        windowsHide: true,
        timeout: 8_000,
      })
      const version = stdout.trim()
      return {
        runtime: 'codex',
        available: true,
        version,
        authenticated: true,
        executable: exe,
        mode: this.backend,
        capabilities: ['persistent-thread', 'thread-resume', 'turn-steer', 'cli-config-override', 'mcp-stdio'],
        checkedAt,
      }
    } catch (error) {
      return {
        runtime: 'codex',
        available: false,
        executable: exe,
        mode: this.backend,
        capabilities: [],
        guidance: `Codex CLI ("${exe}") unavailable: ${error instanceof Error ? error.message : String(error)}. Install @openai/codex and run "codex login".`,
        checkedAt,
      }
    }
  }

  async materialize(req: MaterializeRequest): Promise<MaterializedRuntime> {
    const codexDir = join(req.runtimeDir, 'codex')
    await mkdir(codexDir, { recursive: true })

    const sandbox: CodexSandboxMode =
      req.role.config.runtime.options?.codex?.sandbox ??
      (req.role.config.capabilities.fs === 'write' ? 'workspace-write' : 'read-only')
    const approvalPolicy: CodexApprovalPolicy = req.role.config.runtime.options?.codex?.approvalPolicy ?? 'never'

    const mcpServers = buildCodexMcpServersMap(req.role.mcp, req.bridge)
    const cliOverrides = buildCodexCliOverrides(mcpServers)

    const preview = [
      `# Materialized Codex Runtime (${this.backend})`,
      `# Source packHash: ${req.role.packHash}`,
      `cwd = ${JSON.stringify(req.worktreePath)}`,
      `sandbox = ${JSON.stringify(sandbox)}`,
      `approvalPolicy = ${JSON.stringify(approvalPolicy)}`,
      `model = ${JSON.stringify(req.member.modelOverride ?? req.role.config.runtime.model?.codex ?? '')}`,
      `cli_overrides = ${JSON.stringify(cliOverrides)}`,
    ].join('\n')

    await writeFile(join(codexDir, 'materialized.meta.json'), JSON.stringify({
      packHash: req.role.packHash,
      sandbox,
      approvalPolicy,
      worktreePath: req.worktreePath,
      mcpNames: Object.keys(mcpServers),
    }, null, 2), 'utf8')

    return {
      runtime: 'codex',
      packHash: req.role.packHash,
      runtimeDir: codexDir,
      configPreview: preview,
      managedWorktreePaths: [],
      metadata: {
        sandbox,
        approvalPolicy,
        worktreePath: req.worktreePath,
        stableInstructions: req.stableInstructions,
        mcpServers,
        cliOverrides,
      },
    }
  }

  async start(req: StartRequest): Promise<RuntimeSession> {
    const meta = req.materialized.metadata
    const worktreePath = String(meta.worktreePath ?? req.team.workspacePath)
    const sandbox = (meta.sandbox as CodexSandboxMode | undefined) ?? 'read-only'
    const approvalPolicy = (meta.approvalPolicy as CodexApprovalPolicy | undefined) ?? 'never'
    const stableInstructions = String(meta.stableInstructions ?? req.role.charterContent)
    const mcpServers = buildCodexMcpServersMap(req.role.mcp, req.bridge)
    const cliOverrides = this.useCliOverrides ? buildCodexCliOverrides(mcpServers) : []
    const model = req.member.modelOverride || req.role.config.runtime.model?.codex || undefined

    const args = ['app-server', '--stdio', ...cliOverrides]
    const proc = spawnCodexProcess(this.executable, args, worktreePath)
    const now = new Date().toISOString()

    const session: CodexLiveSession = {
      id: `codex-${randomUUID()}`,
      runtime: 'codex',
      memberId: req.member.id,
      proc,
      queue: new AsyncEventQueue<RuntimeEvent>(),
      pending: new Map(),
      nextRpcId: 1,
      state: 'idle',
      ...(req.resumeBinding ? { binding: req.resumeBinding } : {}),
      startedAt: now,
      lastActivityAt: now,
      buffer: '',
      disposed: false,
    }

    this.attachProcessListeners(session)
    this.sessions.set(session.id, session)

    // 1. JSON-RPC initialize handshake
    await this.rpcCall(session, 'initialize', {
      clientInfo: { name: 'dsh-team-buddy', version: '0.1.0' },
      capabilities: {},
    })
    this.rpcNotify(session, 'initialized', {})

    // 2. Start or resume persistent thread (never passing `input`/`effort` to thread/resume)
    if (req.resumeBinding?.threadId) {
      const resumed = (await this.rpcCall(session, 'thread/resume', {
        threadId: req.resumeBinding.threadId,
        cwd: worktreePath,
        developerInstructions: stableInstructions,
        ...(model ? { model } : {}),
        approvalPolicy,
        sandbox,
        config: { mcp_servers: mcpServers },
        excludeTurns: true,
      })) as CodexThreadStartResponse
      const threadId = resumed?.thread?.id ?? req.resumeBinding.threadId
      session.binding = {
        runtime: 'codex',
        threadId,
        ...(resumed?.thread?.path ? { nativeStorage: resumed.thread.path } : {}),
      }
    } else {
      const started = (await this.rpcCall(session, 'thread/start', {
        cwd: worktreePath,
        developerInstructions: stableInstructions,
        ...(model ? { model } : {}),
        approvalPolicy,
        sandbox,
        ephemeral: false,
        config: { mcp_servers: mcpServers },
      })) as CodexThreadStartResponse
      session.binding = {
        runtime: 'codex',
        threadId: started.thread.id,
        ...(started.thread.path ? { nativeStorage: started.thread.path } : {}),
      }
    }

    session.queue.push({ type: 'binding', runtimeRef: session.binding })
    session.queue.push({ type: 'status', state: 'idle' })
    return session
  }

  async deliver(session: RuntimeSession, batch: DeliveryBatch, mode: 'queue' | 'steer'): Promise<DeliveryReceipt> {
    const live = this.requireLive(session.id)
    const threadId = live.binding?.threadId
    if (!threadId) {
      throw new Error('Codex session has no bound threadId')
    }

    live.lastActivityAt = new Date().toISOString()
    live.activeRunId = batch.runId
    live.finalAnswerCandidate = undefined
    live.fallbackAnswerCandidate = undefined

    if (mode === 'steer' && live.activeTurnId) {
      await this.rpcCall(live, 'turn/steer', {
        threadId,
        expectedTurnId: live.activeTurnId,
        input: [{ type: 'text', text: batch.prompt }],
      })
      return { deliveryId: batch.deliveryId, accepted: true, mode: 'steer', nativeTurnId: live.activeTurnId }
    }

    live.state = 'running'
    live.queue.push({ type: 'status', state: 'running' })
    const res = (await this.rpcCall(live, 'turn/start', {
      threadId,
      input: [{ type: 'text', text: batch.prompt }],
    })) as CodexTurnStartResponse
    const nativeTurnId = res?.turn?.id ?? res?.turnId
    if (nativeTurnId) live.activeTurnId = nativeTurnId
    return {
      deliveryId: batch.deliveryId,
      accepted: true,
      mode: 'queue',
      ...(nativeTurnId ? { nativeTurnId } : {}),
    }
  }

  async cancel(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live || !live.binding?.threadId) return
    try {
      await this.rpcCall(live, 'turn/interrupt', {
        threadId: live.binding.threadId,
        ...(live.activeTurnId ? { turnId: live.activeTurnId } : {}),
      })
    } catch {
      await terminateProcessTree(live.proc, this.graceShutdownMs)
    }
  }

  async dispose(session: RuntimeSession): Promise<void> {
    const live = this.sessions.get(session.id)
    if (!live) return
    live.disposed = true
    this.sessions.delete(session.id)
    for (const p of live.pending.values()) {
      p.reject(new Error('Codex session disposed'))
    }
    live.pending.clear()
    await terminateProcessTree(live.proc, this.graceShutdownMs)
    live.queue.close()
  }

  events(session: RuntimeSession): AsyncIterable<RuntimeEvent> {
    return this.requireLive(session.id).queue
  }

  snapshot(session: RuntimeSession): RuntimeSnapshot {
    const live = this.requireLive(session.id)
    return {
      runtime: 'codex',
      sessionId: live.id,
      state: live.state,
      ...(live.binding ? { binding: live.binding } : {}),
      ...(live.activeRunId ? { activeRunId: live.activeRunId } : {}),
      startedAt: live.startedAt,
      lastActivityAt: live.lastActivityAt,
    }
  }

  private requireLive(sessionId: string): CodexLiveSession {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(`Unknown Codex session: ${sessionId}`)
    return live
  }

  private attachProcessListeners(session: CodexLiveSession): void {
    session.proc.stdout?.setEncoding('utf8')
    session.proc.stdout?.on('data', (chunk: string) => {
      session.buffer += chunk
      while (true) {
        const nl = session.buffer.indexOf('\n')
        if (nl === -1) break
        const line = session.buffer.slice(0, nl).trim()
        session.buffer = session.buffer.slice(nl + 1)
        if (!line) continue
        this.handleIncomingLine(session, line)
      }
    })

    session.proc.on('exit', (code, signal) => {
      if (session.disposed) return
      const err = classifyRuntimeError(
        new Error(`codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`),
        'transport',
      )
      for (const p of session.pending.values()) p.reject(new Error(err.message))
      session.pending.clear()
      session.state = 'error'
      session.queue.push({ type: 'error', error: err })
      session.queue.close()
    })
  }

  private handleIncomingLine(session: CodexLiveSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    if (typeof msg.id === 'number' && !msg.method) {
      const pending = session.pending.get(msg.id)
      if (!pending) return
      session.pending.delete(msg.id)
      if (msg.error) {
        const errObj = msg.error as { message?: string }
        pending.reject(new Error(errObj.message ?? 'Codex JSON-RPC error'))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    const method = typeof msg.method === 'string' ? msg.method : ''
    const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
    session.lastActivityAt = new Date().toISOString()

    switch (method) {
      case 'turn/started': {
        const turn = params.turn as { id?: string } | undefined
        if (turn?.id) session.activeTurnId = turn.id
        session.state = 'running'
        session.queue.push({ type: 'status', state: 'running' })
        break
      }
      case 'item/started': {
        const item = params.item as { id?: string; type?: string; name?: string } | undefined
        if (item && item.type && item.type !== 'agentMessage') {
          session.queue.push({
            type: 'tool.call',
            id: item.id ?? randomUUID(),
            name: item.name ?? item.type,
            inputDigest: item.type,
          })
        }
        break
      }
      case 'item/completed': {
        const item = params.item as {
          id?: string
          type?: string
          phase?: string | null
          text?: string
          status?: string
        } | undefined
        if (!item) break
        if (item.type === 'agentMessage' && typeof item.text === 'string') {
          if (item.phase === 'final_answer') {
            session.finalAnswerCandidate = item.text
          } else if (item.phase === null || item.phase === undefined) {
            session.fallbackAnswerCandidate = item.text
          }
        } else if (item.type) {
          session.queue.push({
            type: 'tool.result',
            id: item.id ?? randomUUID(),
            ok: item.status !== 'failed',
            summary: item.type,
          })
        }
        break
      }
      case 'thread/tokenUsage/updated': {
        const usage = params.tokenUsage as { inputTokens?: number; outputTokens?: number } | undefined
        if (usage) {
          session.queue.push({
            type: 'usage',
            ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
            ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
          })
        }
        break
      }
      case 'turn/completed': {
        const finalText = session.finalAnswerCandidate ?? session.fallbackAnswerCandidate ?? ''
        session.activeTurnId = undefined
        session.activeRunId = undefined
        session.state = 'idle'
        session.queue.push({ type: 'message.final', text: finalText })
        session.queue.push({ type: 'status', state: 'idle' })
        break
      }
      default:
        break
    }
  }

  private rpcCall(session: CodexLiveSession, method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = session.nextRpcId++
    return new Promise((resolveCall, rejectCall) => {
      session.pending.set(id, { resolve: resolveCall, reject: rejectCall })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      session.proc.stdin?.write(`${payload}\n`, err => {
        if (err) {
          session.pending.delete(id)
          rejectCall(err)
        }
      })
    })
  }

  private rpcNotify(session: CodexLiveSession, method: string, params: Record<string, unknown>): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params })
    session.proc.stdin?.write(`${payload}\n`)
  }
}
