import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { withIdempotency } from '../billing/idempotency.js';
import { withRCtx } from '../reservations/context.js';
import { loyaltyReport } from './report.js';
import * as s from './schemas.js';
import * as svc from './service.js';

const feature = requireFeature('loyalty');
const tags = ['Loyalty'];

export const loyaltyRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/program',
    tags,
    summary: 'Loyalty program of the tenant (rules, tiers with member counts)',
    middleware: [can('loyalty.read'), feature],
    responses: { 200: { description: 'Program', schema: s.programResult } },
    handler: (req) => withRCtx(req, (c) => svc.getProgram(c)),
  })
  .route({
    method: 'put',
    path: '/program',
    tags,
    summary: 'Creates or updates the program (one active program per tenant)',
    middleware: [can('loyalty.manage'), feature],
    request: { body: s.programBody },
    responses: { 200: { description: 'Program', schema: s.programResult } },
    handler: (req) => withRCtx(req, (c) => svc.saveProgram(c, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/tiers',
    tags,
    summary: 'Adds a tier (threshold, discount, perks, VIP)',
    middleware: [can('loyalty.manage'), feature],
    request: { body: s.tierBody },
    status: 201,
    responses: { 201: { description: 'Tier', schema: s.tierSchema } },
    handler: (req) => withRCtx(req, (c) => svc.createTier(c, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/tiers/:id',
    tags,
    summary: 'Updates a tier (applies to members at the next recalculation)',
    middleware: [can('loyalty.manage'), feature],
    request: { params: s.idParams, body: s.tierPatch },
    responses: { 200: { description: 'Tier', schema: s.tierSchema } },
    handler: (req) => withRCtx(req, (c) => svc.updateTier(c, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/tiers/:id',
    tags,
    summary: 'Deletes a tier no member holds',
    middleware: [can('loyalty.manage'), feature],
    request: { params: s.idParams },
    responses: { 200: { description: 'Deleted', schema: z.object({ deleted: z.boolean() }) } },
    handler: (req) => withRCtx(req, (c) => svc.deleteTier(c, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/guests/:guestId',
    tags,
    summary: 'Loyalty of a guest: balance and its value, tier, next tier, upcoming expiries',
    middleware: [can('loyalty.read'), feature],
    request: { params: s.guestParams },
    responses: { 200: { description: 'Guest loyalty', schema: s.guestLoyaltySchema } },
    handler: (req) => withRCtx(req, (c) => svc.guestLoyalty(c, req.valid.params.guestId)),
  })
  .route({
    method: 'post',
    path: '/guests/:guestId/enroll',
    tags,
    summary: 'Enrols a guest in the active program (idempotent)',
    middleware: [can('loyalty.manage'), feature],
    request: { params: s.guestParams },
    responses: { 200: { description: 'Guest loyalty', schema: s.guestLoyaltySchema } },
    handler: (req) => withRCtx(req, (c) => svc.enroll(c, req.valid.params.guestId)),
  })
  .route({
    method: 'get',
    path: '/accounts/:id/transactions',
    tags,
    summary: 'Ledger of an account, newest first (immutable)',
    middleware: [can('loyalty.read'), feature],
    request: { params: s.idParams, query: s.transactionsQuery },
    responses: { 200: { description: 'Page', schema: s.transactionPage } },
    handler: (req) =>
      withRCtx(req, (c) => svc.listTransactions(c, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/accounts/:id/adjustments',
    tags,
    summary: 'Manual adjustment (signed points, reason mandatory, audited) — Idempotency-Key',
    middleware: [can('loyalty.adjust'), feature],
    request: { params: s.idParams, body: s.adjustBody },
    status: 201,
    responses: { 201: { description: 'Adjusted', schema: s.mutationResult } },
    handler: (req, res) =>
      withIdempotency(req, res, `loyalty-adjust:${req.valid.params.id}`, 201, () =>
        withRCtx(req, (c) => svc.adjust(c, req.valid.params.id, req.valid.body)),
      ),
  })
  .route({
    method: 'post',
    path: '/transactions/:id/reverse',
    tags,
    summary: 'Exact counter-entry of a ledger line (reason mandatory, audited)',
    middleware: [can('loyalty.adjust'), feature],
    request: { params: s.idParams, body: s.reverseBody },
    status: 201,
    responses: { 201: { description: 'Reversed', schema: s.mutationResult } },
    handler: (req) =>
      withRCtx(req, (c) => svc.reverseTransaction(c, req.valid.params.id, req.valid.body.reason)),
  })
  .route({
    method: 'post',
    path: '/expiry/run',
    tags,
    summary:
      'Runs the expiry and tier recalculation now (also run daily by the loyalty-expiry job)',
    middleware: [can('loyalty.manage'), feature],
    responses: { 200: { description: 'Run', schema: s.expiryResult } },
    handler: (req) => withRCtx(req, (c) => svc.runExpiry(c)),
  })
  .route({
    method: 'get',
    path: '/report',
    tags,
    summary: 'Accounting report: points in circulation and liability, flows of the period',
    middleware: [can('loyalty.read'), feature],
    request: { query: s.reportQuery },
    responses: { 200: { description: 'Report', schema: s.reportSchema } },
    handler: (req) => withRCtx(req, (c) => loyaltyReport(c, req.valid.query)),
  });
