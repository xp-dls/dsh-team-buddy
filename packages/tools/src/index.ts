/**
 * Native DSH `tc_*` collaboration tools plugin (`@magic-agents/dsh-team-craft/tools`).
 * Registered ONLY inside dynamically constructed DSH member presets, sharing the
 * exact same Host handler and authorization logic as the external `team-bridge` MCP.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { TC_ALL_TOOL_NAMES, TC_TOOL_NAMES, type ToolResult } from '@magic-agents/dsh-team-craft/shared'
import { TC_TOOL_SCHEMAS } from '@magic-agents/dsh-team-craft/bridge'

export const name = 'team-craft-native-tools'
export const inject = ['tools']

export interface NativeToolsConfig {
  readonly only?: readonly string[]
}

export type NativeToolDispatcher = (params: {
  agentSessionId: string
  toolName: string
  args: Readonly<Record<string, unknown>>
}) => Promise<ToolResult>

const dispatcherKey = Symbol.for('@magic-agents/dsh-team-craft/native-tool-dispatcher')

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
  const known = new Set<string>(TC_ALL_TOOL_NAMES)
  const selected = config.only ? new Set(config.only) : new Set<string>(TC_TOOL_NAMES)

  for (const reqName of selected) {
    if (!known.has(reqName)) {
      throw new Error(`team-craft-tools config names an unknown tc_* tool: "${reqName}"`)
    }
  }

  for (const spec of TC_TOOL_SCHEMAS) {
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
              message: 'Team Craft Host service is not active.',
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
