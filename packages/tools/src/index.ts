/**
 * Native DSH `tb_*` collaboration tools plugin (`@dsh-team-buddy/dsh-team-buddy/tools`).
 * Registered ONLY inside dynamically constructed DSH member presets, sharing the
 * exact same Host handler and authorization logic as the external `team-bridge` MCP.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { TB_ALL_TOOL_NAMES, TB_TOOL_NAMES, type ToolResult } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { TB_TOOL_SCHEMAS } from '@dsh-team-buddy/dsh-team-buddy/bridge'

export const name = 'team-buddy-native-tools'
export const inject = ['tools']

export interface NativeToolsConfig {
  readonly only?: readonly string[]
}

export type NativeToolDispatcher = (params: {
  agentSessionId: string
  toolName: string
  args: Readonly<Record<string, unknown>>
}) => Promise<ToolResult>

const dispatcherKey = Symbol.for('@dsh-team-buddy/dsh-team-buddy/native-tool-dispatcher')

export function registerNativeToolDispatcher(ctx: Context, dispatcher: NativeToolDispatcher): () => void {
  const root = ctx.root as unknown as Record<symbol, NativeToolDispatcher | undefined>
  root[dispatcherKey] = dispatcher
  return () => {
    if (root[dispatcherKey] === dispatcher) {
      delete root[dispatcherKey]
    }
  }
}

function getDispatcher(ctx: Context): NativeToolDispatcher | undefined {
  const root = ctx.root as unknown as Record<symbol, NativeToolDispatcher | undefined>
  return root[dispatcherKey]
}

export function apply(ctx: Context, config: NativeToolsConfig = {}): void {
  const known = new Set<string>(TB_ALL_TOOL_NAMES)
  const selected = config.only ? new Set(config.only) : new Set<string>(TB_TOOL_NAMES)

  for (const reqName of selected) {
    if (!known.has(reqName)) {
      throw new Error(`team-buddy-tools config names an unknown tb_* tool: "${reqName}"`)
    }
  }

  for (const spec of TB_TOOL_SCHEMAS) {
    if (!selected.has(spec.name)) continue
    const definition: ToolDefinition = {
      name: spec.name,
      description: spec.description,
      parameters: spec.inputSchema as ToolDefinition['parameters'],
      isConcurrencySafe: () => !spec.mutating,
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            value: {},
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                recovery: { type: 'string' },
              },
            },
          },
          required: ['ok'],
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: JSON.stringify(value),
          },
        ],
      },
      execute: async (rawArgs, exec) => {
        const dispatch = getDispatcher(ctx)
        if (!dispatch) {
          return {
            ok: false,
            error: {
              code: 'host/unavailable',
              message: 'Team Buddy Host service is not active.',
            },
          } satisfies ToolResult
        }
        const agentSessionId = exec.agent?.id ?? ''
        const args = (typeof rawArgs === 'object' && rawArgs !== null ? rawArgs : {}) as Record<string, unknown>
        return dispatch({
          agentSessionId,
          toolName: spec.name,
          args,
        })
      },
    }
    ctx.tools.register(definition)
  }
}
