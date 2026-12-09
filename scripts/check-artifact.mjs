import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

const SKIP_NODE_IMPORT = new Set(['./client', './bridge-cli', './package.json'])

let failures = 0
for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
  const rel = typeof target === 'string' ? target : target?.default
  if (!rel) continue
  const abs = join(root, rel)
  try {
    await stat(abs)
    console.log(`OK export ${subpath} -> ${rel}`)
  } catch {
    console.error(`MISSING export ${subpath} -> ${rel}`)
    failures++
    continue
  }

  if (!SKIP_NODE_IMPORT.has(subpath) && rel.endsWith('.js')) {
    try {
      const mod = await import(pathToFileURL(abs).href)
      console.log(`OK import ${subpath} (${Object.keys(mod).length} exports)`)
      if (subpath === './typert') {
        const typert = mod.TYPERT
        if (!typert || typert.package !== pkg.name || typert.face !== 'host') {
          throw new Error('TYPERT manifest must declare matching package name and face === "host"')
        }
        if (!Array.isArray(typert.schemas) || !Array.isArray(typert.invocations)) {
          throw new Error('TYPERT manifest must declare array schemas and invocations')
        }
        for (const svc of typert.model?.services ?? []) {
          if (!Array.isArray(svc.tags) || !Array.isArray(svc.members) || !Array.isArray(svc.types)) {
            throw new Error(`TYPERT service "${svc.key}" must declare array tags, members, and types`)
          }
        }
        for (const inv of typert.invocations) {
          if (!inv.id || !inv.service || !inv.namespace || !inv.method) {
            throw new Error(`TYPERT invocation missing required identity fields: ${JSON.stringify(inv)}`)
          }
          if (!Array.isArray(inv.parameters) || !inv.result || typeof inv.result.create !== 'function') {
            throw new Error(`TYPERT invocation "${inv.id}" has invalid parameters/result codec`)
          }
        }
        console.log(`OK typert manifest (${typert.invocations.length} invocations)`)
      }
    } catch (error) {
      console.error(`FAILED import ${subpath}: ${error instanceof Error ? error.message : String(error)}`)
      failures++
    }
  }
}

try {
  await stat(join(root, pkg.dsh.bundle.patch))
  console.log(`OK bundle patch -> ${pkg.dsh.bundle.patch}`)
} catch {
  console.error(`MISSING bundle patch -> ${pkg.dsh.bundle.patch}`)
  failures++
}

if (failures > 0) {
  process.exit(1)
}
console.log('Artifact & ESM import check passed.')
