import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { invalid } from '../property/common.js';
import { upload } from '../../lib/upload.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import * as blocks from './blocks.js';
import { IMAGE_MIME_TYPES } from './files.js';
import * as preventive from './preventive.js';
import {
  assetSchema,
  assignBody,
  blockParams,
  blockSchema,
  completeWorkOrderBody,
  createAssetBody,
  createPlanBody,
  createRequestBody,
  createWorkOrderBody,
  generationResultSchema,
  guestRequestParams,
  historyQuery,
  idParams,
  listAssetsQuery,
  listBlocksQuery,
  listPlansQuery,
  listRequestsQuery,
  listWorkOrdersQuery,
  outOfServiceBody,
  photoUrlSchema,
  planSchema,
  requestDetailSchema,
  requestPage,
  requestSchema,
  returnToServiceBody,
  updateAssetBody,
  updatePlanBody,
  updateRequestBody,
  technicianQuery,
  updateWorkOrderBody,
  workOrderPage,
  workOrderSchema,
} from './schemas.js';
import * as service from './service.js';

const feature = requireFeature('lodging.core');
const preventiveFeature = requireFeature('maintenance.preventive');
const read = can('maintenance.read', { property: propertyFromRequest });
const imageUpload = upload({ mimeTypes: IMAGE_MIME_TYPES, maxBytes: 5_000_000 });
const noContent = { 204: { description: 'Deleted' } };
const photoParams = z.object({ id: z.string().uuid(), fileId: z.string().uuid() });

