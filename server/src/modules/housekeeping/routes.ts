import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { requestSchema } from '../maintenance/schemas.js';
import { createRequest } from '../maintenance/service.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import {
  agentSchema,
  agentsQuery,
  assignBody,
  boardQuery,
  boardSchema,
  generateBody,
  generateResultSchema,
  historyQuery,
  historySchema,
  idParams,
  inspectBody,
  issueBody,
  myRoomsQuery,
  myRoomsSchema,
  planQuery,
  planSchema,
  readinessSchema,
  statusBody,
  taskSchema,
  transitionSchema,
} from './schemas.js';
import * as service from './service.js';

const feature = requireFeature('housekeeping');
const read = can('housekeeping.read', { property: propertyFromRequest });

export const housekeepingRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/board',
    summary: 'Housekeeping board: status, occupancy, arrival/departure of the day, priority',
    middleware: [read, feature],
    request: { query: boardQuery },
    responses: { 200: { description: 'Board', schema: boardSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.board(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/rooms/:id/history',
    summary: 'Status history of a room',
    middleware: [can('housekeeping.read'), feature],
    request: { params: idParams, query: historyQuery },
    responses: { 200: { description: 'History', schema: historySchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.roomHistory(ctx, req.valid.params.id, req.valid.query.limit)),
  })
  .route({
    method: 'get',
    path: '/rooms/:id/readiness',
    summary: 'Is the room ready for an arrival (CLEAN or INSPECTED per setting)?',
    middleware: [can('housekeeping.read'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Readiness', schema: readinessSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.roomReadiness(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/rooms/:id/status',
    summary: 'Housekeeping transition (DIRTY → IN_PROGRESS → CLEAN → INSPECTED), history kept',
    middleware: [can('housekeeping.update'), feature],
    request: { params: idParams, body: statusBody },
    responses: { 200: { description: 'Transition', schema: transitionSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.setRoomStatus(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/rooms/:id/inspect',
    summary: 'Supervisor inspection of a CLEAN room (passed → INSPECTED, failed → DIRTY)',
    middleware: [can('housekeeping.inspect'), feature],
    request: { params: idParams, body: inspectBody },
    responses: { 200: { description: 'Transition', schema: transitionSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.inspectRoom(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/rooms/:id/issue',
    summary: 'Report a problem in a room: creates a maintenance request',
    middleware: [can('maintenance.create'), feature],
    request: { params: idParams, body: issueBody },
    status: 201,
    responses: { 201: { description: 'Maintenance request', schema: requestSchema } },
    handler: (req) =>
      withRCtx(req, async (ctx) => {
        const room = await service.roomForIssue(ctx, req.valid.params.id);
        return createRequest(ctx, {
          propertyId: room.propertyId,
          roomId: room.id,
          title: req.valid.body.title,
          ...(req.valid.body.description ? { description: req.valid.body.description } : {}),
          priority: req.valid.body.priority,
        });
      }),
  })
  .route({
    method: 'get',
    path: '/plan',
    summary: 'Plan of the day: tasks per agent',
    middleware: [read, feature],
    request: { query: planQuery },
    responses: { 200: { description: 'Plan', schema: planSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.listPlan(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/plan/generate',
    summary: 'Generate the balanced plan of the day between the chosen agents',
    middleware: [can('housekeeping.assign', { property: propertyFromRequest }), feature],
    request: { body: generateBody },
    responses: { 200: { description: 'Generation result', schema: generateResultSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.generatePlan(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/tasks/:id/assign',
    summary: 'Assign (or unassign) a task to an agent',
    middleware: [can('housekeeping.assign'), feature],
    request: { params: idParams, body: assignBody },
    responses: { 200: { description: 'Task', schema: taskSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        service.assignTask(ctx, req.valid.params.id, req.valid.body.assignedToId),
      ),
  })
  .route({
    method: 'get',
    path: '/agents',
    summary: 'Housekeeping agents of the property',
    middleware: [can('housekeeping.assign', { property: propertyFromRequest }), feature],
    request: { query: agentsQuery },
    responses: {
      200: { description: 'Agents', schema: z.object({ items: z.array(agentSchema) }) },
    },
    handler: (req) => withRCtx(req, (ctx) => service.listAgents(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'get',
    path: '/my-rooms',
    summary: 'Mobile view: the rooms assigned to me today',
    middleware: [can('housekeeping.update', { property: propertyFromRequest }), feature],
    request: { query: myRoomsQuery },
    responses: { 200: { description: 'My rooms', schema: myRoomsSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.myRooms(ctx, req.valid.query)),
  });
