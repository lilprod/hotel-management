import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { withRCtx } from '../reservations/context.js';
import {
  companyDetailSchema,
  companyPage,
  companyReservationPage,
  companySchema,
  createCompanyBody,
  idParams,
  listCompaniesQuery,
  listCompanyReservationsQuery,
  updateCompanyBody,
} from './schemas.js';
import * as service from './service.js';

const feature = requireFeature('crm.core');
const tags = ['Companies'];

/** Companies (OP-34): CRUD, negotiated conditions, credit ceiling, reservations and account. */
export const companiesRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    tags,
    summary: 'Companies (search by name or tax id), with the city-ledger balance when allowed',
    middleware: [can('guests.read'), feature],
    request: { query: listCompaniesQuery },
    responses: { 200: { description: 'Page', schema: companyPage } },
    handler: (req) => withRCtx(req, (ctx) => service.listCompanies(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/',
    tags,
    summary: 'Creates a company (conditions, NIF, contact, negotiated rate plan, credit ceiling)',
    middleware: [can('guests.create'), feature],
    request: { body: createCompanyBody },
    status: 201,
    responses: { 201: { description: 'Created', schema: companySchema } },
    handler: (req) => withRCtx(req, (ctx) => service.createCompany(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/:id',
    tags,
    summary: 'Company with reservation counts and its city-ledger accounts (city_ledger.read)',
    middleware: [can('guests.read'), feature],
    request: { params: idParams },
    responses: { 200: { description: 'Company', schema: companyDetailSchema } },
    handler: (req) => withRCtx(req, (ctx) => service.getCompany(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/:id',
    tags,
    summary: 'Updates a company',
    middleware: [can('guests.update'), feature],
    request: { params: idParams, body: updateCompanyBody },
    responses: { 200: { description: 'Updated', schema: companySchema } },
    handler: (req) =>
      withRCtx(req, (ctx) => service.updateCompany(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/:id',
    tags,
    summary: 'Deletes a company (soft); refused with active reservations or an unsettled account',
    middleware: [can('guests.update'), feature],
    request: { params: idParams },
    responses: {
      200: {
        description: 'Deleted',
        schema: z.object({ id: z.string().uuid(), deleted: z.literal(true) }),
      },
    },
    handler: (req) => withRCtx(req, (ctx) => service.deleteCompany(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/:id/reservations',
    tags,
    summary: 'Reservations booked for the company, newest first',
    middleware: [can('guests.read'), feature],
    request: { params: idParams, query: listCompanyReservationsQuery },
    responses: { 200: { description: 'Page', schema: companyReservationPage } },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        service.listCompanyReservations(ctx, req.valid.params.id, req.valid.query),
      ),
  });
