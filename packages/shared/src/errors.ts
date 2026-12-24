/** Unified error codes and tool response envelopes. */

export type RuntimeErrorCategory =
  | 'unavailable'
  | 'auth'
  | 'protocol'
  | 'transport'
  | 'rate-limit'
  | 'timeout'
  | 'permission'
  | 'cancelled'
  | 'context'
  | 'internal'

export interface RuntimeError {
  readonly category: RuntimeErrorCategory
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly recovery?: string
}

export interface ToolErrorBody {
  readonly code: string
  readonly message: string
  readonly recovery?: string
}

export type ToolResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ToolErrorBody }

export class TeamCraftError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly recovery?: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'TeamCraftError'
  }

  toToolError(): ToolErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.recovery === undefined ? {} : { recovery: this.recovery }),
    }
  }
}

export function okResult<T>(value: T): ToolResult<T> {
  return { ok: true, value }
}

export function errResult(code: string, message: string, recovery?: string): ToolResult<never> {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(recovery === undefined ? {} : { recovery }),
    },
  }
}

export function classifyRuntimeError(error: unknown, fallbackCategory: RuntimeErrorCategory = 'internal'): RuntimeError {
  if (error instanceof TeamCraftError) {
    return {
      category: fallbackCategory,
      code: error.code,
      message: error.message,
      retryable: fallbackCategory === 'transport' || fallbackCategory === 'rate-limit',
      ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    }
  }
  const msg = error instanceof Error ? error.message : String(error)
  const lower = msg.toLowerCase()
  if (lower.includes('enoent') || lower.includes('not found') || lower.includes('not installed')) {
    return { category: 'unavailable', code: 'runtime/unavailable', message: msg, retryable: false, recovery: 'Install the runtime CLI and click Re-probe in Settings -> Health.' }
  }
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('login') || lower.includes('auth')) {
    return { category: 'auth', code: 'runtime/auth', message: msg, retryable: false, recovery: 'Authenticate the runtime CLI and retry.' }
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('quota')) {
    return { category: 'rate-limit', code: 'runtime/rate-limit', message: msg, retryable: true, recovery: 'Wait for rate limit window to reset.' }
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return { category: 'timeout', code: 'runtime/timeout', message: msg, retryable: true, recovery: 'Retry or inspect long-running command.' }
  }
  if (lower.includes('abort') || lower.includes('cancel')) {
    return { category: 'cancelled', code: 'runtime/cancelled', message: msg, retryable: false }
  }
  if (lower.includes('context') && (lower.includes('length') || lower.includes('limit') || lower.includes('window'))) {
    return { category: 'context', code: 'runtime/context-overflow', message: msg, retryable: false, recovery: 'Rebuild member session or switch to a larger-context model.' }
  }
  if (lower.includes('permission') || lower.includes('denied')) {
    return { category: 'permission', code: 'runtime/permission-denied', message: msg, retryable: false, recovery: 'Adjust RolePack capabilities or approve the action in Approvals.' }
  }
  return {
    category: fallbackCategory,
    code: `runtime/${fallbackCategory}`,
    message: msg,
    retryable: fallbackCategory === 'transport' || fallbackCategory === 'protocol',
  }
}
