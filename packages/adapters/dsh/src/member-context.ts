/**
 * Member-scoped prompt context plugin for DSH Team Buddy members.
 * Injects the member's private space paths and bounded `memory.md` index (<= 8 KiB)
 * on every prompt assembly without leaking into ordinary DSH sessions.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

export const name = 'team-buddy-member-context'
export const inject = ['systemPrompt']

export interface MemberContextConfig {
  readonly memberId?: string
  readonly handle?: string
  readonly roleId?: string
  readonly privateDir?: string
}

const MEMORY_MAX_BYTES = 8 * 1024

export function apply(ctx: Context, config: MemberContextConfig = {}): void {
  if (!config.privateDir) return
  const privateDir = config.privateDir
  const memoryPath = join(privateDir, 'memory.md')
  const notesPath = join(privateDir, 'notes')
  const skillsPath = join(privateDir, '.agents', 'skills')

  ctx.systemPrompt.context({
    name: 'team-buddy:member-memory',
    order: 420,
    interpolate: false,
    text: () => {
      let memoryBody = ''
      try {
        const raw = readFileSync(memoryPath, 'utf8')
        const buf = Buffer.from(raw, 'utf8')
        memoryBody =
          buf.byteLength <= MEMORY_MAX_BYTES
            ? raw.trim()
            : `${buf.subarray(0, MEMORY_MAX_BYTES).toString('utf8').trim()}\n...(truncated at 8 KiB)`
      } catch {
        memoryBody = '(no memory.md yet)'
      }

      return [
        '<team-buddy-private-space>',
        `Member: @${config.handle ?? 'unknown'} (${config.memberId ?? ''}, role: ${config.roleId ?? ''})`,
        `Memory Index: ${memoryPath}`,
        `Notes Dir: ${notesPath}`,
        `Private Skills Dir: ${skillsPath}`,
        '',
        memoryBody,
        '</team-buddy-private-space>',
      ].join('\n')
    },
  })
}
