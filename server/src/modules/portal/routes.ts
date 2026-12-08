import type { Request, Response } from 'express';
import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, requireAuth, requireFeature } from '../../http/helpers.js';
import { AppError } from '../../lib/errors.js';
import { upload } from '../../lib/upload.js';
import { withIdempotency } from '../billing/idempotency.js';
import { withRCtx } from '../reservations/context.js';
import * as account from './account.js';
import * as booking from './booking.js';
import * as contact from './contact.js';
import * as desk from './desk.js';
import { portalSession } from './context.js';
import * as privacy from './privacy.js';
import * as s from './schemas.js';
import * as site from './site.js';
import * as stay from './stay.js';
import { captchaPublicConfig } from '../../lib/providers/captcha.js';

const tags = ['portal'];

/** Portal creation endpoints need an Idempotency-Key (doc 03): a retry never duplicates. */
function idempotent<T>(req: Request, res: Response, scope: string, status: number, fn: () => Promise<T>) {
  if (!req.header('idempotency-key'))
    throw new AppError('BAD_REQUEST', undefined, { detail: 'Idempotency-Key header is required' });
  return withIdempotency(req, res, `${scope}:${req.tenant?.id ?? ''}`, status, fn);
}

const sess = (req: Request) => portalSession(req);

// ───────────────────────────── public storefront ─────────────────────────────

/** `/api/v1/portal/site` — vitrine (PC-01) and availability for the booking path. */
export const siteRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/captcha',
    tags: ['portal: site'],
    public: true,
    summary: 'Captcha widget of the portal forms: provider and site key (none when not configured)',
    handler: (req) => captchaPublicConfig(req.services.config),
  })
  .route({
    method: 'get',
    path: '/',
    tags,
    public: true,
    summary: 'Storefront content: hotel, unit types, spa / restaurant / activities per plan',
    request: { query: s.siteQuery },
    handler: (req, res) => {
      res.set('Cache-Control', 'public, max-age=60');
      return site.siteContent(req, req.valid.query.locale, req.valid.query.propertyId);
    },
  })
  .route({
    method: 'get',
    path: '/availability',
    tags,
    public: true,
    summary: 'Sellable unit types and prices for a stay (feature portal.booking)',
    middleware: [requireFeature('portal.booking')],
    request: { query: s.siteAvailabilityQuery },
    handler: (req) => site.siteAvailability(req, req.valid.query),
  })
  .route({
    method: 'get',
    path: '/booking-quote',
    tags,
    public: true,
    summary: 'Total and deposit of a stay with its optional services, priced by the server',
    middleware: [requireFeature('portal.booking')],
    request: { query: s.bookingQuoteQuery },
    handler: (req) => site.bookingQuote(req, req.valid.query),
  })
  .route({
    method: 'get',
    path: '/photos/:id',
    tags,
    public: true,
    summary: 'Signed redirect to a unit type photo',
    request: { params: s.photoParams },
    handler: (req, res) => site.sitePhoto(req, res, req.valid.params.id),
  });

