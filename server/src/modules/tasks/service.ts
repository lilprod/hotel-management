import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { notifyUsers, publish, TASK_EVENTS } from '../hr/events.js';
import {
  allows,
  conflict,
  invalid,
  iso,
  loadDepartment,
  must,
  myEmployee,
  now,
  requirePermission,
  TX_OPTS,
  assertPropertyAccess,
  type Ctx,
} from '../hr/common.js';
import type { commentBody, listTasksQuery, statusBody, taskBody, taskUpdate } from './schemas.js';

type In<T extends z.ZodType> = z.infer<T>;
type Status = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

const taskInclude = {
  assignedTo: { select: { id: true, name: true } },
  department: { select: { id: true, code: true, name: true } },
  comments: { orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.TaskInclude;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

const OPEN: Status[] = ['TODO', 'IN_PROGRESS'];

const TRANSITIONS: Record<Status, Status[]> = {
  TODO: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
  IN_PROGRESS: ['TODO', 'DONE', 'CANCELLED'],
  DONE: ['TODO', 'IN_PROGRESS'],
  CANCELLED: ['TODO'],
};

/** Managers (tasks.assign or tasks.update) see and edit every task of their scope. */
const manager = (ctx: Ctx) => allows(ctx, 'tasks.update') || allows(ctx, 'tasks.assign');

async function names(ctx: Ctx, ids: (string | null)[]) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const users = uniq.length
    ? await ctx.db.user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } })
    : [];
  return new Map(users.map((u) => [u.id, u.name]));
}

async function toTasks(ctx: Ctx, rows: TaskRow[]) {
  const who = await names(ctx, [
    ...rows.map((r) => r.createdBy),
    ...rows.flatMap((r) => r.comments.map((c) => c.authorId)),
  ]);
  const at = now();
  return rows.map((t) => ({
    id: t.id,
    propertyId: t.propertyId,
    title: t.title,
    description: t.description,
    priority: t.priority,
    status: t.status,
    dueAt: iso(t.dueAt),
    overdue: !!t.dueAt && t.dueAt < at && (t.status === 'TODO' || t.status === 'IN_PROGRESS'),
    assignedToId: t.assignedToId,
    assignedToName: t.assignedTo?.name ?? null,
    departmentId: t.departmentId,
    department: t.department,
    createdBy: t.createdBy,
    createdByName: t.createdBy ? (who.get(t.createdBy) ?? null) : null,
    sourceType: t.sourceType,
    sourceId: t.sourceId,
    startedAt: iso(t.startedAt),
    completedAt: iso(t.completedAt),
    createdAt: t.createdAt.toISOString(),
    comments: t.comments.map((c) => ({
      id: c.id,
      authorId: c.authorId,
      authorName: who.get(c.authorId) ?? null,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    })),
  }));
}

async function loadTask(ctx: Ctx, id: string): Promise<TaskRow> {
  const t = must(await ctx.db.task.findFirst({ where: { id }, include: taskInclude }), 'Task');
  assertPropertyAccess(ctx, t.propertyId);
  if (!manager(ctx)) {
    const mine = await myEmployee(ctx);
    const visible =
      t.assignedToId === ctx.userId ||
      t.createdBy === ctx.userId ||
      (t.assignedToId === null && !!t.departmentId && t.departmentId === mine?.departmentId);
    if (!visible) throw new AppError('NOT_FOUND', undefined, { detail: 'Task not found' });
  }
  return t;
}

async function assertAssignee(ctx: Ctx, userId: string) {
  const u = await ctx.db.user.findFirst({
    where: { id: userId, status: 'ACTIVE', deletedAt: null },
    select: { id: true },
  });
  if (!u)
    throw invalid(
      'assignedToId',
      'The assignee must be an active staff account',
      'invalid_assignee',
    );
}

const link = '/tasks';

