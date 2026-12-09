/**
 * Preset-private skill router for DSH Team Buddy members.
 * Mounted inside each member preset's nested `isolate: { skills: true }` group
 * so Host-global skills never leak into role-scoped member sessions.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {
  SkillCandidate,
  SkillProvider,
  SkillProviderControl,
  SkillProviderObservation,
  SkillRegistry,
  SkillViewOptions,
} from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'

export const name = 'team-buddy-member-skills'
export const inject = ['skills']

const routerKey = Symbol.for('@dsh-team-buddy/dsh-team-buddy/skill-router')
type RoutedSkillRegistry = SkillRegistry & { [routerKey]?: TeamBuddySkillRouter }

export interface MemberSkillMountConfig {
  readonly skillDirs: readonly string[]
  readonly allow?: readonly string[]
}

export interface MemberSkillMountHandle {
  readonly update: (allow: readonly string[] | undefined) => void
  readonly dispose: () => void
}

export function apply(ctx: Context): void {
  const registry = ctx.skills as RoutedSkillRegistry
  if (registry[routerKey] !== undefined) {
    throw new Error('Team Buddy skill router is already mounted in this isolated skills registry')
  }
  let router!: TeamBuddySkillRouter
  registry.registerProvider(control => {
    router = new TeamBuddySkillRouter(control)
    return router
  })
  Object.defineProperty(registry, routerKey, { configurable: true, value: router })
  ctx.effect(() => () => {
    if (registry[routerKey] === router) Reflect.deleteProperty(registry, routerKey)
    router.dispose()
  })
}

export function mountMemberSkillRoots(
  agentCtx: Context,
  agentPresets: Context['agentPresets'],
  config: MemberSkillMountConfig,
): MemberSkillMountHandle | undefined {
  const registry = agentPresets.serviceFor({ ctx: agentCtx }, 'skills') as RoutedSkillRegistry | undefined
  return registry?.[routerKey]?.mount(agentCtx, config)
}

interface MountedEntry {
  readonly provider: MemberScopedSkillProvider
  readonly controller: AbortController
}

class TeamBuddySkillRouter implements SkillProvider {
  readonly name = 'team-buddy-role-skills'
  private readonly mounted = new Map<Context, MountedEntry>()

  constructor(private readonly control: SkillProviderControl) {}

  mount(agentCtx: Context, config: MemberSkillMountConfig): MemberSkillMountHandle {
    this.unmount(agentCtx)
    const controller = new AbortController()
    const provider = new MemberScopedSkillProvider(
      agentCtx,
      { signal: controller.signal, invalidate: this.control.invalidate },
      config,
    )
    const entry: MountedEntry = { provider, controller }
    this.mounted.set(agentCtx, entry)
    this.control.invalidate()
    return {
      update: allow => {
        if (this.mounted.get(agentCtx) === entry) provider.setAllow(allow)
      },
      dispose: () => this.unmount(agentCtx, entry),
    }
  }

  async list(options: Parameters<SkillProvider['list']>[0]): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    const provider = this.resolveProvider(options)
    if (!provider) return []
    const output = await provider.list(options)
    if (!('candidates' in output)) return output.map(c => this.wrap(c))
    return { candidates: output.candidates.map(c => this.wrap(c)), complete: output.complete }
  }

  async get(
    candidate: SkillCandidate,
    options: Parameters<SkillProvider['get']>[1],
  ): Promise<Awaited<ReturnType<SkillProvider['get']>>> {
    const provider = this.resolveProvider(options)
    const original = (candidate.locator as { candidate: SkillCandidate }).candidate
    if (!provider || original.provider !== provider.name) return undefined
    return provider.get(original, options)
  }

  dispose(): void {
    for (const ctx of [...this.mounted.keys()]) this.unmount(ctx)
  }

  private wrap(candidate: SkillCandidate): SkillCandidate {
    return { ...candidate, provider: this.name, locator: { candidate } }
  }

  private resolveProvider(options: Parameters<SkillProvider['list']>[0]): MemberScopedSkillProvider | undefined {
    const scope = (options as SkillViewOptions).scope as { readonly ctx?: Context } | undefined
    return scope?.ctx ? this.mounted.get(scope.ctx)?.provider : undefined
  }

  private unmount(agentCtx: Context, expected?: MountedEntry): void {
    const entry = this.mounted.get(agentCtx)
    if (!entry || (expected && entry !== expected)) return
    this.mounted.delete(agentCtx)
    entry.controller.abort(new Error('Team Buddy member skill mount disposed'))
    this.control.invalidate()
  }
}

class MemberScopedSkillProvider implements SkillProvider {
  readonly name: string
  private readonly fsProvider: FileSystemSkillProvider
  private allow: readonly string[] | undefined

  constructor(
    ctx: Context,
    private readonly control: SkillProviderControl,
    config: MemberSkillMountConfig,
  ) {
    this.allow = config.allow
    this.name = `tb-skills:${config.skillDirs.join('|')}`
    this.fsProvider = new FileSystemSkillProvider(ctx, control, {
      providerName: this.name,
      includeDefaultRoots: false,
      customSkillDirs: [...config.skillDirs],
    })
  }

  setAllow(allow: readonly string[] | undefined): void {
    this.allow = allow
    this.control.invalidate()
  }

  async list(options: Parameters<SkillProvider['list']>[0]): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    const output = await this.fsProvider.list(options)
    if (!this.allow) return output
    const allowed = new Set(this.allow)
    if (!('candidates' in output)) return output.filter(c => allowed.has(c.name))
    return { candidates: output.candidates.filter(c => allowed.has(c.name)), complete: output.complete }
  }

  async get(
    candidate: SkillCandidate,
    options: Parameters<SkillProvider['get']>[1],
  ): Promise<Awaited<ReturnType<SkillProvider['get']>>> {
    return this.fsProvider.get(candidate, options)
  }
}
