import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@dsh-team-buddy/dsh-team-buddy/shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/host': resolve(__dirname, 'packages/host/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/remote': resolve(__dirname, 'packages/host/src/remote.ts'),
      '@dsh-team-buddy/dsh-team-buddy/typert': resolve(__dirname, 'packages/host/src/typert.ts'),
      '@dsh-team-buddy/dsh-team-buddy/bridge': resolve(__dirname, 'packages/bridge/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/tools': resolve(__dirname, 'packages/tools/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/client': resolve(__dirname, 'packages/client/src/client/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/contract': resolve(__dirname, 'packages/adapters/contract/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/dsh': resolve(__dirname, 'packages/adapters/dsh/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/codex': resolve(__dirname, 'packages/adapters/codex/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/antigravity': resolve(__dirname, 'packages/adapters/antigravity/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/claude': resolve(__dirname, 'packages/adapters/claude/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/adapters/qoder': resolve(__dirname, 'packages/adapters/qoder/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    exclude: ['node_modules/**', 'dsh-agent-team/**', '.tmp/**'],
    environment: 'node',
    testTimeout: 45_000,
    env: {
      TZ: 'Asia/Shanghai',
    },
  },
})
