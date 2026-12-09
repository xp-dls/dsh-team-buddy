#!/usr/bin/env node
/**
 * Executable CLI entrypoint for `team-bridge` stdio MCP server.
 * Expects `--endpoint <url>` and `--member <memberId>`, with session Bearer token
 * supplied strictly via `process.env.TB_BRIDGE_TOKEN` (never CLI args).
 */

import { TeamBridgeMcpServer } from './server.js'

function parseArgs(argv: readonly string[]): { endpoint: string; memberId: string; allowedTools?: string[] } {
  let endpoint = ''
  let memberId = ''
  let allowedTools: string[] | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--endpoint' && next) {
      endpoint = next
      i++
    } else if (arg === '--member' && next) {
      memberId = next
      i++
    } else if (arg === '--tools' && next) {
      allowedTools = next.split(',').map(s => s.trim()).filter(Boolean)
      i++
    }
  }

  if (!endpoint || !memberId) {
    throw new Error('Usage: team-bridge --endpoint <http://127.0.0.1:PORT> --member <memberId> [--tools a,b]')
  }
  return { endpoint, memberId, ...(allowedTools ? { allowedTools } : {}) }
}

const token = process.env.TB_BRIDGE_TOKEN?.trim()
if (!token) {
  process.stderr.write('team-bridge: missing required TB_BRIDGE_TOKEN environment variable\n')
  process.exit(1)
}

try {
  const parsed = parseArgs(process.argv.slice(2))
  const server = new TeamBridgeMcpServer({
    endpoint: parsed.endpoint,
    memberId: parsed.memberId,
    token,
    ...(parsed.allowedTools ? { allowedTools: parsed.allowedTools } : {}),
  })
  server.attach(process.stdin, process.stdout)
} catch (error) {
  process.stderr.write(`team-bridge: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
