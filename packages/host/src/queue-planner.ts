/**
 * Smart per-member delivery bucketing, P0/P1/P2 priority sorting, and read-only
 * `Queued Next` radar formatting for Team Buddy's delivery scheduler.
 *
 * Deterministic structured rules (NO free-text regex scraping of `task-...` from prose):
 * 1. Explicit task binding:
 *    - `delivery.taskId` (set explicitly at creation time by `tb_task_create`, `tb_handoff`,
 *      `reviewTask`, or `tb_task_update(approve/request_changes)`), OR
 *    - `thread.taskId` when posted directly into a dedicated task thread (`thread.kind === 'task'`).
 * 2. Same-runId absorption:
 *    - If a sender in a single agent run (`sourceActor` + `sourceRunId`) sends a plain message
 *      (no explicit `taskId`) AND creates/hands off EXACTLY ONE structured task for the same
 *      recipient in that same run, the plain explanation is automatically absorbed into that
 *      task's bucket (`task:<taskId>`).
 *    - If the sender creates 2+ distinct tasks in the same run, each task stays in its own bucket.
 *    - Plain completion notices or casual mentions of an old task ID in Main prose are NEVER
 *      misbound to the old task or falsely promoted to P1.
 * 3. Remaining grouping:
 *    - Same non-main thread (DM / sub-thread) -> coalesce into 1 bucket (`thread:<threadId>`).
 *    - Shared Main thread -> coalesce by sender (`main:<threadId>:<author>`).
 *
 * Priority rules (lower number = higher priority, FIFO within same priority):
 * - P0 (0): Human-authored message or human review decision.
 * - P1 (1): Structured review request (`review_requested`) or review feedback (`review_feedback`).
 * - P2 (2): Normal agent handoffs, task assignments, and plain mentions.
 */

import {
  HUMAN_ACTOR_ID,
  type Delivery,
  type DeliveryPriority,
  type Message,
  type QueuedBucketPreview,
  type Task,
  type Thread,
} from '@dsh-team-buddy/dsh-team-buddy/shared'
import { summarizeConciseText } from './prompt-assembler.js'

export interface PlannedDeliveryBucket {
  readonly queueId: string
  readonly bucketKey: string
  readonly priority: DeliveryPriority
  readonly priorityLabel: 'P0' | 'P1' | 'P2'
  readonly deliveries: readonly Delivery[]
  readonly messages: readonly Message[]
  readonly threadId: string
  readonly taskId?: string
  readonly fromHandles: readonly string[]
  readonly createdAt: string
  readonly preview: string
}

export interface MemberQueuePlan {
  readonly headBucket?: PlannedDeliveryBucket
  readonly queuedBuckets: readonly PlannedDeliveryBucket[]
  readonly allBuckets: readonly PlannedDeliveryBucket[]
}

export interface PlanMemberQueueInput {
  readonly pendingDeliveries: readonly Delivery[]
  readonly messagesById: ReadonlyMap<string, Message>
  readonly threadsById: ReadonlyMap<string, Thread>
  readonly tasksById: ReadonlyMap<string, Task>
  readonly authorNames: ReadonlyMap<string, string>
  readonly mainThreadId?: string
}

export function priorityToLabel(priority: DeliveryPriority): 'P0' | 'P1' | 'P2' {
  if (priority === 0) return 'P0'
  if (priority === 1) return 'P1'
  return 'P2'
}

function resolveStructuredTaskId(
  delivery: Delivery,
  messages: readonly Message[],
  threadsById: ReadonlyMap<string, Thread>,
  tasksById: ReadonlyMap<string, Task>,
): string | undefined {
  if (delivery.taskId && tasksById.has(delivery.taskId)) {
    return delivery.taskId
  }
  for (const tid of delivery.threadIds) {
    const thread = threadsById.get(tid)
    if (thread?.kind === 'task' && thread.taskId && tasksById.has(thread.taskId)) {
      return thread.taskId
    }
  }
  for (const msg of messages) {
    const thread = threadsById.get(msg.threadId)
    if (thread?.kind === 'task' && thread.taskId && tasksById.has(thread.taskId)) {
      return thread.taskId
    }
  }
  return undefined
}

function resolveDeliveryAuthor(delivery: Delivery, messages: readonly Message[]): string {
  return delivery.sourceActor ?? messages[0]?.author ?? 'unknown'
}

function resolveDeliveryRunId(delivery: Delivery, messages: readonly Message[]): string | undefined {
  if (delivery.sourceRunId) return delivery.sourceRunId
  for (const msg of messages) {
    if (msg.runId) return msg.runId
  }
  return undefined
}

