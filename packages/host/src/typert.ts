/**
 * Typert Host face metadata (`./typert`) loaded by DSH Host `typert-loader`.
 */

import { TYPERT_REMOTE } from './remote.js'

export const TYPERT = {
  package: '@dsh-team-buddy/dsh-team-buddy',
  face: 'host' as const,
  schemas: [],
  get invocations() {
    return TYPERT_REMOTE.descriptors
  },
  model: {
    services: [
      {
        tags: [],
        key: 'teamBuddy',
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
