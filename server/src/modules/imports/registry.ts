import type { ImportEntity } from './fields.js';
import { companiesHandler } from './handlers/companies.js';
import { guestsHandler } from './handlers/guests.js';
import { itemsHandler } from './handlers/items.js';
import { roomsHandler, roomTypesHandler } from './handlers/lodging.js';
import { ratesHandler } from './handlers/rates.js';
import { reservationsHandler } from './handlers/reservations.js';
import type { Handler } from './types.js';

/** One handler per importable entity (each writes through the business services of its module). */
export const HANDLERS: Record<ImportEntity, Handler<unknown>> = {
  guests: guestsHandler as unknown as Handler<unknown>,
  companies: companiesHandler as unknown as Handler<unknown>,
  room_types: roomTypesHandler as unknown as Handler<unknown>,
  rooms: roomsHandler as unknown as Handler<unknown>,
  rates: ratesHandler as unknown as Handler<unknown>,
  reservations: reservationsHandler as unknown as Handler<unknown>,
  items: itemsHandler as unknown as Handler<unknown>,
};