function classifyDeliveryPriority(
  delivery: Delivery,
  messages: readonly Message[],
): DeliveryPriority {
  if (delivery.priority === 0 || delivery.priority === 1 || delivery.priority === 2) {
    return delivery.priority
  }
  const author = resolveDeliveryAuthor(delivery, messages)
  if (author === HUMAN_ACTOR_ID || messages.some(m => m.author === HUMAN_ACTOR_ID)) {
    return 0
  }
  if (delivery.kind === 'review_requested' || delivery.kind === 'review_feedback') {
    return 1
  }
  return 2
}

function computeBucketKey(
  delivery: Delivery,
  messages: readonly Message[],
  effectiveTaskId: string | undefined,
  mainThreadId: string | undefined,
): { readonly bucketKey: string; readonly threadId: string } {
  const threadId = messages[0]?.threadId ?? delivery.threadIds[0] ?? mainThreadId ?? 'main'
  if (effectiveTaskId) {
    return { bucketKey: `task:${effectiveTaskId}`, threadId }
  }
  if (mainThreadId && threadId !== mainThreadId) {
    return { bucketKey: `thread:${threadId}`, threadId }
  }
  const primaryAuthor = resolveDeliveryAuthor(delivery, messages)
  return { bucketKey: `main:${threadId}:${primaryAuthor}`, threadId }
}

function makeStableQueueId(firstDeliveryId: string, usedIds: Set<string>): string {
  const cleaned = firstDeliveryId.replace(/^del-/, '').replace(/[^a-zA-Z0-9]/g, '')
  const base = `q-${(cleaned || firstDeliveryId).slice(0, 8)}`
  if (!usedIds.has(base)) {
    usedIds.add(base)
    return base
  }
  let suffix = 2
  while (usedIds.has(`${base}-${suffix}`)) suffix++
  const unique = `${base}-${suffix}`
  usedIds.add(unique)
  return unique
}

export function planMemberDeliveryBuckets(input: PlanMemberQueueInput): MemberQueuePlan {
  if (input.pendingDeliveries.length === 0) {
    return { queuedBuckets: [], allBuckets: [] }
  }

  const orderedDeliveries = [...input.pendingDeliveries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  // Pre-resolve messages, structured taskId, author, and runId for each delivery.
  const prepared = orderedDeliveries.map(delivery => {
    const delMessages: Message[] = []
    for (const msgId of delivery.messageIds) {
      const msg = input.messagesById.get(msgId)
      if (msg) delMessages.push(msg)
    }
    const structuredTaskId = resolveStructuredTaskId(delivery, delMessages, input.threadsById, input.tasksById)
    const author = resolveDeliveryAuthor(delivery, delMessages)
    const runId = resolveDeliveryRunId(delivery, delMessages)
    const priority = classifyDeliveryPriority(delivery, delMessages)
    return { delivery, delMessages, structuredTaskId, author, runId, priority }
  })

  // Same-(author, runId) absorption map:
  // If a sender in one run produced structured deliveries targeting EXACTLY ONE unique taskId
  // for this recipient, absorb plain agent messages from that exact same (author, runId)
  // into that task's bucket so the recipient receives context + task together in 1 turn.
  const taskIdsByRunKey = new Map<string, Set<string>>()
  for (const item of prepared) {
    if (!item.runId || !item.structuredTaskId) continue
    const runKey = `${item.author}::${item.runId}`
    let set = taskIdsByRunKey.get(runKey)
    if (!set) {
      set = new Set()
      taskIdsByRunKey.set(runKey, set)
    }
    set.add(item.structuredTaskId)
  }

  // Group deliveries into smart buckets preserving FIFO order inside each bucket.
  const grouped = new Map<
    string,
    {
      readonly bucketKey: string
      readonly threadId: string
      readonly taskId?: string
      priority: DeliveryPriority
      readonly deliveries: Delivery[]
      readonly messages: Message[]
      readonly seenMessageIds: Set<string>
      readonly fromHandles: Set<string>
      createdAt: string
    }
  >()

  for (const item of prepared) {
    let effectiveTaskId = item.structuredTaskId
    if (
      !effectiveTaskId &&
      item.runId &&
      (item.delivery.kind === undefined || item.delivery.kind === 'agent_message')
    ) {
      const runTasks = taskIdsByRunKey.get(`${item.author}::${item.runId}`)
      if (runTasks && runTasks.size === 1) {
        effectiveTaskId = [...runTasks][0]
      }
    }

    const { bucketKey, threadId } = computeBucketKey(
      item.delivery,
      item.delMessages,
      effectiveTaskId,
      input.mainThreadId,
    )

    let entry = grouped.get(bucketKey)
    if (!entry) {
      entry = {
        bucketKey,
        threadId,
        ...(effectiveTaskId ? { taskId: effectiveTaskId } : {}),
        priority: item.priority,
        deliveries: [],
        messages: [],
        seenMessageIds: new Set(),
        fromHandles: new Set(),
        createdAt: item.delivery.createdAt,
      }
      grouped.set(bucketKey, entry)
    }

    entry.deliveries.push(item.delivery)
    if (item.priority < entry.priority) {
      entry.priority = item.priority
    }
    if (item.delivery.createdAt < entry.createdAt) {
      entry.createdAt = item.delivery.createdAt
    }
    for (const msg of item.delMessages) {
      if (!entry.seenMessageIds.has(msg.id)) {
        entry.seenMessageIds.add(msg.id)
        entry.messages.push(msg)
      }
      const handle = input.authorNames.get(msg.author) ?? msg.author
      entry.fromHandles.add(handle)
    }
    if (item.delMessages.length === 0 && item.delivery.sourceActor) {
      const handle = input.authorNames.get(item.delivery.sourceActor) ?? item.delivery.sourceActor
      entry.fromHandles.add(handle)
    }
  }

  const usedQueueIds = new Set<string>()
  const buckets: PlannedDeliveryBucket[] = []

  for (const entry of grouped.values()) {
    const firstDeliveryId = entry.deliveries[0]!.id
    const queueId = makeStableQueueId(firstDeliveryId, usedQueueIds)
    const firstMsg = entry.messages[0]
    const taskTitle = entry.taskId ? input.tasksById.get(entry.taskId)?.title : undefined
    const bodyPreview = firstMsg ? summarizeConciseText(firstMsg.body, 140) : '(delivery without cached message)'
    const preview = taskTitle && !bodyPreview.includes(taskTitle) ? `[${taskTitle}] ${bodyPreview}` : bodyPreview
    const fromHandles = [...entry.fromHandles]
    buckets.push({
      queueId,
      bucketKey: entry.bucketKey,
      priority: entry.priority,
      priorityLabel: priorityToLabel(entry.priority),
      deliveries: entry.deliveries,
      messages: entry.messages,
      threadId: entry.threadId,
      ...(entry.taskId ? { taskId: entry.taskId } : {}),
      fromHandles: fromHandles.length > 0 ? fromHandles : ['system'],
      createdAt: entry.createdAt,
      preview,
    })
  }

  // Sort by priority ASC (P0 -> P1 -> P2), then FIFO createdAt ASC.
  buckets.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.createdAt.localeCompare(b.createdAt)
  })

  return {
    ...(buckets[0] ? { headBucket: buckets[0] } : {}),
    queuedBuckets: buckets.slice(1),
    allBuckets: buckets,
  }
}