export const maintenanceRouter = createModuleRouter()
  // ── requests ──
  .route({
    method: 'get',
    path: '/requests',
    summary: 'Maintenance requests (filters: status, priority, room, equipment, assignee)',
    middleware: [read, feature],
    request: { query: listRequestsQuery },
    responses: { 200: { description: 'Requests', schema: requestPage } },
    handler: (req) => withRCtx(req, (ctx) => service.listRequests(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/requests',
    summary: 'Create a request (room, zone or equipment; URGENT is pushed in real time)',
    middleware: [can('maintenance.create', { property: propertyFromRequest }), feature],
    request: { body: createRequestBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: requestSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.createRequest(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/requests/:id',
    summary: 'Request with its work orders and photos',
    middleware: [can('maintenance.read'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Request', schema: requestDetailSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.getRequest(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/requests/:id',
    summary: 'Edit a request or move it through its statuses',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams, body: updateRequestBody },
    responses: { 200: { description: 'Updated', schema: requestSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateRequest(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/requests/:id/assign',
    summary: 'Assign a request to a technician',
    middleware: [can('maintenance.assign'), feature],
    request: { params: idParams, body: assignBody },
    responses: { 200: { description: 'Assigned', schema: requestSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.assignRequest(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/requests/:id/photos',
    summary: 'Upload a photo (multipart field `file`, jpeg/png/webp ≤ 5 MB)',
    middleware: [can('maintenance.create'), feature, imageUpload],
    request: { params: idParams },
    status: 201,
    responses: { 201: { description: 'Uploaded', schema: photoUrlSchema } },
    handler: (req) => {
      const file = req.file;
      if (!file) throw invalid('file', 'A file is required', 'required');
      return withRCtx(req, (ctx) => service.addRequestPhoto(ctx, req.valid.params.id, file));
    },
  })
  .route({
    method: 'delete',
    path: '/requests/:id/photos/:fileId',
    summary: 'Remove a photo',
    middleware: [can('maintenance.update'), feature],
    request: { params: photoParams },
    status: 204,
    responses: noContent,
    handler: async (req, res) => {
      await withRCtx(req, (ctx) =>
        service.removeRequestPhoto(ctx, req.valid.params.id, req.valid.params.fileId),
      );
      res.status(204).end();
    },
  })
  .route({
    method: 'post',
    path: '/requests/:id/work-orders',
    summary: 'Create a work order for a request',
    middleware: [can('maintenance.assign'), feature],
    request: { params: idParams, body: createWorkOrderBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: workOrderSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.createWorkOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/technicians',
    summary: 'Technicians of the property (assignment pick list)',
    middleware: [can('maintenance.assign', { property: propertyFromRequest }), feature],
    request: { query: technicianQuery },
    responses: {
      200: {
        description: 'Technicians',
        schema: z.object({ items: z.array(z.object({ id: z.string().uuid(), name: z.string() })) }),
      },
    },
    handler: (req) =>
      withRCtx(req, (ctx) => service.listTechnicians(ctx, req.valid.query.propertyId)),
  })
  // ── work orders ──
  .route({
    method: 'get',
    path: '/work-orders',
    summary: 'Work orders (filters: status, assignee, mine)',
    middleware: [read, feature],
    request: { query: listWorkOrdersQuery },
    responses: { 200: { description: 'Work orders', schema: workOrderPage } },
    handler: (req) => withRCtx(req, (ctx) => service.listWorkOrders(ctx, req.valid.query)),
  })
  .route({
    method: 'patch',
    path: '/work-orders/:id',
    summary: 'Update assignee, labour time, parts or resolution',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams, body: updateWorkOrderBody },
    responses: { 200: { description: 'Updated', schema: workOrderSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateWorkOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/work-orders/:id/start',
    summary: 'Start a work order',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Started', schema: workOrderSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.startWorkOrder(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/work-orders/:id/complete',
    summary: 'Complete: labour minutes, parts (whole XOF), resolution',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams, body: completeWorkOrderBody },
    responses: { 200: { description: 'Completed', schema: workOrderSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.completeWorkOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/work-orders/:id/cancel',
    summary: 'Cancel a work order',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Cancelled', schema: workOrderSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.cancelWorkOrder(ctx, req.valid.params.id)),
  })
  // ── history ──
  .route({
    method: 'get',
    path: '/history',
    summary: 'Maintenance history of a room or an equipment',
    middleware: [read, feature],
    request: { query: historyQuery },
    responses: { 200: { description: 'History' } },
    handler: (req) => withRCtx(req, (ctx) => service.history(ctx, req.valid.query)),
  })
  // ── equipment ──
  .route({
    method: 'get',
    path: '/assets',
    summary: 'Equipment of a property',
    middleware: [can('assets.read', { property: propertyFromRequest }), feature],
    request: { query: listAssetsQuery },
    responses: {
      200: { description: 'Equipment', schema: z.object({ items: z.array(assetSchema) }) },
    },
    handler: (req) => withRCtx(req, (ctx) => service.listAssets(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/assets',
    summary: 'Register an equipment',
    middleware: [can('assets.manage', { property: propertyFromRequest }), feature],
    request: { body: createAssetBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: assetSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.createAsset(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/assets/:id',
    summary: 'Edit an equipment',
    middleware: [can('assets.manage'), feature],
    request: { params: idParams, body: updateAssetBody },
    responses: { 200: { description: 'Updated', schema: assetSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateAsset(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/assets/:id',
    summary: 'Remove an equipment',
    middleware: [can('assets.manage'), feature],
    request: { params: idParams },
    status: 204,
    responses: noContent,
    handler: async (req, res) => {
      await withRCtx(req, (ctx) => service.deleteAsset(ctx, req.valid.params.id));
      res.status(204).end();
    },
  })
  // ── out of service ──
  .route({
    method: 'get',
    path: '/out-of-service',
    summary: 'Running and upcoming outages of the property',
    middleware: [read, feature],
    request: { query: listBlocksQuery },
    responses: {
      200: { description: 'Outages', schema: z.object({ items: z.array(blockSchema) }) },
    },
    handler: (req) => withRCtx(req, (ctx) => blocks.listBlocks(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/rooms/:id/out-of-service',
    summary:
      'Take a room out of service for a period (refused with the reservations to move when assigned)',
    middleware: [can('maintenance.update'), feature],
    request: { params: idParams, body: outOfServiceBody },
    status: 201,
    responses: { 201: { description: 'Outage', schema: blockSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => blocks.putOutOfService(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/out-of-service/:id/return',
    summary: 'Put the room back in service',
    middleware: [can('maintenance.update'), feature],
    request: { params: blockParams, body: returnToServiceBody },
    responses: { 200: { description: 'Back in service' } },
    handler: (req) =>
      withRCtx(req, (ctx) => blocks.returnToService(ctx, req.valid.params.id, req.valid.body)),
  })
  // ── guest requests (portal) ──
  .route({
    method: 'post',
    path: '/guest-requests/:id/maintenance',
    summary: 'Create (or return) the maintenance request behind a portal guest request',
    middleware: [can('maintenance.create'), feature],
    request: { params: guestRequestParams },
    responses: { 200: { description: 'Maintenance request', schema: requestDetailSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.linkGuestRequest(ctx, req.valid.params.id)),
  })
  // ── preventive maintenance ──
  .route({
    method: 'get',
    path: '/plans',
    summary: 'Preventive plans',
    middleware: [read, preventiveFeature],
    request: { query: listPlansQuery },
    responses: { 200: { description: 'Plans', schema: z.object({ items: z.array(planSchema) }) } },
    handler: (req) => withRCtx(req, (ctx) => preventive.listPlans(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/plans',
    summary: 'Create a preventive plan (every N days / weeks / months / occupied nights)',
    middleware: [
      can('maintenance.preventive.manage', { property: propertyFromRequest }),
      preventiveFeature,
    ],
    request: { body: createPlanBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: planSchema } },
    handler: (req) => withRCtx(req, (ctx) => preventive.createPlan(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/plans/:id',
    summary: 'Edit a preventive plan',
    middleware: [can('maintenance.preventive.manage'), preventiveFeature],
    request: { params: idParams, body: updatePlanBody },
    responses: { 200: { description: 'Updated', schema: planSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => preventive.updatePlan(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/plans/:id',
    summary: 'Delete (or deactivate when it has history) a preventive plan',
    middleware: [can('maintenance.preventive.manage'), preventiveFeature],
    request: { params: idParams },
    status: 204,
    responses: noContent,
    handler: async (req, res) => {
      await withRCtx(req, (ctx) => preventive.deletePlan(ctx, req.valid.params.id));
      res.status(204).end();
    },
  })
  .route({
    method: 'post',
    path: '/plans/run',
    summary: 'Generate now the work orders of the due plans (the daily job does the same)',
    middleware: [can('maintenance.preventive.manage'), preventiveFeature],
    responses: { 200: { description: 'Generation', schema: generationResultSchema } },
    handler: (req) => withRCtx(req, (ctx) => preventive.generatePreventive(ctx)),
  });
