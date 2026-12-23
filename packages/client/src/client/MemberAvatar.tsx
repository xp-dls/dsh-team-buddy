import React from 'react'
import type { Member, RuntimeKind } from '@dsh-team-buddy/dsh-team-buddy/shared'
import { HUMAN_AVATAR_DATA_URI, MEMBER_AVATAR_DATA_URIS, SYSTEM_AVATAR_DATA_URI } from './avatar-assets.js'
import { HarnessIcon } from './HarnessIcon.js'
import { formatRuntime, useI18n, type I18nKey } from './i18n.js'
import styles from './styles.module.css'

export type MemberAvatarId =
  | 'cyber-cat'
  | 'fox'
  | 'panda'
  | 'alpaca'
  | 'penguin'
  | 'deer'
  | 'bunny'
  | 'otter'

export interface MemberAvatarPreset {
  readonly id: MemberAvatarId
  readonly labelKey: I18nKey
  readonly src: string
}

export const MEMBER_AVATAR_PRESETS: readonly MemberAvatarPreset[] = [
  { id: 'cyber-cat', labelKey: 'avatarCyberCat', src: MEMBER_AVATAR_DATA_URIS['cyber-cat'] },
  { id: 'fox', labelKey: 'avatarFox', src: MEMBER_AVATAR_DATA_URIS.fox },
  { id: 'panda', labelKey: 'avatarPanda', src: MEMBER_AVATAR_DATA_URIS.panda },
  { id: 'alpaca', labelKey: 'avatarAlpaca', src: MEMBER_AVATAR_DATA_URIS.alpaca },
  { id: 'penguin', labelKey: 'avatarPenguin', src: MEMBER_AVATAR_DATA_URIS.penguin },
  { id: 'deer', labelKey: 'avatarDeer', src: MEMBER_AVATAR_DATA_URIS.deer },
  { id: 'bunny', labelKey: 'avatarBunny', src: MEMBER_AVATAR_DATA_URIS.bunny },
  { id: 'otter', labelKey: 'avatarOtter', src: MEMBER_AVATAR_DATA_URIS.otter },
]

const VALID_AVATAR_IDS = new Set<string>(MEMBER_AVATAR_PRESETS.map(p => p.id))

const LEGACY_AVATAR_ALIASES: Readonly<Record<string, MemberAvatarId>> = {
  cat: 'cyber-cat',
  bot: 'cyber-cat',
  shiba: 'fox',
  bear: 'otter',
  chick: 'deer',
  frog: 'panda',
}

function hashString(input: string): number {
  let h = 0
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0
  }
  return h
}

export function resolveMemberAvatarId(
  member?: Pick<Member, 'id' | 'handle' | 'roleId' | 'avatar'>,
  toneIdx?: number,
): MemberAvatarId {
  if (member?.avatar) {
    if (VALID_AVATAR_IDS.has(member.avatar)) {
      return member.avatar as MemberAvatarId
    }
    const aliased = LEGACY_AVATAR_ALIASES[member.avatar]
    if (aliased) return aliased
  }
  if (toneIdx !== undefined && toneIdx >= 0) {
    return MEMBER_AVATAR_PRESETS[toneIdx % MEMBER_AVATAR_PRESETS.length]!.id
  }
  const seed = `${member?.handle ?? ''}:${member?.roleId ?? ''}:${member?.id ?? ''}`
  return MEMBER_AVATAR_PRESETS[hashString(seed) % MEMBER_AVATAR_PRESETS.length]!.id
}

export function getMemberAvatarPreset(id: MemberAvatarId): MemberAvatarPreset {
  return MEMBER_AVATAR_PRESETS.find(p => p.id === id) ?? MEMBER_AVATAR_PRESETS[0]!
}

export interface MemberAvatarProps {
  readonly kind?: 'member' | 'human' | 'system'
  readonly avatarId?: MemberAvatarId
  readonly runtime?: RuntimeKind
  readonly size?: number
  readonly toneIdx?: number
  readonly showRuntimeBadge?: boolean
  readonly title?: string
}

export function MemberAvatar({
  kind = 'member',
  avatarId = 'cyber-cat',
  runtime,
  size = 32,
  toneIdx,
  showRuntimeBadge = true,
  title,
}: MemberAvatarProps): React.ReactElement {
  const { t } = useI18n()
  const preset = getMemberAvatarPreset(avatarId)
  const radius = Math.max(7, Math.round(size * 0.24))
  const badgeBoxSize = size >= 32 ? 16 : 14
  const badgeIconSize = size >= 32 ? 11 : 10

  const imgSrc =
    kind === 'human'
      ? HUMAN_AVATAR_DATA_URI
      : kind === 'system'
        ? SYSTEM_AVATAR_DATA_URI
        : preset.src

  return (
    <span
      className={styles.tbAvatarWrap}
      style={{ width: size, height: size }}
      title={title}
      data-member-avatar={kind === 'member' ? avatarId : kind}
      {...(toneIdx !== undefined ? { 'data-member-color': String(toneIdx) } : {})}
    >
      <span
        className={styles.tbAvatarImgTile}
        style={{ width: size, height: size, borderRadius: radius }}
      >
        <img
          src={imgSrc}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          className={styles.tbAvatarImg}
        />
      </span>
      {kind === 'member' && runtime && showRuntimeBadge && (
        <span
          className={styles.tbAvatarRuntimeBadge}
          style={{ width: badgeBoxSize, height: badgeBoxSize }}
          title={formatRuntime(t, runtime)}
        >
          <HarnessIcon runtime={runtime} size={badgeIconSize} title={formatRuntime(t, runtime)} />
        </span>
      )}
    </span>
  )
}

export interface MemberAvatarPickerProps {
  readonly value: MemberAvatarId
  readonly runtime?: RuntimeKind
  readonly onChange: (next: MemberAvatarId) => void
}

export function MemberAvatarPicker({ value, runtime, onChange }: MemberAvatarPickerProps): React.ReactElement {
  const { t } = useI18n()
  return (
    <div className={styles.tbAvatarPickerGrid} role="radiogroup" aria-label={t('memberAvatarLabel')}>
      {MEMBER_AVATAR_PRESETS.map(preset => {
        const selected = value === preset.id
        const label = t(preset.labelKey)
        return (
          <button
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            className={`${styles.tbAvatarPickerItem} ${selected ? styles.tbAvatarPickerItemActive : ''}`}
            onClick={() => onChange(preset.id)}
          >
            <MemberAvatar
              kind="member"
              avatarId={preset.id}
              runtime={runtime}
              size={40}
              showRuntimeBadge={Boolean(runtime)}
            />
            <span className={styles.tbAvatarPickerLabel}>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