/** Realtime + bell for a new assignment (person or department). */
async function notifyAssignment(
  ctx: Ctx,
  tx: Pick<
    Prisma.TransactionClient,
    'notification' | 'notificationPreference' | 'outboxEvent' | 'employee'
  >,
  t: {
    id: string;
    title: string;
    priority: string;
    dueAt: Date | null;
    assignedToId: string | null;
    departmentId: string | null;
  },
  dept: { code: string } | null,
) {
  const payload = { taskId: t.id, title: t.title, priority: t.priority, dueAt: iso(t.dueAt) };
  if (t.assignedToId && t.assignedToId !== ctx.userId) {
    await publish(tx, TASK_EVENTS.assigned, { ...payload, userId: t.assignedToId });
    await notifyUsers(tx, [
      {
        tenantId: ctx.tenantId,
        userId: t.assignedToId,
        type: 'tasks.assigned',
        title: `Nouvelle tâche : ${t.title}`,
        link,
      },
    ]);
  } else if (!t.assignedToId && t.departmentId && dept) {
    await publish(tx, TASK_EVENTS.departmentAssigned, { ...payload, departments: [dept.code] });
    const people = await tx.employee.findMany({
      where: { departmentId: t.departmentId, deletedAt: null, userId: { not: null } },
      select: { userId: true },
    });
    await notifyUsers(
      tx,
      people
        .filter((p) => p.userId && p.userId !== ctx.userId)
        .map((p) => ({
          tenantId: ctx.tenantId,
          userId: p.userId!,
          type: 'tasks.department_assigned',
          title: `Tâche pour votre équipe : ${t.title}`,
          link,
        })),
    );
  }
  await publish(tx, TASK_EVENTS.changed, { taskId: t.id });
}

export async function createTask(ctx: Ctx, input: In<typeof taskBody>) {
  assertPropertyAccess(ctx, input.propertyId);
  const prop = await ctx.db.property.findFirst({
    where: { id: input.propertyId, deletedAt: null },
    select: { id: true },
  });
  if (!prop) throw new AppError('NOT_FOUND', undefined, { detail: 'Property not found' });
  const dept = input.departmentId ? await loadDepartment(ctx, input.departmentId) : null;
  if (dept && dept.propertyId !== input.propertyId)
    throw invalid('departmentId', 'The department belongs to another property', 'wrong_property');
  if ((input.assignedToId && input.assignedToId !== ctx.userId) || (dept && !input.assignedToId))
    requirePermission(
      ctx,
      'tasks.assign',
      'Assigning a task to somebody or a team needs tasks.assign',
    );
  if (input.assignedToId) await assertAssignee(ctx, input.assignedToId);
  const row = await ctx.db.$transaction(async (tx) => {
    const r = await tx.task.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: input.propertyId,
        title: input.title,
        description: input.description ?? null,
        assignedToId: input.assignedToId ?? null,
        departmentId: input.departmentId ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        priority: input.priority,
        createdBy: ctx.actorId,
      },
      include: taskInclude,
    });
    await notifyAssignment(ctx, tx, r, dept);
    return r;
  }, TX_OPTS);
  await ctx.audit({
    action: 'tasks.create',
    entity: 'task',
    entityId: row.id,
    after: { title: row.title, assignedToId: row.assignedToId, departmentId: row.departmentId },
  });
  return (await toTasks(ctx, [row]))[0]!;
}

export async function listTasks(ctx: Ctx, q: In<typeof listTasksQuery>) {
  if (q.propertyId) assertPropertyAccess(ctx, q.propertyId);
  const mine = await myEmployee(ctx);
  const isManager = manager(ctx);
  const visible: Prisma.TaskWhereInput = isManager
    ? {}
    : {
        OR: [
          { assignedToId: ctx.userId },
          { createdBy: ctx.userId },
          ...(mine?.departmentId ? [{ assignedToId: null, departmentId: mine.departmentId }] : []),
        ],
      };
  const scope: Prisma.TaskWhereInput =
    q.scope === 'mine'
      ? { assignedToId: ctx.userId }
      : q.scope === 'created'
        ? { createdBy: ctx.userId }
        : q.scope === 'department'
          ? {
              assignedToId: null,
              departmentId: mine?.departmentId ?? '00000000-0000-0000-0000-000000000000',
            }
          : {};
  const reach: Prisma.TaskWhereInput = ctx.grants.permissions.includes('*')
    ? {}
    : { propertyId: { in: ctx.grants.propertyIds } };
  const rows = await ctx.db.task.findMany({
    where: {
      AND: [
        visible,
        scope,
        reach,
        q.propertyId ? { propertyId: q.propertyId } : {},
        q.status ? { status: q.status } : q.open ? { status: { in: OPEN } } : {},
        q.priority ? { priority: q.priority } : {},
        q.departmentId ? { departmentId: q.departmentId } : {},
        q.assignedToId ? { assignedToId: q.assignedToId } : {},
        q.overdue ? { dueAt: { lt: now() }, status: { in: OPEN } } : {},
        q.q ? { title: { contains: q.q, mode: 'insensitive' } } : {},
      ],
    },
    include: taskInclude,
    orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
    take: q.limit,
  });
  const items = await toTasks(ctx, rows);
  // Urgent first, then by due date (the SQL order already sorts by due date).
  const rank: Record<string, number> = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 };
  items.sort(
    (a, b) =>
      Number(a.status === 'DONE' || a.status === 'CANCELLED') -
        Number(b.status === 'DONE' || b.status === 'CANCELLED') ||
      rank[a.priority]! - rank[b.priority]!,
  );
  return { items };
}

