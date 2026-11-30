import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { withRCtx } from '../reservations/context.js';
import { addCommunication, listCommunications } from './communications.js';
import { addConsent, getConsents } from './consents.js';
import { findDuplicates, mergeGuests, previewMerge } from './merge.js';
import { listPreferences, savePreferences } from './preferences.js';
import { anonymizeGuest, exportGuest, retentionCandidates } from './privacy.js';
import { getProfile, listStays } from './profile.js';
import {
  addCommunicationBody,
  addConsentBody,
  anonymizeBody,
  communicationPage,
  communicationSchema,
  consentSchema,
  consentStateSchema,
  createGuestBody,
  duplicatesQuery,
  duplicatesSchema,
  guestPage,
  guestSchema,
  idParams,
  listCommunicationsQuery,
  listGuestsQuery,
  listStaysQuery,
  mergeBody,
  mergePreviewSchema,
  mergeResultSchema,
  preferencesSchema,
  profileSchema,
  retentionQuery,
  retentionSchema,
  savePreferencesBody,
  stayPage,
  updateGuestBody,
} from './schemas.js';
import * as service from './service.js';

const feature = requireFeature('lodging.core');
/** CRM routes (L9): feature `crm.core`. */
const crm = requireFeature('crm.core');
const tags = ['CRM'];

export const guestsRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    summary: 'Search guests by name, phone or e-mail (trigram similarity)',
    middleware: [can('guests.read'), feature],
    request: { query: listGuestsQuery },
    responses: { 200: { description: 'Page', schema: guestPage } },
    handler: (req) => withRCtx(req, (ctx) => service.listGuests(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/',
    summary: 'Create a guest (identity document number encrypted at rest)',
    middleware: [can('guests.create'), feature],
    request: { body: createGuestBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: guestSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.createGuest(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/duplicates',
    tags,
    summary: 'Duplicate candidates: same e-mail, same normalized phone (+228), similar name',
    middleware: [can('guests.merge'), crm],
    request: { query: duplicatesQuery },
    responses: { 200: { description: 'Candidate pairs', schema: duplicatesSchema } },
    handler: (req) => withRCtx(req, (ctx) => findDuplicates(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/retention',
    tags,
    summary: 'Guests past the retention period (crm.retention_months): anonymization candidates',
    middleware: [can('guests.anonymize'), crm],
    request: { query: retentionQuery },
    responses: { 200: { description: 'Candidates', schema: retentionSchema } },
    handler: (req) => withRCtx(req, (ctx) => retentionCandidates(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/merge/preview',
    tags,
    summary:
      'Merge preview: what moves, which fields and preferences conflict (nothing is written)',
    middleware: [can('guests.merge'), crm],
    request: { body: mergeBody },
    responses: { 200: { description: 'Preview', schema: mergePreviewSchema } },
    handler: (req) => withRCtx(req, (ctx) => previewMerge(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/merge',
    tags,
    summary: 'Merges a duplicate (source) into a guest (target): transactional, audited',
    middleware: [can('guests.merge'), crm],
    request: { body: mergeBody },
    responses: { 200: { description: 'Target guest and report', schema: mergeResultSchema } },
    handler: (req) => withRCtx(req, (ctx) => mergeGuests(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id',
    summary: 'Guest profile',
    middleware: [can('guests.read'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Guest', schema: guestSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.getGuest(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/:id',
    summary: 'Update a guest (incl. blacklist flag)',
    middleware: [can('guests.update'), feature],
    request: { params: idParams, body: updateGuestBody },
    responses: { 200: { description: 'Updated', schema: guestSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateGuest(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id/profile',
    tags,
    summary: 'Guest 360: identity, preferences, stays, revenue, communications, consents, alerts',
    middleware: [can('guests.read'), crm],
    request: { params: idParams },
    responses: { 200: { description: 'Profile', schema: profileSchema } },
    handler: (req) => withRCtx(req, (ctx) => getProfile(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/:id/stays',
    tags,
    summary: 'Stay history (reservations and folios), cursor-paginated',
    middleware: [can('guests.read'), crm],
    request: { params: idParams, query: listStaysQuery },
    responses: { 200: { description: 'Page', schema: stayPage } },
    handler: (req) => withRCtx(req, (ctx) => listStays(ctx, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/:id/preferences',
    tags,
    summary: 'Preferences (pillow, diet, allergies, floor, bed…)',
    middleware: [can('guests.read'), crm],
    request: { params: idParams },
    responses: { 200: { description: 'Preferences', schema: preferencesSchema } },
    handler: (req) => withRCtx(req, (ctx) => listPreferences(ctx, req.valid.params.id)),
  })
  .route({
    method: 'put',
    path: '/:id/preferences',
    tags,
    summary: 'Upserts preferences by key (null deletes a key)',
    middleware: [can('guests.update'), crm],
    request: { params: idParams, body: savePreferencesBody },
    responses: { 200: { description: 'Preferences', schema: preferencesSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => savePreferences(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id/communications',
    tags,
    summary: 'Communication journal (e-mails sent, notes, calls, special requests), newest first',
    middleware: [can('guests.read'), crm],
    request: { params: idParams, query: listCommunicationsQuery },
    responses: { 200: { description: 'Page', schema: communicationPage } },
    handler: (req) =>
      withRCtx(req, (ctx) => listCommunications(ctx, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/:id/communications',
    tags,
    summary: 'Logs a note, a call or a special request',
    middleware: [can('guests.update'), crm],
    request: { params: idParams, body: addCommunicationBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: communicationSchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => addCommunication(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id/consents',
    tags,
    summary: 'Consents: current state per purpose and immutable history',
    middleware: [can('guests.read'), crm],
    request: { params: idParams },
    responses: { 200: { description: 'Consents', schema: consentStateSchema } },
    handler: (req) => withRCtx(req, (ctx) => getConsents(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/:id/consents',
    tags,
    summary: 'Records a consent or its withdrawal (append-only history)',
    middleware: [can('guests.update'), crm],
    request: { params: idParams, body: addConsentBody },
    status: 201,
    responses: {
      201: {
        description: 'Recorded',
        schema: consentStateSchema.pick({ current: true }).extend({ consent: consentSchema }),
      },
    },
    handler: (req) => withRCtx(req, (ctx) => addConsent(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id/export',
    tags,
    summary: 'Complete JSON export of a guest (right of access) — guests.export, audited',
    middleware: [can('guests.export'), crm],
    request: { params: idParams },
    responses: { 200: { description: 'JSON document' } },
    handler: (req, res) => {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="guest-${req.valid.params.id}.json"`,
      );
      return withRCtx(req, (ctx) => exportGuest(ctx, req.valid.params.id));
    },
  })
  .route({
    method: 'post',
    path: '/:id/anonymize',
    tags,
    summary:
      'Irreversible anonymization (identity, contacts, document); financial and police records kept',
    middleware: [can('guests.anonymize'), crm],
    request: { params: idParams, body: anonymizeBody },
    responses: { 200: { description: 'Anonymized guest', schema: guestSchema } },
    handler: (req) => withRCtx(req, (ctx) => anonymizeGuest(ctx, req.valid.params.id)),
  });
