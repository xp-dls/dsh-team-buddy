/**
 * Typert Remote descriptor for `@dsh-team-buddy/dsh-team-buddy` (`./remote`).
 * Consumed by Client `ctx.remote.$mount(teamBuddyRemote)` and Host `./typert`.
 */

import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const anyObjSchema = () => z.record(z.string(), z.unknown())
const anyValSchema = () => z.unknown()

function directMethod(
  methodName: string,
  description: string,
  hasRequestParam: boolean,
) {
  return {
    service: 'teamBuddy',
    description,
    implementation: methodName,
    invocation: { kind: 'direct' as const },
    parameters: hasRequestParam
      ? [
          {
            name: 'req',
            source: 'json' as const,
            codec: {
              mode: 'strict' as const,
              typeSymbol: `@dsh-team-buddy/dsh-team-buddy#${methodName}Request`,
              create: anyObjSchema,
              jsonSchema: { type: 'object', additionalProperties: true },
            },
            strictCodec: {
              mode: 'strict' as const,
              typeSymbol: `@dsh-team-buddy/dsh-team-buddy#${methodName}Request`,
              create: anyObjSchema,
              jsonSchema: { type: 'object', additionalProperties: true },
            },
          },
        ]
      : [],
    result: {
      mode: 'strict' as const,
      typeSymbol: `@dsh-team-buddy/dsh-team-buddy#${methodName}Result`,
      create: anyValSchema,
      jsonSchema: {},
    },
  }
}

export const TYPERT_REMOTE = createTypertRemoteInfo(
  {
    package: '@dsh-team-buddy/dsh-team-buddy',
    methods: {
      'teamBuddy/listTeams': directMethod('listTeams', 'List all initialized workspace teams.', false),
      'teamBuddy/initTeam': directMethod('initTeam', 'Initialize a team for a workspace.', true),
      'teamBuddy/removeTeam': directMethod('removeTeam', 'Unlink a project workspace from Team Buddy metadata while preserving all project data.', true),
      'teamBuddy/snapshot': directMethod('snapshot', 'Read the full projection snapshot for a team.', true),
      'teamBuddy/changes': directMethod('changes', 'Wait for projection changes on a team.', true),
      'teamBuddy/addMember': directMethod('addMember', 'Add a standing team member.', true),
      'teamBuddy/setMemberState': directMethod('setMemberState', 'Pause, resume, or archive a member.', true),
      'teamBuddy/clearMemberQueue': directMethod('clearMemberQueue', 'Discard all pending queued deliveries for a member.', true),
      'teamBuddy/renameMember': directMethod('renameMember', 'Rename a member display name.', true),
      'teamBuddy/updateMember': directMethod('updateMember', 'Update runtime, model, reasoning effort, avatar, or display name of a paused member.', true),
      'teamBuddy/deleteMember': directMethod('deleteMember', 'Permanently delete a team member and its dedicated conversation.', true),
      'teamBuddy/rebuildMemberSession': directMethod('rebuildMemberSession', 'Rebuild a member runtime session.', true),
      'teamBuddy/createThread': directMethod('createThread', 'Create an additional conversation thread in a project team.', true),
      'teamBuddy/deleteThread': directMethod('deleteThread', 'Permanently delete a non-main conversation thread and its messages.', true),
      'teamBuddy/postMessage': directMethod('postMessage', 'Post a human message into a thread.', true),
      'teamBuddy/createTask': directMethod('createTask', 'Create a task with owner and reviewer.', true),
      'teamBuddy/updateTask': directMethod('updateTask', 'Update task status, owner, or reviewer.', true),
      'teamBuddy/deleteTask': directMethod('deleteTask', 'Permanently remove a paused task.', true),
      'teamBuddy/reviewTask': directMethod('reviewTask', 'Approve or request changes on a task (optionally merging into main branch).', true),
      'teamBuddy/mergeTaskToMain': directMethod('mergeTaskToMain', 'Safely merge a task commit/branch into the project main branch.', true),
      'teamBuddy/ensureProjectSession': directMethod('ensureProjectSession', 'Ensure a lightweight DSH anchor session bound to the project working directory.', true),
      'teamBuddy/saveRolePack': directMethod('saveRolePack', 'Create or update a global or project RolePack.', true),
      'teamBuddy/setRoleArchived': directMethod('setRoleArchived', 'Archive or restore an unassociated RolePack.', true),
      'teamBuddy/deleteRolePack': directMethod('deleteRolePack', 'Delete an unassociated RolePack.', true),
      'teamBuddy/previewRolePack': directMethod('previewRolePack', 'Preview 3-runtime materialization for a RolePack.', true),
      'teamBuddy/listRunEvents': directMethod('listRunEvents', 'Read incremental run events for a run.', true),
      'teamBuddy/cancelRun': directMethod('cancelRun', 'Cancel an active run.', true),
      'teamBuddy/decideApproval': directMethod('decideApproval', 'Approve or deny a pending runtime permission request.', true),
      'teamBuddy/emergencyStop': directMethod('emergencyStop', 'Stop scheduling and cancel all running runs.', true),
      'teamBuddy/resumeScheduling': directMethod('resumeScheduling', 'Resume team scheduling after emergency stop.', true),
      'teamBuddy/updateSettings': directMethod('updateSettings', 'Update team concurrency, budget, and runtime settings.', true),
      'teamBuddy/listWorkflowTemplates': directMethod('listWorkflowTemplates', 'List built-in and globally saved custom workflow templates.', false),
      'teamBuddy/saveWorkflowTemplate': directMethod('saveWorkflowTemplate', 'Save a custom global workflow template reusable across all projects.', true),
      'teamBuddy/deleteWorkflowTemplate': directMethod('deleteWorkflowTemplate', 'Delete a globally saved custom workflow template.', true),
      'teamBuddy/saveProjectSpec': directMethod('saveProjectSpec', 'Save project directory & document placement specification (.team-buddy/PROJECT.md).', true),
      'teamBuddy/scanProjectSpec': directMethod('scanProjectSpec', 'Scan current project workspace directories and files to auto-generate PROJECT.md.', true),
      'teamBuddy/getTaskDiff': directMethod('getTaskDiff', 'Retrieve bounded git diff and diffstat for a task commit or branch.', true),
      'teamBuddy/detectProjectVerificationCommands': directMethod('detectProjectVerificationCommands', 'Detect suggested verification commands for a workspace directory.', true),
      'teamBuddy/probeHealth': directMethod('probeHealth', 'Probe DSH, Codex, Antigravity, Bridge, and SQLite health.', false),
      'teamBuddy/listRuntimeModels': directMethod('listRuntimeModels', 'List cached or freshly discovered models supported by each runtime (DSH, Codex, Antigravity).', true),
    },
  },
  z as never,
)

export default TYPERT_REMOTE