export async function getTask(ctx: Ctx, id: string) {
  return (await toTasks(ctx, [await loadTask(ctx, id)]))[0]!;
}

export async function updateTask(ctx: Ctx, id: string, input: In<typeof taskUpdate>) {
  const before = await loadTask(ctx, id);
  const reassign = input.assignedToId !== undefined || input.departmentId !== undefined;
  if (!allows(ctx, 'tasks.update'))
    requirePermission(ctx, 'tasks.update', 'Editing a task needs tasks.update');
  if (reassign) requirePermission(ctx, 'tasks.assign', 'Assigning a task needs tasks.assign');
  const dept = input.departmentId ? await loadDepartment(ctx, input.departmentId) : null;
  if (dept && dept.propertyId !== before.propertyId)
    throw invalid('departmentId', 'The department belongs to another property', 'wrong_property');
  if (input.assignedToId) await assertAssignee(ctx, input.assignedToId);
  const data: Prisma.TaskUncheckedUpdateInput = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.description !== undefined) data.description = input.description ?? null;
  if (input.priority !== undefined) data.priority = input.priority;
  if (input.dueAt !== undefined) data.dueAt = input.dueAt ? new Date(input.dueAt) : null;
  if (input.assignedToId !== undefined) data.assignedToId = input.assignedToId ?? null;
  if (input.departmentId !== undefined) data.departmentId = input.departmentId ?? null;
  const row = await ctx.db.$transaction(async (tx) => {
    const r = await tx.task.update({ where: { id }, data, include: taskInclude });
    const newAssignee =
      input.assignedToId !== undefined && input.assignedToId !== before.assignedToId;
    const newDept =
      input.departmentId !== undefined &&
      input.departmentId !== before.departmentId &&
      !r.assignedToId;
    if (newAssignee || newDept)
      await notifyAssignment(
        ctx,
        tx,
        r,
        dept ?? (r.department ? { code: r.department.code } : null),
      );
    else await publish(tx, TASK_EVENTS.changed, { taskId: id });
    return r;
  }, TX_OPTS);
  await ctx.audit({
    action: 'tasks.update',
    entity: 'task',
    entityId: id,
    before: {
      assignedToId: before.assignedToId,
      departmentId: before.departmentId,
      priority: before.priority,
    },
    after: {
      assignedToId: row.assignedToId,
      departmentId: row.departmentId,
      priority: row.priority,
    },
  });
  return (await toTasks(ctx, [row]))[0]!;
}

