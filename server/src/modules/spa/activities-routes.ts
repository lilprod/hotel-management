import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, canAny, requireFeature } from '../../http/helpers.js';
import { withRCtx } from '../reservations/context.js';
import {
  cancelBooking,
  chargeBooking,
  createActivity,
  createBooking,
  createSlot,
  getBooking,
  listActivities,
  listBookings,
  listSlots,
  payBooking,
  setBookingStatus,
  updateActivity,
  updateSlot,
} from './activities.js';
import { ACTIVITIES_FEATURE } from './common.js';
import { activitiesReport } from './reports.js';
import {
  activityBody,
  activityUpdate,
  bookingBody,
  bookingCancelBody,
  bookingsQuery,
  idParams,
  payBody,
  propertyQuery,
  reportQuery,
  roomChargeBody,
  slotBody,
  slotsQuery,
  slotUpdate,
} from './schemas.js';

const feature = requireFeature(ACTIVITIES_FEATURE);
const tags = ['activities'];
const read = canAny(['activities.read', 'activities.manage', 'activities.bookings.manage']);
const manage = can('activities.manage');
const book = canAny(['activities.bookings.manage', 'activities.manage']);
const attendanceBody = z.object({ status: z.enum(['ATTENDED', 'NO_SHOW']) });

export const activitiesRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    tags,
    summary: 'Activity catalogue',
    middleware: [read, feature],
    request: { query: propertyQuery },
    handler: (req) => withRCtx(req, (ctx) => listActivities(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'post',
    path: '/',
    tags,
    summary: 'Create an activity (price per person, capacity, guide)',
    middleware: [manage, feature],
    request: { body: activityBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createActivity(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/slots',
    tags,
    summary: 'Slots of a period with remaining places',
    middleware: [read, feature],
    request: { query: slotsQuery },
    handler: (req) => withRCtx(req, (ctx) => listSlots(ctx, req.valid.query)),
  })
  .route({
    method: 'patch',
    path: '/slots/:id',
    tags,
    summary: 'Edit or cancel a slot (never below the booked places)',
    middleware: [manage, feature],
    request: { params: idParams, body: slotUpdate },
    handler: (req) => withRCtx(req, (ctx) => updateSlot(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/bookings',
    tags,
    summary: 'Bookings',
    middleware: [read, feature],
    request: { query: bookingsQuery },
    handler: (req) => withRCtx(req, (ctx) => listBookings(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/bookings',
    tags,
    summary: 'Book places on a slot (capacity locked, 409 SLOT_FULL)',
    middleware: [book, feature],
    request: { body: bookingBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createBooking(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/bookings/:id',
    tags,
    summary: 'Booking',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getBooking(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/cancel',
    tags,
    summary: 'Cancel a booking (places released, settlement reversed)',
    middleware: [book, feature],
    request: { params: idParams, body: bookingCancelBody },
    handler: (req) =>
      withRCtx(req, (ctx) => cancelBooking(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/attendance',
    tags,
    summary: 'Attended or no-show',
    middleware: [book, feature],
    request: { params: idParams, body: attendanceBody },
    handler: (req) =>
      withRCtx(req, (ctx) => setBookingStatus(ctx, req.valid.params.id, req.valid.body.status)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/charge-room',
    tags,
    summary: 'Charge the booking to the room (idempotent)',
    middleware: [book, feature],
    request: { params: idParams, body: roomChargeBody },
    handler: (req) =>
      withRCtx(req, (ctx) => chargeBooking(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/bookings/:id/pay',
    tags,
    summary: 'Immediate payment (idempotent)',
    middleware: [book, feature],
    request: { params: idParams, body: payBody },
    handler: (req) => withRCtx(req, (ctx) => payBooking(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/reports',
    tags,
    summary: 'Participants and revenue per activity',
    middleware: [can('activities.reports.read'), feature],
    request: { query: reportQuery },
    handler: (req) => withRCtx(req, (ctx) => activitiesReport(ctx, req.valid.query)),
  })
  .route({
    method: 'patch',
    path: '/:id',
    tags,
    summary: 'Edit an activity',
    middleware: [manage, feature],
    request: { params: idParams, body: activityUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => updateActivity(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/:id/slots',
    tags,
    summary: 'Open a slot of an activity',
    middleware: [manage, feature],
    request: { params: idParams, body: slotBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createSlot(ctx, req.valid.params.id, req.valid.body)),
  });
