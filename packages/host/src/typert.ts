/**
 * Typert Host face metadata (`./typert`) loaded by DSH Host `typert-loader`.
 */

import { TYPERT_REMOTE } from './remote.js'

export const TYPERT = {
  package: '@magic-agents/dsh-team-craft',
  face: 'host' as const,
  schemas: [],
  get invocations() {
    return TYPERT_REMOTE.descriptors
  },
  model: {
    services: [
      {
        tags: [],
        key: 'teamCraft',
        exportName: 'default',
        members: [],
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
}

export default TYPERT
