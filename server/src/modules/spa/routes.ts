import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, canAny, requireFeature } from '../../http/helpers.js';
import { withRCtx } from '../reservations/context.js';
import { chargeAppointment, payAppointment, reverseAppointment } from './appointment-settlement.js';
import {
  availability,
  cancelAppointment,
  createAppointment,
  getAppointment,
  listAppointments,
  markNoShow,
  moveAppointment,
  planning,
  previewAlerts,
  setStatus,
} from './appointments.js';
import {
  createRoom,
  createService,
  createTherapist,
  createUnavailability,
  deleteService,
  deleteUnavailability,
  listRooms,
  listServices,
  listTherapists,
  listUnavailabilities,
  setHours,
  updateRoom,
  updateService,
  updateTherapist,
} from './catalog.js';
import { SPA_FEATURE } from './common.js';
import {
  bookPackage,
  cancelPackageBooking,
  createPackage,
  getPackageBooking,
  listPackageBookings,
  listPackages,
  updatePackage,
} from './packages.js';
import { guestRecords, saveRecord } from './records.js';
import { spaOccupancy, spaRevenue } from './reports.js';
import {
  appointmentBody,
  availabilityQuery,
  cancelBody,
  hoursBody,
  idParams,
  listAppointmentsQuery,
  listServicesQuery,
  moveBody,
  noShowBody,
  packageBody,
  packageBookBody,
  packageBookingsQuery,
  packageCancelBody,
  packageUpdate,
  payBody,
  planningQuery,
  propertyQuery,
  recordBody,
  recordsQuery,
  reportQuery,
  reverseBody,
  roomBody,
  roomChargeBody,
  roomUpdate,
  serviceBody,
  serviceUpdate,
  statusBody,
  therapistBody,
  therapistUpdate,
  unavailabilityBody,
  unavailabilityQuery,
} from './schemas.js';

const feature = requireFeature(SPA_FEATURE);
const tags = ['spa'];
const read = canAny(['spa.appointments.read', 'spa.appointments.manage', 'spa.services.manage']);
const manage = canAny(['spa.appointments.manage']);
const catalog = canAny(['spa.services.manage']);
const packagesRead = canAny(['spa.packages.manage', 'spa.appointments.read', 'reservations.read']);
const packagesManage = can('spa.packages.manage');
const alertsQuery = z.object({ guestId: z.uuid(), serviceId: z.uuid() });