/** `/api/v1/portal/bookings` — online booking (feature `portal.booking`) and requests. */
export const bookingsRouter = createModuleRouter()
  .route({
    method: 'post',
    path: '/',
    tags,
    public: true,
    summary: 'Create a PENDING reservation (server-side prices, hold, optional declared deposit)',
    description:
      'Idempotency-Key required. Guest checkout (`guest`) or the signed-in account. Rate limited, captcha hook, honeypot.',
    middleware: [requireFeature('portal.booking')],
    request: { body: s.bookingBody },
    status: 201,
    handler: (req, res) =>
      idempotent(req, res, 'portal.booking', 201, () => booking.createBooking(req, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/requests',
    tags,
    public: true,
    summary: 'Standard plan: a non-binding booking request notified to the reception',
    request: { body: s.requestBody },
    status: 201,
    handler: (req, res) =>
      idempotent(req, res, 'portal.request', 201, () =>
        booking.createBookingRequest(req, req.valid.body),
      ),
  })
  .route({
    method: 'post',
    path: '/attachments',
    tags,
    public: true,
    summary: 'Stage a deposit receipt (multipart field `file`, image or PDF, 5 MB)',
    middleware: [
      requireFeature('portal.booking'),
      upload({
        field: 'file',
        maxBytes: booking.ATTACHMENT_MAX_BYTES,
        mimeTypes: booking.ATTACHMENT_MIMES,
      }),
    ],
    status: 201,
    handler: (req) =>
      booking.uploadAttachment(req, (req as Request & { file?: never }).file as never),
  });

/** `/api/v1/portal/contact` — public contact form of the storefront (FIX-9, every plan). */
export const contactRouter = createModuleRouter().route({
  method: 'post',
  path: '/',
  tags,
  public: true,
  summary: 'Send a message to the hotel from the storefront contact form',
  description:
    'Idempotency-Key required. Rate limited per IP and per e-mail, honeypot `website`, captcha (422 CAPTCHA_FAILED). The tenant comes from the host.',
  middleware: [requireFeature('lodging.core')],
  request: { body: s.contactBody },
  status: 201,
  handler: (req, res) =>
    idempotent(req, res, 'portal.contact', 201, () =>
      contact.createContactMessage(req, req.valid.body),
    ),
});

// ───────────────────────────── signed-in guest ─────────────────────────────

const me = [requireAuth('portal')];
const stayFeature = (k: string) => [...me, requireFeature(k)];

/** `/api/v1/portal/me` — everything is scoped to the guest of the token (`guest_id = self`). */
export const meRouter = createModuleRouter()
  // account (PC-03)
  .route({
    method: 'get',
    path: '/reservations',
    tags,
    summary: 'My upcoming / past reservations',
    middleware: me,
    request: { query: s.listQuery },
    handler: async (req) => account.listReservations(await sess(req), req.valid.query.scope),
  })
  .route({
    method: 'get',
    path: '/reservations/:id',
    tags,
    summary: 'One of my reservations',
    middleware: me,
    request: { params: s.idParams },
    handler: async (req) => account.getReservationOf(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'get',
    path: '/reservations/:id/quote',
    tags,
    summary: 'Server-side price of a change of dates / occupancy (no write)',
    middleware: me,
    request: { params: s.idParams, query: s.quoteModifyQuery },
    handler: async (req) =>
      account.quoteChange(await sess(req), req.valid.params.id, req.valid.query),
  })
  .route({
    method: 'patch',
    path: '/reservations/:id',
    tags,
    summary: 'Change dates / occupancy (re-quoted by the server)',
    middleware: me,
    request: { params: s.idParams, body: s.modifyBody },
    handler: async (req) =>
      account.modifyReservation(await sess(req), req.valid.params.id, req.valid.body),
  })
  .route({
    method: 'get',
    path: '/reservations/:id/cancellation',
    tags,
    summary: 'Cancellation fee by the tenant policy, if cancelled now',
    middleware: me,
    request: { params: s.idParams },
    handler: async (req) => account.cancellationPreview(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'post',
    path: '/reservations/:id/cancel',
    tags,
    summary: 'Cancel (the guest must accept the exact fee shown, when there is one)',
    middleware: me,
    request: { params: s.idParams, body: s.cancelPortalBody },
    handler: async (req) =>
      account.cancelOwn(await sess(req), req.valid.params.id, req.valid.body),
  })
  .route({
    method: 'post',
    path: '/reservations/:id/deposits',
    tags,
    summary: 'Declare a deposit (Mixx / Moov Money / transfer + reference) on my reservation',
    middleware: [...me, requireFeature('portal.booking')],
    request: { params: s.idParams, body: s.declareDepositBody },
    status: 201,
    handler: async (req, res) => {
      const session = await sess(req);
      return idempotent(req, res, 'portal.deposit', 201, () =>
        booking.declareDeposit(session, req.valid.params.id, req.valid.body),
      );
    },
  })
  // billing (PC-05)
  .route({
    method: 'get',
    path: '/invoices',
    tags,
    summary: 'My invoices and credit notes',
    middleware: me,
    handler: async (req) => account.listInvoicesOf(await sess(req)),
  })
  .route({
    method: 'get',
    path: '/invoices/:id/pdf',
    tags,
    summary: 'Signed URL (5 min) of one of my invoices',
    middleware: me,
    request: { params: s.idParams },
    handler: async (req) => account.invoiceLink(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'get',
    path: '/payments',
    tags,
    summary: 'My payments',
    middleware: me,
    handler: async (req) => account.listPaymentsOf(await sess(req)),
  })
  .route({
    method: 'get',
    path: '/loyalty',
    tags,
    summary: 'Points balance and tier (feature loyalty)',
    middleware: stayFeature('loyalty'),
    handler: async (req) => account.loyaltyOf(await sess(req)),
  })
  // stay (PC-04)
  .route({
    method: 'get',
    path: '/stay',
    tags,
    summary: 'My in-house stay and the services my hotel offers',
    middleware: me,
    handler: async (req) => stay.stayOverview(await sess(req)),
  })
  .route({
    method: 'get',
    path: '/requests',
    tags,
    summary: 'My requests during the stay',
    middleware: me,
    handler: async (req) => stay.listRequests(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/requests',
    tags,
    summary: 'Room service, equipment, maintenance or other request (in-house guests)',
    middleware: me,
    request: { body: s.guestRequestBody },
    status: 201,
    handler: async (req, res) => {
      const session = await sess(req);
      return idempotent(req, res, 'portal.guest-request', 201, () =>
        stay.createRequest(session, req.valid.body),
      );
    },
  })
  .route({
    method: 'get',
    path: '/requests/:id',
    tags,
    summary: 'Status of one of my requests',
    middleware: me,
    request: { params: s.idParams },
    handler: async (req) => stay.getRequest(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'post',
    path: '/requests/:id/cancel',
    tags,
    summary: 'Withdraw a request nobody started',
    middleware: me,
    request: { params: s.idParams },
    handler: async (req) => stay.cancelRequest(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'get',
    path: '/restaurant/outlets',
    tags,
    summary: 'Outlets and menus (feature restaurant)',
    middleware: stayFeature('restaurant'),
    request: { query: z.object({ locale: z.enum(['fr', 'en']).default('fr') }) },
    handler: async (req) => stay.restaurantOutlets(await sess(req), req.valid.query.locale),
  })
  .route({
    method: 'get',
    path: '/restaurant/slots',
    tags,
    summary: 'Bookable table slots (resident priority applied)',
    middleware: stayFeature('restaurant'),
    request: { query: s.tableAvailabilityQuery },
    handler: async (req) => stay.tableSlots(await sess(req), req.valid.query),
  })
  .route({
    method: 'post',
    path: '/restaurant/bookings',
    tags,
    summary: 'Book a table',
    middleware: stayFeature('restaurant'),
    request: { body: s.tableBookingBody },
    status: 201,
    handler: async (req) => stay.bookTable(await sess(req), req.valid.body),
  })
  .route({
    method: 'get',
    path: '/restaurant/bookings',
    tags,
    summary: 'My table bookings',
    middleware: stayFeature('restaurant'),
    handler: async (req) => stay.listTableBookings(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/restaurant/bookings/:id/cancel',
    tags,
    summary: 'Cancel a table booking',
    middleware: stayFeature('restaurant'),
    request: { params: s.idParams },
    handler: async (req) => stay.cancelTableBooking(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'get',
    path: '/spa/services',
    tags,
    summary: 'Treatments (feature spa)',
    middleware: stayFeature('spa'),
    request: { query: z.object({ locale: z.enum(['fr', 'en']).default('fr') }) },
    handler: async (req) => stay.spaServices(await sess(req), req.valid.query.locale),
  })
  .route({
    method: 'get',
    path: '/spa/slots',
    tags,
    summary: 'Free start times of a treatment on a day',
    middleware: stayFeature('spa'),
    request: { query: s.spaAvailabilityQuery },
    handler: async (req) => stay.spaSlots(await sess(req), req.valid.query),
  })
  .route({
    method: 'post',
    path: '/spa/appointments',
    tags,
    summary: 'Book a treatment (charged to the room for in-house guests)',
    middleware: stayFeature('spa'),
    request: { body: s.spaBookingBody },
    status: 201,
    handler: async (req) => stay.bookSpa(await sess(req), req.valid.body),
  })
  .route({
    method: 'get',
    path: '/spa/appointments',
    tags,
    summary: 'My treatments',
    middleware: stayFeature('spa'),
    handler: async (req) => stay.listSpaBookings(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/spa/appointments/:id/cancel',
    tags,
    summary: 'Cancel a treatment (late fee per spa settings)',
    middleware: stayFeature('spa'),
    request: { params: s.idParams },
    handler: async (req) => stay.cancelSpaBooking(await sess(req), req.valid.params.id),
  })
  .route({
    method: 'get',
    path: '/activities/slots',
    tags,
    summary: 'Activity slots with free places (feature activities)',
    middleware: stayFeature('activities'),
    request: { query: s.activitySlotsQuery },
    handler: async (req) => stay.activitySlots(await sess(req), req.valid.query),
  })
  .route({
    method: 'post',
    path: '/activities/bookings',
    tags,
    summary: 'Book places on an activity slot',
    middleware: stayFeature('activities'),
    request: { body: s.activityBookingBody },
    status: 201,
    handler: async (req) => stay.bookActivity(await sess(req), req.valid.body),
  })
  .route({
    method: 'get',
    path: '/activities/bookings',
    tags,
    summary: 'My activity bookings',
    middleware: stayFeature('activities'),
    handler: async (req) => stay.listActivityBookings(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/activities/bookings/:id/cancel',
    tags,
    summary: 'Cancel an activity booking',
    middleware: stayFeature('activities'),
    request: { params: s.idParams },
    handler: async (req) => stay.cancelActivityBooking(await sess(req), req.valid.params.id),
  })
  // privacy (PC-06)
  .route({
    method: 'get',
    path: '/privacy/consents',
    tags,
    summary: 'My consents: current choice and append-only history',
    middleware: me,
    handler: async (req) => privacy.myConsents(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/privacy/consents',
    tags,
    summary: 'Grant or withdraw a consent (adds a history line)',
    middleware: me,
    request: { body: s.consentBody },
    handler: async (req) => privacy.setConsent(await sess(req), req.valid.body),
  })
  .route({
    method: 'get',
    path: '/privacy/export',
    tags,
    summary: 'Export all my data (JSON)',
    middleware: me,
    handler: async (req, res) => {
      const out = await privacy.exportMyData(await sess(req));
      res.set('Content-Disposition', 'attachment; filename="my-data.json"');
      res.set('Cache-Control', 'no-store');
      return out;
    },
  })
  .route({
    method: 'get',
    path: '/privacy/deletion',
    tags,
    summary: 'My erasure requests',
    middleware: me,
    handler: async (req) => privacy.myDataRequests(await sess(req)),
  })
  .route({
    method: 'post',
    path: '/privacy/deletion',
    tags,
    summary: 'Ask for the erasure of my data (staff validation or automatic, per tenant setting)',
    middleware: me,
    request: { body: s.deletionBody },
    status: 201,
    handler: async (req) => privacy.requestDeletion(await sess(req), req.valid.body),
  });

// ───────────────────────────── staff desk ─────────────────────────────

const lodging = requireFeature('lodging.core');

/** `/api/v1/t/portal` — reception queues: portal bookings, declared deposits, requests. */
export const deskRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/summary',
    tags: ['portal desk'],
    summary: 'Counters of the reception queues',
    middleware: [can('portal.read')],
    handler: (req) =>
      withRCtx(req, async (ctx) => {
        const [bookings, deposits, requests, guestRequests, dataRequests, contactMessages] = await Promise.all([
          ctx.db.reservation.count({ where: { channel: 'PORTAL', status: 'PENDING' } }),
          ctx.db.depositDeclaration.count({ where: { status: 'SUBMITTED' } }),
          ctx.db.bookingRequest.count({ where: { status: 'PENDING' } }),
          ctx.db.guestRequest.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
          ctx.db.guestDataRequest.count({ where: { status: 'PENDING' } }),
          ctx.db.contactMessage.count({ where: { status: 'NEW' } }),
        ]);
        return { bookings, deposits, requests, guestRequests, dataRequests, contactMessages };
      }),
  })
  .route({
    method: 'get',
    path: '/bookings',
    tags: ['portal desk'],
    summary: 'Reservations created from the portal (PENDING by default)',
    middleware: [can('portal.read'), lodging],
    request: { query: s.deskListQuery },
    handler: (req) => withRCtx(req, (ctx) => desk.listBookings(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/confirm',
    tags: ['portal desk'],
    summary: 'Confirm a PENDING portal reservation without deposit',
    middleware: [can('portal.manage'), can('reservations.update'), lodging],
    request: { params: s.idParams, body: s.confirmBookingBody },
    handler: (req) =>
      withRCtx(req, (ctx) => desk.confirmBooking(ctx, req.valid.params.id, req.valid.body.notifyGuest)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/decline',
    tags: ['portal desk'],
    summary: 'Decline a PENDING portal reservation (units freed, no fee)',
    middleware: [can('portal.manage'), can('reservations.cancel'), lodging],
    request: { params: s.idParams, body: s.declineBody },
    handler: (req) =>
      withRCtx(req, (ctx) => desk.declineBooking(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/deposits',
    tags: ['portal desk'],
    summary: 'Declared deposits (SUBMITTED by default) with receipt link',
    middleware: [can('portal.read'), lodging],
    request: { query: s.deskListQuery },
    handler: (req) => withRCtx(req, (ctx) => desk.listDeposits(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/deposits/:id/approve',
    tags: ['portal desk'],
    summary: 'Validate a deposit: folio payment (same method and reference) + reservation CONFIRMED',
    middleware: [can('portal.manage'), can('folio.pay'), lodging],
    request: { params: s.idParams },
    handler: (req) => withRCtx(req, (ctx) => desk.approveDeposit(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/deposits/:id/reject',
    tags: ['portal desk'],
    summary: 'Reject a declared deposit with a reason (the guest is told)',
    middleware: [can('portal.manage'), lodging],
    request: { params: s.idParams, body: s.rejectBody },
    handler: (req) =>
      withRCtx(req, (ctx) => desk.rejectDeposit(ctx, req.valid.params.id, req.valid.body.reason)),
  })
  .route({
    method: 'get',
    path: '/booking-requests',
    tags: ['portal desk'],
    summary: 'Storefront booking requests (Standard plan)',
    middleware: [can('portal.read')],
    request: { query: s.deskListQuery },
    handler: (req) => withRCtx(req, (ctx) => desk.listBookingRequests(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/booking-requests/:id/handle',
    tags: ['portal desk'],
    summary: 'Mark a request converted into a reservation, or declined',
    middleware: [can('portal.manage')],
    request: { params: s.idParams, body: s.requestHandleBody },
    handler: (req) =>
      withRCtx(req, (ctx) => desk.handleBookingRequest(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/contact-messages',
    tags: ['portal desk'],
    summary: 'Messages of the storefront contact form (NEW by default, newest first, cursor)',
    middleware: [can('portal.read'), lodging],
    request: { query: s.contactListQuery },
    handler: (req) => withRCtx(req, (ctx) => contact.listContactMessages(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/contact-messages/:id/handle',
    tags: ['portal desk'],
    summary: 'Mark a contact message handled (idempotent, audited)',
    middleware: [can('portal.manage'), lodging],
    request: { params: s.idParams },
    handler: (req) => withRCtx(req, (ctx) => contact.handleContactMessage(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/guest-requests',
    tags: ['portal desk'],
    summary: 'Guest requests during stays (OPEN / IN_PROGRESS by default)',
    middleware: [can('portal.read')],
    request: { query: s.deskListQuery },
    handler: (req) => withRCtx(req, (ctx) => desk.listGuestRequests(ctx, req.valid.query)),
  })
  .route({
    method: 'patch',
    path: '/guest-requests/:id',
    tags: ['portal desk'],
    summary: 'Update the status of a guest request (pushed live to the guest)',
    middleware: [can('portal.manage')],
    request: { params: s.idParams, body: s.guestRequestStatusBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        desk.setGuestRequestStatus(ctx, req.valid.params.id, req.valid.body.status),
      ),
  })
  .route({
    method: 'get',
    path: '/data-requests',
    tags: ['portal desk'],
    summary: 'Erasure requests of guests',
    middleware: [can('guests.anonymize')],
    request: { query: s.deskListQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => privacy.listDataRequests(ctx, req.valid.query.status)),
  })
  .route({
    method: 'post',
    path: '/data-requests/:id/decision',
    tags: ['portal desk'],
    summary: 'Approve (anonymizes the guest, irreversible) or reject an erasure request',
    middleware: [can('guests.anonymize')],
    request: { params: s.idParams, body: s.dataRequestDecision },
    handler: (req) =>
      withRCtx(req, (ctx) => privacy.decideDataRequest(ctx, req.valid.params.id, req.valid.body)),
  });
