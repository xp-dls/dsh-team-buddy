/**
 * Stdio MCP server (`team-bridge`) injected exclusively into external runtimes
 * (Codex and Antigravity). Forwards `tb_*` tool calls to DSH Host's loopback
 * HTTP endpoint using the session-scoped Bearer token from `TB_BRIDGE_TOKEN`.
 */

import type { Readable, Writable } from 'node:stream'
import { TB_TOOL_SCHEMAS } from './schemas.js'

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

export class TeamBridgeMcpServer {
  private readonly allowedSet: ReadonlySet<string> | undefined
  private readonly fetchFn: typeof fetch
  private buffer = ''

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
  }

  async handleMessage(req: JsonRpcRequest): Promise<Record<string, unknown> | undefined> {
    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return undefined
    }

    const id = req.id ?? null

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'dsh-team-buddy-bridge',
            version: '0.1.0',
          },
        },
      }
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }

    if (req.method === 'tools/list') {
      const tools = TB_TOOL_SCHEMAS
        .filter(t => !this.allowedSet || this.allowedSet.has(t.name))
        .map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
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
