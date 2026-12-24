/** Windows-safe path sanitization and directory boundary checks. */

import { isAbsolute, relative, resolve } from 'node:path'

const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

/**
 * Sanitize an identifier (such as `member:<uuid>` or `team:<uuid>`) into a single
 * filesystem-safe directory segment for Windows NTFS and POSIX.
 * Replaces `:` with `-` (preventing NTFS Alternate Data Stream errors) and removes unsafe chars.
 */
export function sanitizePathSegment(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new Error('Path segment must not be empty')
  }
  const replaced = trimmed
    .replaceAll(':', '-')
    .replaceAll(/[^a-zA-Z0-9._-]/g, '-')
    .replaceAll(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')

  if (replaced.length === 0 || replaced === '.' || replaced === '..') {
    throw new Error(`Invalid path segment after sanitization: "${raw}"`)
  }
  if (WINDOWS_RESERVED_NAMES.has(replaced.toLowerCase())) {
    return `tc-${replaced}`
  }
  return replaced.slice(0, 96)
}

export function memberDirName(memberId: string): string {
  return sanitizePathSegment(memberId)
}

export function teamDirName(teamId: string): string {
  return sanitizePathSegment(teamId)
}

export function sanitizeBranchSegment(raw: string): string {
  return sanitizePathSegment(raw).replaceAll('..', '-').replaceAll(/\.lock$/gi, '-lock')
}

/**
 * Ensure `candidatePath` resolves strictly inside `rootPath` (no `..` escape).
 */
export function assertInsideRoot(rootPath: string, candidatePath: string, allowEqual = false): string {
  const resolvedRoot = resolve(rootPath)
  const resolvedCandidate = resolve(candidatePath)
  const rel = relative(resolvedRoot, resolvedCandidate)
  if (rel === '') {
    if (allowEqual) return resolvedCandidate
    throw new Error(`Path "${candidatePath}" must be a descendant of "${rootPath}"`)
  }
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path traversal refused: "${candidatePath}" escapes "${rootPath}"`)
  }
  return resolvedCandidate
}
