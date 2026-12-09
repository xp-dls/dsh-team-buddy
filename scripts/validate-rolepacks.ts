import { resolve } from 'node:path'
import { RolePackStore } from '@dsh-team-buddy/dsh-team-buddy/host'

const root = resolve(import.meta.dirname, '..')
const rolesDir = resolve(root, 'roles')
const store = new RolePackStore(rolesDir)
const roles = await store.listEffectiveRoles()

if (roles.length === 0) {
  console.error('No RolePacks found in', rolesDir)
  process.exit(1)
}

for (const role of roles) {
  const preview = store.buildMaterializationPreview(role)
  console.log(
    `OK RolePack "${role.id}" (hash=${role.packHash}, default=${role.config.runtime.default}, skills=${role.skills.length}, warnings=${preview.warnings.length})`,
  )
}