async function applyStatus(
  ctx: Ctx,
  t: TaskRow,
  to: Status,
  extra: Prisma.TaskUncheckedUpdateInput = {},
) {
  const at = now();
  const row = await ctx.db.$transaction(async (tx) => {
    const r = await tx.task.update({
      where: { id: t.id },
      data: {
        ...extra,
        status: to,
        startedAt: to === 'IN_PROGRESS' ? (t.startedAt ?? at) : to === 'TODO' ? null : undefined,
        completedAt: to === 'DONE' ? at : null,
        completedBy: to === 'DONE' ? ctx.actorId : null,
      },
      include: taskInclude,
    });
    await publish(tx, TASK_EVENTS.changed, { taskId: t.id });
    if (t.createdBy && t.createdBy !== ctx.userId && (to === 'DONE' || to === 'CANCELLED')) {
      await publish(tx, TASK_EVENTS.statusChanged, {
        userId: t.createdBy,
        taskId: t.id,
        status: to,
      });
      await notifyUsers(tx, [
        {
          tenantId: ctx.tenantId,
          userId: t.createdBy,
          type: 'tasks.status_changed',
          title: to === 'DONE' ? `Tâche terminée : ${t.title}` : `Tâche annulée : ${t.title}`,
          link,
        },
      ]);
    }
    return r;
  }, TX_OPTS);
  await ctx.audit({
    action: 'tasks.status',
    entity: 'task',
    entityId: t.id,
    before: { status: t.status },
    after: { status: to },
  });
  return (await toTasks(ctx, [row]))[0]!;
}

/**
 * Status change. `tasks.update` moves any task; `tasks.update_own` only the tasks assigned to
 * the caller (the executor), and never re-opens a finished or cancelled one.
 */
export async function setStatus(ctx: Ctx, id: string, input: In<typeof statusBody>) {
  const t = await loadTask(ctx, id);
  const own = allows(ctx, 'tasks.update_own') && t.assignedToId === ctx.userId;
  if (!allows(ctx, 'tasks.update') && !own)
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Only the assignee or a manager changes the status of a task',
      meta: { permission: 'tasks.update_own' },
    });
  if (t.status === input.status) return (await toTasks(ctx, [t]))[0]!;
  if (!TRANSITIONS[t.status as Status].includes(input.status))
    throw conflict('This status change is not allowed', {
      reason: 'INVALID_TRANSITION',
      from: t.status,
      to: input.status,
    });
  if (!allows(ctx, 'tasks.update') && (t.status === 'DONE' || t.status === 'CANCELLED'))
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Re-opening a task needs tasks.update',
      meta: { permission: 'tasks.update' },
    });
  if (!allows(ctx, 'tasks.update') && input.status === 'CANCELLED')
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Cancelling a task needs tasks.update',
      meta: { permission: 'tasks.update' },
    });
  return applyStatus(ctx, t, input.status);
}

/** The executor takes an unassigned task of their department. */
export async function claimTask(ctx: Ctx, id: string) {
  const t = await loadTask(ctx, id);
  if (!allows(ctx, 'tasks.update_own') && !allows(ctx, 'tasks.update'))
    requirePermission(ctx, 'tasks.update_own');
  if (t.assignedToId)
    throw conflict('This task is already assigned', { reason: 'ALREADY_ASSIGNED' });
  if (t.status === 'DONE' || t.status === 'CANCELLED')
    throw conflict('This task is closed', { reason: 'TASK_CLOSED' });
  const mine = await myEmployee(ctx);
  if (t.departmentId && !manager(ctx) && mine?.departmentId !== t.departmentId)
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'This task belongs to another department',
    });
  return applyStatus(ctx, t, 'IN_PROGRESS', { assignedToId: ctx.userId });
}

export async function addComment(ctx: Ctx, id: string, input: In<typeof commentBody>) {
  const t = await loadTask(ctx, id);
  const row = await ctx.db.$transaction(async (tx) => {
    const c = await tx.taskComment.create({
      data: { tenantId: ctx.tenantId, taskId: id, authorId: ctx.userId, body: input.body },
    });
    const others = [
      ...new Set([t.assignedToId, t.createdBy].filter((x): x is string => !!x && x !== ctx.userId)),
    ];
    for (const userId of others)
      await publish(tx, TASK_EVENTS.commented, { userId, taskId: id, commentId: c.id });
    await notifyUsers(
      tx,
      others.map((userId) => ({
        tenantId: ctx.tenantId,
        userId,
        type: 'tasks.commented',
        title: `Commentaire sur : ${t.title}`,
        body: input.body.slice(0, 200),
        link,
      })),
    );
    await publish(tx, TASK_EVENTS.changed, { taskId: id });
    return c;
  }, TX_OPTS);
  const who = await names(ctx, [row.authorId]);
  return {
    id: row.id,
    authorId: row.authorId,
    authorName: who.get(row.authorId) ?? null,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  };
}
