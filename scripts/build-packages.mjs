import { execFileSync } from 'node:child_process'
import { cp, mkdir, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const tscBin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc')

execFileSync(tscBin, ['-p', 'tsconfig.build.json'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

const mappings = [
  ['dist/packages/shared/src', 'packages/shared/lib'],
  ['dist/packages/host/src', 'packages/host/lib'],
  ['dist/packages/bridge/src', 'packages/bridge/lib'],
  ['dist/packages/tools/src', 'packages/tools/lib'],
  ['dist/packages/client/src', 'packages/client/lib'],
  ['dist/packages/adapters/contract/src', 'packages/adapters/contract/lib'],
  ['dist/packages/adapters/dsh/src', 'packages/adapters/dsh/lib'],
  ['dist/packages/adapters/codex/src', 'packages/adapters/codex/lib'],
  ['dist/packages/adapters/antigravity/src', 'packages/adapters/antigravity/lib'],
  ['dist/packages/adapters/claude/src', 'packages/adapters/claude/lib'],
  ['dist/packages/adapters/qoder/src', 'packages/adapters/qoder/lib'],
]

for (const [srcRel, dstRel] of mappings) {
  const src = join(root, srcRel)
  const dst = join(root, dstRel)
  try {
    await stat(src)
  } catch {
    continue
  }
  await mkdir(dst, { recursive: true })
  await cp(src, dst, { recursive: true, force: true })
}

await rm(join(root, 'dist'), { recursive: true, force: true })
console.log('Built TypeScript packages into packages/*/lib.')
