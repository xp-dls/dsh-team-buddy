import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@magic-agents/dsh-team-craft/shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      '@magic-agents/dsh-team-craft/host': resolve(__dirname, 'packages/host/src/index.ts'),
      '@magic-agents/dsh-team-craft/remote': resolve(__dirname, 'packages/host/src/remote.ts'),
      '@magic-agents/dsh-team-craft/typert': resolve(__dirname, 'packages/host/src/typert.ts'),
      '@magic-agents/dsh-team-craft/bridge': resolve(__dirname, 'packages/bridge/src/index.ts'),
      '@magic-agents/dsh-team-craft/tools': resolve(__dirname, 'packages/tools/src/index.ts'),
      '@magic-agents/dsh-team-craft/client': resolve(__dirname, 'packages/client/src/client/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/contract': resolve(__dirname, 'packages/adapters/contract/src/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/dsh': resolve(__dirname, 'packages/adapters/dsh/src/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/codex': resolve(__dirname, 'packages/adapters/codex/src/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/antigravity': resolve(__dirname, 'packages/adapters/antigravity/src/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/claude': resolve(__dirname, 'packages/adapters/claude/src/index.ts'),
      '@magic-agents/dsh-team-craft/adapters/qoder': resolve(__dirname, 'packages/adapters/qoder/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    exclude: ['node_modules/**', 'dsh-agent-team/**', '.tmp/**'],
    environment: 'node',
    testTimeout: 120_000,
    env: {
      TZ: 'Asia/Shanghai',
    },
  },
})
