/**
 * Host-side loopback HTTP server for external `team-bridge` stdio MCP processes.
 *
 * Security & Lifecycle:
 * - Binds strictly to `127.0.0.1:0` (random ephemeral loopback port).
 * - Issues 256-bit Session-scoped Bearer tokens valid across the full RuntimeSession
 *   process lifetime (multiple runs), invalidated immediately on dispose/crash/revocation.
 * - Verifies member eligibility (not paused/archived), enforces active-run checks on
 *   mutating tools, and applies per-member rate limiting.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ToolResult } from '@dsh-team-buddy/dsh-team-buddy/shared'

export interface SessionTokenRecord {
  readonly token: string
  readonly teamId: string
  readonly memberId: string
  readonly runtimeSessionId: string
  readonly allowedTools: ReadonlySet<string>
  readonly issuedAt: number
}

export type BridgeToolDispatcher = (params: {
  teamId: string
  memberId: string
  runtimeSessionId: string
  toolName: string
  args: Readonly<Record<string, unknown>>
}) => Promise<ToolResult>

export interface BridgeServerOptions {
  readonly dispatch: BridgeToolDispatcher
  readonly canMemberExecute: (memberId: string, toolName: string) => { allowed: boolean; reason?: string }
  readonly maxRequestsPerMinute?: number
}

const WRITE_TOOLS = new Set([
  'tb_post',
  'tb_reply',
  'tb_dm',
  'tb_task_claim',
  'tb_task_update',
  'tb_handoff',
])

export class TeamBridgeServer {
  private server: Server | undefined
  private endpointUrl: string | undefined
  private readonly tokens = new Map<string, SessionTokenRecord>()
  private readonly rateBuckets = new Map<string, { windowStart: number; count: number }>()
  private readonly maxPerMinute: number

  constructor(private readonly options: BridgeServerOptions) {
    this.maxPerMinute = options.maxRequestsPerMinute ?? 120
  }

  get endpoint(): string | undefined {
    return this.endpointUrl
  }

  async start(): Promise<string> {
    if (this.endpointUrl) return this.endpointUrl
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    await new Promise<void>((resolveStart, rejectStart) => {
      this.server!.once('error', rejectStart)
      this.server!.listen(0, '127.0.0.1', () => {
        this.server!.off('error', rejectStart)
        resolveStart()
      })
    })
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind TeamBridgeServer to loopback TCP port')
    }
    this.endpointUrl = `http://127.0.0.1:${addr.port}`
    return this.endpointUrl
  }

  async stop(): Promise<void> {
    this.tokens.clear()
    this.rateBuckets.clear()
    if (!this.server) return
    const srv = this.server
    this.server = undefined
    this.endpointUrl = undefined
    await new Promise<void>(resolveStop => {
      srv.close(() => resolveStop())
    })
  }

  issueSessionToken(params: {
    teamId: string
    memberId: string
    runtimeSessionId: string
    allowedTools: readonly string[]
  }): string {
    const token = randomBytes(32).toString('hex')
    this.tokens.set(token, {
      token,
      teamId: params.teamId,
      memberId: params.memberId,
      runtimeSessionId: params.runtimeSessionId,
      allowedTools: new Set(params.allowedTools),
      issuedAt: Date.now(),
    })
    return token
  }

  revokeSessionToken(token: string): void {
    this.tokens.delete(token)
  }

  revokeMemberTokens(memberId: string): number {
    let removed = 0
    for (const [token, rec] of this.tokens.entries()) {
      if (rec.memberId === memberId) {
        this.tokens.delete(token)
        removed++
      }
    }
    return removed
  }

  private lookupToken(presented: string): SessionTokenRecord | undefined {
    const presentedBuf = Buffer.from(presented, 'utf8')
    for (const [key, rec] of this.tokens.entries()) {
      const keyBuf = Buffer.from(key, 'utf8')
      if (keyBuf.length === presentedBuf.length && timingSafeEqual(keyBuf, presentedBuf)) {
        return rec
      }
    }
    return undefined
  }

  private checkRateLimit(memberId: string): boolean {
    const now = Date.now()
    const bucket = this.rateBuckets.get(memberId)
    if (!bucket || now - bucket.windowStart >= 60_000) {
      this.rateBuckets.set(memberId, { windowStart: now, count: 1 })
      return true
    }
    if (bucket.count >= this.maxPerMinute) return false
    bucket.count++
    return true
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/health') {
      sendJson(res, 200, { ok: true, activeSessions: this.tokens.size })
      return
    }

    if (req.method !== 'POST' || (req.url !== '/tools/call' && req.url !== '/tools/list')) {
      sendJson(res, 404, { ok: false, error: { code: 'bridge/not-found', message: 'Endpoint not found' } })
      return
    }

    const authHeader = req.headers.authorization ?? ''
    if (!authHeader.startsWith('Bearer ')) {
      sendJson(res, 401, { ok: false, error: { code: 'bridge/unauthorized', message: 'Missing Bearer session token' } })
      return
    }
    const tokenRecord = this.lookupToken(authHeader.slice('Bearer '.length).trim())
    if (!tokenRecord) {
      sendJson(res, 401, { ok: false, error: { code: 'bridge/invalid-token', message: 'Session token is invalid or revoked' } })
      return
    }

    if (!this.checkRateLimit(tokenRecord.memberId)) {
      sendJson(res, 429, { ok: false, error: { code: 'bridge/rate-limited', message: 'Member bridge rate limit exceeded' } })
      return
    }

    if (req.url === '/tools/list') {
      sendJson(res, 200, { ok: true, value: { tools: [...tokenRecord.allowedTools] } })
      return
    }

    let body: { memberId?: string; toolName?: string; args?: Record<string, unknown> }
    try {
      const raw = await readBody(req, 1024 * 1024)
      body = JSON.parse(raw) as typeof body
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'bridge/bad-request', message: 'Invalid JSON request body' } })
      return
    }

    if (body.memberId && body.memberId !== tokenRecord.memberId) {
      sendJson(res, 403, { ok: false, error: { code: 'bridge/member-mismatch', message: 'Token does not belong to claimed memberId' } })
      return
    }

    const toolName = body.toolName ?? ''
    if (!tokenRecord.allowedTools.has(toolName)) {
      sendJson(res, 403, { ok: false, error: { code: 'bridge/tool-forbidden', message: `Tool "${toolName}" is not permitted for this member` } })
      return
    }

    const check = this.options.canMemberExecute(tokenRecord.memberId, toolName)
    if (!check.allowed) {
      const code = WRITE_TOOLS.has(toolName) ? 'bridge/write-not-allowed' : 'bridge/member-blocked'
      sendJson(res, 403, { ok: false, error: { code, message: check.reason ?? 'Member cannot execute tool in current state' } })
      return
    }

    try {
      const result = await this.options.dispatch({
        teamId: tokenRecord.teamId,
        memberId: tokenRecord.memberId,
        runtimeSessionId: tokenRecord.runtimeSessionId,
        toolName,
        args: body.args ?? {},
      })
      sendJson(res, 200, result)
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: {
          code: 'bridge/internal',
          message: error instanceof Error ? error.message : String(error),
        },
      })
    }
  }
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        rejectBody(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectBody)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const data = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
  })
  res.end(data)
}
