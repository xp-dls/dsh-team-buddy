/**
 * Stdio MCP server (`team-bridge`) injected exclusively into external runtimes
 * (Codex and Antigravity). Forwards `tc_*` tool calls to DSH Host's loopback
 * HTTP endpoint using the session-scoped Bearer token from `TC_BRIDGE_TOKEN`.
 */

import type { Readable, Writable } from 'node:stream'
import { TC_TOOL_SCHEMAS } from './schemas.js'

export interface BridgeClientConfig {
  readonly endpoint: string
  readonly memberId: string
  readonly token: string
  readonly allowedTools?: readonly string[]
  readonly fetchImpl?: typeof fetch
}

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
])

export class TeamBridgeMcpServer {
  private readonly allowedSet: ReadonlySet<string> | undefined
  private readonly fetchFn: typeof fetch
  private buffer = ''
  private draining = false

  constructor(private readonly config: BridgeClientConfig) {
    this.allowedSet = config.allowedTools ? new Set(config.allowedTools) : undefined
    this.fetchFn = config.fetchImpl ?? fetch
  }

  attach(input: Readable, output: Writable): void {
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      this.buffer += chunk
      void this.drainBuffer(output)
    })
  }

  private async drainBuffer(output: Writable): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (true) {
        const nlIdx = this.buffer.indexOf('\n')
        if (nlIdx === -1) break
        const line = this.buffer.slice(0, nlIdx).trim()
        this.buffer = this.buffer.slice(nlIdx + 1)
        if (!line) continue
        // Skip LSP/Content-Length headers if a client sends header-framed JSON-RPC.
        if (line.toLowerCase().startsWith('content-length:')) continue
        let req: JsonRpcRequest
        try {
          req = JSON.parse(line) as JsonRpcRequest
        } catch {
          continue
        }
        const response = await this.handleMessage(req)
        if (response !== undefined) {
          output.write(`${JSON.stringify(response)}\n`)
        }
      }
    } finally {
      this.draining = false
      if (this.buffer.includes('\n')) {
        void this.drainBuffer(output)
      }
    }
  }

  async handleMessage(req: JsonRpcRequest): Promise<Record<string, unknown> | undefined> {
    if (!req || typeof req.method !== 'string') {
      return undefined
    }
    // Per JSON-RPC 2.0, notifications (messages without `id` or `notifications/*`) MUST NOT receive a response.
    if (req.id === undefined || req.method.startsWith('notifications/')) {
      return undefined
    }

    const id = req.id

    if (req.method === 'initialize') {
      const requestedVersion =
        typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion.trim() : ''
      const protocolVersion =
        requestedVersion && SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : '2024-11-05'
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'dsh-team-craft-bridge',
            version: '0.1.0',
          },
        },
      }
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }

    if (req.method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } }
    }

    if (req.method === 'resources/templates/list') {
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } }
    }

    if (req.method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } }
    }

    if (req.method === 'logging/setLevel') {
      return { jsonrpc: '2.0', id, result: {} }
    }

    if (req.method === 'tools/list') {
      const tools = TC_TOOL_SCHEMAS
        .filter(t => !this.allowedSet || this.allowedSet.has(t.name))
        .map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            readOnlyHint: !t.mutating,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        }))
      return { jsonrpc: '2.0', id, result: { tools } }
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {}
      const toolName = typeof params.name === 'string' ? params.name : ''
      const args = (typeof params.arguments === 'object' && params.arguments !== null
        ? params.arguments
        : {}) as Record<string, unknown>

      if (this.allowedSet && !this.allowedSet.has(toolName)) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'bridge/tool-forbidden', message: `Tool "${toolName}" is not allowed` } }) }],
          },
        }
      }

      try {
        const resp = await this.fetchFn(`${this.config.endpoint}/tools/call`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.config.token}`,
          },
          body: JSON.stringify({
            memberId: this.config.memberId,
            toolName,
            args,
          }),
        })

        const payload = (await resp.json()) as { ok?: boolean; value?: unknown; error?: unknown }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: !resp.ok || payload.ok === false,
            content: [{ type: 'text', text: JSON.stringify(payload) }],
          },
        }
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error: {
                    code: 'bridge/unreachable',
                    message: error instanceof Error ? error.message : String(error),
                  },
                }),
              },
            ],
          },
        }
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    }
  }
}
