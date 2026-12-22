import type { Member } from '@dsh-team-buddy/dsh-team-buddy/shared'

export const MEMBER_TONE_COUNT = 7

/**
 * Deterministically assigns each project member one of 7 color slots (0..6),
 * exhausting all 7 distinct colors in creation order before repeating.
 */
export function buildMemberColorIndexMap(members: readonly Member[]): ReadonlyMap<string, number> {
  const ordered = [...members].sort((a, b) => {
    const byCreated = a.createdAt.localeCompare(b.createdAt)
    return byCreated !== 0 ? byCreated : a.id.localeCompare(b.id)
  })
  const map = new Map<string, number>()
  ordered.forEach((m, idx) => {
    map.set(m.handle.toLowerCase(), idx % MEMBER_TONE_COUNT)
  })
  return map
}
