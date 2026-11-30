import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { upload } from '../../lib/upload.js';
import { IMAGE_MIME_TYPES } from '../maintenance/files.js';
import { invalid, propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import { photoUrlSchema } from '../maintenance/schemas.js';
import {
  claimBody,
  declareBody,
  disposeBody,
  idParams,
  itemDetailSchema,
  itemPage,
  itemSchema,
  listQuery,
  photoParams,
  returnBody,
  updateBody,
} from './schemas.js';
import * as service from './service.js';

const feature = requireFeature('lodging.core');
const imageUpload = upload({ mimeTypes: IMAGE_MIME_TYPES, maxBytes: 5_000_000 });
const one = { 200: { description: 'Item', schema: itemSchema } };

export const lostFoundRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    summary: 'Found items register (filters: status, guest, room, overdue for disposal)',
    middleware: [can('lost_found.read', { property: propertyFromRequest }), feature],
    request: { query: listQuery },
    responses: { 200: { description: 'Items', schema: itemPage } },
    handler: (req) => withRCtx(req, (ctx) => service.list(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/',
    summary: 'Declare a found item',
    middleware: [can('lost_found.declare', { property: propertyFromRequest }), feature],
    request: { body: declareBody },
    status: 201,
    responses: { 201: { description: 'Declared', schema: itemSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.declare(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id',
    summary: 'Item with its journal and photos',
    middleware: [can('lost_found.read'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Item', schema: itemDetailSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.get(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/:id',
    summary: 'Edit a found item',
    middleware: [can('lost_found.declare'), feature],
    request: { params: idParams, body: updateBody },
    responses: one,
    handler: (req) =>
      withRCtx(req, (ctx) => service.update(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/claim',
    summary: 'A guest claims the item',
    middleware: [can('lost_found.manage'), feature],
    request: { params: idParams, body: claimBody },
    responses: one,
    handler: (req) =>
      withRCtx(req, (ctx) => service.claim(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/return',
    summary: 'Hand the item back to the guest (linked to the guest record)',
    middleware: [can('lost_found.manage'), feature],
    request: { params: idParams, body: returnBody },
    responses: one,
    handler: (req) =>
      withRCtx(req, (ctx) => service.giveBack(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/dispose',
    summary: 'Destroy or donate the item once the retention delay has elapsed',
    middleware: [can('lost_found.manage'), feature],
    request: { params: idParams, body: disposeBody },
    responses: one,
    handler: (req) =>
      withRCtx(req, (ctx) => service.dispose(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/photos',
    summary: 'Upload a photo (multipart field `file`, jpeg/png/webp ≤ 5 MB)',
    middleware: [can('lost_found.declare'), feature, imageUpload],
    request: { params: idParams },
    status: 201,
    responses: { 201: { description: 'Uploaded', schema: photoUrlSchema } },
    handler: (req) => {
      const file = req.file;
      if (!file) throw invalid('file', 'A file is required', 'required');
      return withRCtx(req, (ctx) => service.addPhoto(ctx, req.valid.params.id, file));
    },
  })
  .route({
    method: 'delete',
    path: '/:id/photos/:fileId',
    summary: 'Remove a photo',
    middleware: [can('lost_found.declare'), feature],
    request: { params: photoParams },
    status: 204,
    responses: { 204: { description: 'Deleted' } },
    handler: async (req, res) => {
      await withRCtx(req, (ctx) =>
        service.removePhoto(ctx, req.valid.params.id, req.valid.params.fileId),
      );
      res.status(204).end();
    },
  });
