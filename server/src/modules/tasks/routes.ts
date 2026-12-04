import { createModuleRouter } from '../../core/router.js';
import { can, canAny } from '../../http/helpers.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import {
  commentBody,
  idParams,
  listTasksQuery,
  statusBody,
  taskBody,
  taskUpdate,
} from './schemas.js';
import * as service from './service.js';

/** Tasks (OP-43) on the staff surface `/api/v1/t/tasks`: not feature-gated (all plans). */
export const tasksRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    summary:
      'Tasks (scope: mine, my department, created by me, all) — « Mes tâches » is scope=mine',
    middleware: [can('tasks.read', { property: propertyFromRequest })],
    request: { query: listTasksQuery },
    handler: (req) => withRCtx(req, (ctx) => service.listTasks(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/',
    summary: 'Create a task (assigning to somebody else or a department needs tasks.assign)',
    middleware: [can('tasks.create', { property: propertyFromRequest })],
    request: { body: taskBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => service.createTask(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id',
    summary: 'Task with its comments',
    middleware: [can('tasks.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.getTask(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/:id',
    summary: 'Edit or reassign a task',
    middleware: [can('tasks.update')],
    request: { params: idParams, body: taskUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateTask(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/status',
    summary: 'Change the status (the assignee with tasks.update_own, or tasks.update)',
    middleware: [canAny(['tasks.update', 'tasks.update_own'])],
    request: { params: idParams, body: statusBody },
    handler: (req) =>
      withRCtx(req, (ctx) => service.setStatus(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/claim',
    summary: 'Take an unassigned task of my department',
    middleware: [canAny(['tasks.update', 'tasks.update_own'])],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.claimTask(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/:id/comments',
    summary: 'Comment a task',
    middleware: [can('tasks.read')],
    request: { params: idParams, body: commentBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => service.addComment(ctx, req.valid.params.id, req.valid.body)),
  });
