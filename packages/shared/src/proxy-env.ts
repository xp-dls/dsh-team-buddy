/**
 * Shared proxy environment helper for external CLI runtimes (Antigravity ACP & Codex CLI).
 *
 * - Respects any explicit `HTTP_PROXY` / `HTTPS_PROXY` environment variables first.
 * - On Windows, when no proxy env vars are set, reads the user's WinINET System Proxy
 *   (`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`) with a short cache
 *   so Go/Rust/Node child CLIs reliably use the system proxy even without TUN mode.
 * - Always ensures `NO_PROXY` / `no_proxy` bypass loopback (`127.0.0.1`, `localhost`, `::1`)
 *   so local language servers and Team Craft's loopback MCP Bridge never route through a proxy.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const WIN_PROXY_CACHE_TTL_MS = 60_000
const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1'] as const

let cachedWinProxy: { readonly url?: string; readonly checkedAt: number } | undefined

export function normalizeWindowsProxyServer(rawServer: string): string | undefined {
  const trimmed = rawServer.trim()
  if (!trimmed) return undefined
  // Handle per-scheme Windows ProxyServer syntax like "http=127.0.0.1:7890;https=127.0.0.1:7890"
  if (trimmed.includes('=')) {
    const pairs = trimmed
      .split(';')
      .map(s => s.trim())
      .filter(Boolean)
    const httpsEntry = pairs.find(p => p.toLowerCase().startsWith('https='))
    const httpEntry = pairs.find(p => p.toLowerCase().startsWith('http='))
    const chosen = (httpsEntry ?? httpEntry ?? pairs[0])?.split('=').slice(1).join('=').trim()
    if (!chosen) return undefined
    return /^[a-z]+:\/\//i.test(chosen) ? chosen : `http://${chosen}`
  }
  return /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

export function ensureLoopbackNoProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const existingRaw = env.NO_PROXY || env.no_proxy || ''
  const entries = existingRaw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const lowerSet = new Set(entries.map(e => e.toLowerCase()))
  for (const host of LOOPBACK_NO_PROXY) {
    if (!lowerSet.has(host)) {
      entries.push(host)
      lowerSet.add(host)
    }
  }
  const merged = entries.join(',')
  return {
    ...env,
    NO_PROXY: merged,
    no_proxy: merged,
  }
}

async function queryWindowsSystemProxyUrl(): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined
  const now = Date.now()
  if (cachedWinProxy && now - cachedWinProxy.checkedAt < WIN_PROXY_CACHE_TTL_MS) {
    return cachedWinProxy.url
  }
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 2_500 },
    )
    const enabledMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout)
    const proxyEnabled = enabledMatch?.[1] ? Number.parseInt(enabledMatch[1], 16) === 1 : false
    if (!proxyEnabled) {
      cachedWinProxy = { url: undefined, checkedAt: now }
      return undefined
    }
    const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout)
    const url = serverMatch?.[1] ? normalizeWindowsProxyServer(serverMatch[1]) : undefined
    cachedWinProxy = { url, checkedAt: now }
    return url
  } catch {
    cachedWinProxy = { url: undefined, checkedAt: now }
    return undefined
  }
}

/**
 * Build child-process environment for external CLI runtimes (`agy`, `codex`):
 * injects Windows WinINET System Proxy if no proxy env vars exist, and always ensures
 * loopback addresses (`127.0.0.1,localhost,::1`) are listed in `NO_PROXY`.
 */
export async function resolveExternalRuntimeEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  let env: NodeJS.ProcessEnv = { ...baseEnv }
  const hasExplicitProxy = Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)
  if (!hasExplicitProxy && process.platform === 'win32') {
    const proxyUrl = await queryWindowsSystemProxyUrl()
    if (proxyUrl) {
      env.HTTP_PROXY = proxyUrl
      env.HTTPS_PROXY = proxyUrl
    }
  }
  if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) {
    env = ensureLoopbackNoProxy(env)
  }
  return env
}
