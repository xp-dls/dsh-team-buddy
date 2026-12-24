import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const targets = [
  'dist',
  'packages/shared/lib',
  'packages/host/lib',
  'packages/bridge/lib',
  'packages/tools/lib',
  'packages/client/lib',
  'packages/adapters/contract/lib',
  'packages/adapters/dsh/lib',
  'packages/adapters/codex/lib',
  'packages/adapters/antigravity/lib',
  'packages/adapters/claude/lib',
  'packages/adapters/qoder/lib',
]

for (const rel of targets) {
  await rm(join(root, rel), { recursive: true, force: true })
}
console.log('Cleaned build outputs.')