export const spaRouter = createModuleRouter()
  // ── catalogue ──
  .route({
    method: 'get',
    path: '/services',
    tags,
    summary: 'Treatment catalogue',
    middleware: [read, feature],
    request: { query: listServicesQuery },
    handler: (req) => withRCtx(req, (ctx) => listServices(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/services',
    tags,
    summary: 'Create a treatment (duration, preparation, cleaning, price, tax, resources)',
    middleware: [catalog, feature],
    request: { body: serviceBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createService(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/services/:id',
    tags,
    summary: 'Edit a treatment',
    middleware: [catalog, feature],
    request: { params: idParams, body: serviceUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => updateService(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/services/:id',
    tags,
    summary: 'Withdraw a treatment from the catalogue',
    middleware: [catalog, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => deleteService(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/therapists',
    tags,
    summary: 'Therapists with skills and weekly hours',
    middleware: [read, feature],
    request: { query: propertyQuery },
    handler: (req) => withRCtx(req, (ctx) => listTherapists(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'post',
    path: '/therapists',
    tags,
    summary: 'Create a therapist (existing employee or new SPA employee)',
    middleware: [catalog, feature],
    request: { body: therapistBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createTherapist(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/therapists/:id',
    tags,
    summary: 'Edit a therapist',
    middleware: [catalog, feature],
    request: { params: idParams, body: therapistUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => updateTherapist(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'put',
    path: '/therapists/:id/hours',
    tags,
    summary: 'Replace the weekly hours of a therapist',
    middleware: [catalog, feature],
    request: { params: idParams, body: hoursBody },
    handler: (req) => withRCtx(req, (ctx) => setHours(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/rooms',
    tags,
    summary: 'Treatment rooms',
    middleware: [read, feature],
    request: { query: propertyQuery },
    handler: (req) => withRCtx(req, (ctx) => listRooms(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'post',
    path: '/rooms',
    tags,
    summary: 'Create a treatment room',
    middleware: [catalog, feature],
    request: { body: roomBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createRoom(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/rooms/:id',
    tags,
    summary: 'Edit a treatment room',
    middleware: [catalog, feature],
    request: { params: idParams, body: roomUpdate },
    handler: (req) => withRCtx(req, (ctx) => updateRoom(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/unavailabilities',
    tags,
    summary: 'Absences, maintenance and closures of a period',
    middleware: [read, feature],
    request: { query: unavailabilityQuery },
    handler: (req) => withRCtx(req, (ctx) => listUnavailabilities(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/unavailabilities',
    tags,
    summary: 'Declare an absence, a room maintenance or a spa closure',
    middleware: [catalog, feature],
    request: { body: unavailabilityBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createUnavailability(ctx, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/unavailabilities/:id',
    tags,
    summary: 'Remove an unavailability',
    middleware: [catalog, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => deleteUnavailability(ctx, req.valid.params.id)),
  })
  // ── availability & appointments ──
  .route({
    method: 'get',
    path: '/availability',
    tags,
    summary:
      'Free slots of a treatment on a day (therapist and room both free, preparation included)',
    middleware: [read, feature],
    request: { query: availabilityQuery },
    handler: (req) => withRCtx(req, (ctx) => availability(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/alerts',
    tags,
    summary: 'Allergy / contra-indication alerts of a client for a treatment (EX-44)',
    middleware: [read, feature],
    request: { query: alertsQuery },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        previewAlerts(ctx, req.valid.query.guestId, req.valid.query.serviceId),
      ),
  })
  .route({
    method: 'get',
    path: '/planning',
    tags,
    summary: 'Planning of a day (therapists, rooms, appointments, unavailabilities)',
    middleware: [read, feature],
    request: { query: planningQuery },
    handler: (req) => withRCtx(req, (ctx) => planning(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/appointments',
    tags,
    summary: 'Appointments of a period',
    middleware: [read, feature],
    request: { query: listAppointmentsQuery },
    handler: (req) => withRCtx(req, (ctx) => listAppointments(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/appointments',
    tags,
    summary: 'Book a treatment (409 SLOT_TAKEN on a concurrent booking, 409 ALERTS to acknowledge)',
    middleware: [manage, feature],
    request: { body: appointmentBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createAppointment(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/appointments/:id',
    tags,
    summary: 'Appointment',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getAppointment(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/move',
    tags,
    summary: 'Move an appointment (time, therapist, room), checked by the engine',
    middleware: [manage, feature],
    request: { params: idParams, body: moveBody },
    handler: (req) =>
      withRCtx(req, (ctx) => moveAppointment(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/status',
    tags,
    summary: 'Confirm, start or complete an appointment',
    middleware: [manage, feature],
    request: { params: idParams, body: statusBody },
    handler: (req) => withRCtx(req, (ctx) => setStatus(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/cancel',
    tags,
    summary: 'Cancel an appointment (late-cancellation fee per policy)',
    middleware: [manage, feature],
    request: { params: idParams, body: cancelBody },
    handler: (req) =>
      withRCtx(req, (ctx) => cancelAppointment(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/no-show',
    tags,
    summary: 'Record a no-show (fee per policy)',
    middleware: [manage, feature],
    request: { params: idParams, body: noShowBody },
    handler: (req) => withRCtx(req, (ctx) => markNoShow(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/charge-room',
    tags,
    summary: 'Charge the treatment to the room (idempotent, folio.charge_room)',
    middleware: [manage, feature],
    request: { params: idParams, body: roomChargeBody },
    handler: (req) =>
      withRCtx(req, (ctx) => chargeAppointment(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/pay',
    tags,
    summary: 'Immediate payment (idempotent, pos.pay)',
    middleware: [manage, feature],
    request: { params: idParams, body: payBody },
    handler: (req) =>
      withRCtx(req, (ctx) => payAppointment(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/appointments/:id/reverse',
    tags,
    summary: 'Reverse a settled appointment (counter-entries, folio.reverse)',
    middleware: [manage, feature],
    request: { params: idParams, body: reverseBody },
    handler: (req) =>
      withRCtx(req, (ctx) => reverseAppointment(ctx, req.valid.params.id, req.valid.body)),
  })
  // ── treatment records (sensitive) ──
  .route({
    method: 'get',
    path: '/records',
    tags,
    summary: 'Treatment history of a client (spa.records.read, audited)',
    middleware: [can('spa.records.read'), feature],
    request: { query: recordsQuery },
    handler: (req) => withRCtx(req, (ctx) => guestRecords(ctx, req.valid.query)),
  })
  .route({
    method: 'put',
    path: '/appointments/:id/record',
    tags,
    summary: 'Therapist notes and contra-indications of an appointment',
    middleware: [can('spa.records.write'), feature],
    request: { params: idParams, body: recordBody },
    handler: (req) => withRCtx(req, (ctx) => saveRecord(ctx, req.valid.params.id, req.valid.body)),
  })
  // ── packages ──
  .route({
    method: 'get',
    path: '/packages',
    tags,
    summary: 'Packages with components and revenue split',
    middleware: [packagesRead, feature],
    request: { query: propertyQuery },
    handler: (req) => withRCtx(req, (ctx) => listPackages(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'post',
    path: '/packages',
    tags,
    summary: 'Create a package',
    middleware: [packagesManage, feature],
    request: { body: packageBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createPackage(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/packages/:id',
    tags,
    summary: 'Edit a package (components frozen once sold)',
    middleware: [packagesManage, feature],
    request: { params: idParams, body: packageUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => updatePackage(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/packages/:id/book',
    tags,
    summary: 'Sell a package: reservation + treatment / activity rights',
    middleware: [can('reservations.create'), feature],
    request: { params: idParams, body: packageBookBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => bookPackage(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/package-bookings',
    tags,
    summary: 'Package bookings with their rights',
    middleware: [packagesRead, feature],
    request: { query: packageBookingsQuery },
    handler: (req) => withRCtx(req, (ctx) => listPackageBookings(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/package-bookings/:id',
    tags,
    summary: 'Package booking',
    middleware: [packagesRead, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getPackageBooking(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/package-bookings/:id/cancel',
    tags,
    summary: 'Cancel a package booking (reservation, appointments, counter-entries)',
    middleware: [can('reservations.cancel'), feature],
    request: { params: idParams, body: packageCancelBody },
    handler: (req) =>
      withRCtx(req, (ctx) => cancelPackageBooking(ctx, req.valid.params.id, req.valid.body)),
  })
  // ── reports ──
  .route({
    method: 'get',
    path: '/reports/revenue',
    tags,
    summary: 'Spa revenue by therapist, treatment and day',
    middleware: [can('spa.reports.read'), feature],
    request: { query: reportQuery },
    handler: (req) => withRCtx(req, (ctx) => spaRevenue(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/occupancy',
    tags,
    summary: 'Occupancy of therapists and treatment rooms',
    middleware: [can('spa.reports.read'), feature],
    request: { query: reportQuery },
    handler: (req) => withRCtx(req, (ctx) => spaOccupancy(ctx, req.valid.query)),
  });