export function toQueuedBucketPreview(bucket: PlannedDeliveryBucket): QueuedBucketPreview {
  return {
    queueId: bucket.queueId,
    priority: bucket.priority,
    priorityLabel: bucket.priorityLabel,
    deliveryIds: bucket.deliveries.map(d => d.id),
    threadId: bucket.threadId,
    ...(bucket.taskId ? { taskId: bucket.taskId } : {}),
    fromHandles: bucket.fromHandles,
    messageCount: bucket.messages.length || bucket.deliveries.length,
    preview: bucket.preview,
    createdAt: bucket.createdAt,
  }
}

const MAX_RADAR_ITEMS = 8

export function formatQueuedNextPromptSection(queuedBuckets: readonly PlannedDeliveryBucket[]): string | undefined {
  if (queuedBuckets.length === 0) return undefined
  const shown = queuedBuckets.slice(0, MAX_RADAR_ITEMS)
  const omitted = queuedBuckets.length - shown.length
  const lines = [
    '(Read-only preview of items still pending in your queue — DO NOT execute unrelated items in this turn; they will be delivered automatically in subsequent turns. Only if an item is directly related to, clarifies, or conflicts with your current task, call `tb_queue_claim({ requestId, queueIds: ["<queueId>"] })` to absorb its full content into this turn, then close out each task/origin separately.)',
    ...shown.map(b => {
      const fromText = b.fromHandles.map(h => `@${h}`).join(', ')
      const taskPart = b.taskId ? ` | task:${b.taskId}` : ''
      const countPart = b.messages.length > 1 ? ` (${b.messages.length} msgs)` : ''
      return `- [${b.queueId} | ${b.priorityLabel} | from:${fromText}${taskPart} | thread:${b.threadId}${countPart}] ${b.preview}`
    }),
    ...(omitted > 0 ? [`- (...and ${omitted} more queued bucket(s) waiting after these)`] : []),
  ]
  return lines.join('\n')
}
