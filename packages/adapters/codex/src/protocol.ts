/**
 * Codex app-server v2 JSON-RPC protocol types (aligned with `.tmp/codex-protocol/v2/*.json`).
 * Note: `thread/resume` intentionally omits `input` and `effort`, which belong to `turn/start`.
 */

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'never'

export interface CodexUserInputText {
  readonly type: 'text'
  readonly text: string
}

export interface CodexThreadStartParams {
  readonly cwd?: string | null
  readonly baseInstructions?: string | null
  readonly developerInstructions?: string | null
  readonly model?: string | null
  readonly approvalPolicy?: CodexApprovalPolicy | null
  readonly sandbox?: CodexSandboxMode | null
  readonly ephemeral?: boolean | null
  readonly config?: Readonly<Record<string, unknown>> | null
}

export interface CodexThreadStartResponse {
  readonly thread: {
    readonly id: string
    readonly path?: string | null
  }
}

export interface CodexThreadResumeParams {
  readonly threadId: string
  readonly cwd?: string | null
  readonly baseInstructions?: string | null
  readonly developerInstructions?: string | null
  readonly model?: string | null
  readonly approvalPolicy?: CodexApprovalPolicy | null
  readonly sandbox?: CodexSandboxMode | null
  readonly config?: Readonly<Record<string, unknown>> | null
  readonly excludeTurns?: boolean
}

export interface CodexTurnStartParams {
  readonly threadId: string
  readonly input: readonly CodexUserInputText[]
  readonly cwd?: string | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly approvalPolicy?: CodexApprovalPolicy | null
}

export interface CodexTurnStartResponse {
  readonly turn?: { readonly id: string }
  readonly turnId?: string
}

export interface CodexTurnSteerParams {
  readonly threadId: string
  readonly expectedTurnId: string
  readonly input: readonly CodexUserInputText[]
}

export interface CodexTurnInterruptParams {
  readonly threadId: string
  readonly turnId?: string
}

export interface CodexMcpServerSpec {
  readonly command?: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly url?: string
  readonly headers?: Readonly<Record<string, string>>
}
