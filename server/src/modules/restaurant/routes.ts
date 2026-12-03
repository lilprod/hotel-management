import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { withIdempotency } from '../billing/idempotency.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import { applyComp, applyDiscount } from './adjustments.js';
import { kitchenBoard, orderTicket, sendToKitchen, serveAll, setItemStatus } from './kitchen.js';
import {
  createCategory,
  createItem,
  createSpecial,
  deleteCategory,
  deleteItem,
  deleteSpecial,
  getMenu,
  setAvailability,
  updateCategory,
  updateItem,
} from './menu.js';
import {
  addItems,
  createOrder,
  getOrder,
  listOrders,
  requestBill,
  splitOrder,
  transferOrder,
  updateLine,
  updateOrder,
  voidLine,
} from './orders.js';
import {
  createOutlet,
  createTable,
  deleteTable,
  floorView,
  listOutlets,
  listTables,
  saveLayout,
  updateOutlet,
  updateTable,
} from './outlets.js';
import { adjustmentsReport, salesReport } from './reports.js';
import {
  addItemsBody,
  availabilityBody,
  availabilityQuery,
  categoryBody,
  categoryParams,
  categoryPatch,
  compBody,
  createItemBody,
  createOrderBody,
  createOutletBody,
  createTableBody,
  discountBody,
  idParams,
  itemParams,
  itemStatusBody,
  kitchenQuery,
  layoutBody,
  listOrdersQuery,
  listOutletsQuery,
  listTableReservationsQuery,
  menuQuery,
  orderItemParams,
  payBody,
  reservationStatusBody,
  roomChargeBody,
  salesQuery,
  sendBody,
  specialBody,
  specialParams,
  splitBody,
  tableParams,
  tableReservationBody,
  ticketQuery,
  transferBody,
  updateItemBody,
  updateItemLineBody,
  updateOrderBody,
  updateOutletBody,
  updateTableBody,
  updateTableReservationBody,
  voidBody,
} from './schemas.js';
import { chargeToRoom, orderReceipt, payOrder, voidOrder } from './settlement.js';
import {
  availability,
  createTableReservation,
  listTableReservations,
  setReservationStatus,
  updateTableReservation,
} from './table-reservations.js';

const feature = requireFeature('restaurant');
const tags = ['restaurant'];
const read = can('restaurant.orders.read');
const orders = {
  create: can('restaurant.orders.create'),
  update: can('restaurant.orders.update'),
};

export const restaurantRouter = createModuleRouter()
  // ───────────── outlets ─────────────
  .route({
    method: 'get',
    path: '/outlets',
    tags,
    summary: 'Outlets (restaurant, bar, room service) with hours, department and kitchen config',
    middleware: [can('restaurant.orders.read', { property: propertyFromRequest }), feature],
    request: { query: listOutletsQuery },
    handler: (req) => withRCtx(req, (ctx) => listOutlets(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/outlets',
    tags,
    summary: 'Create an outlet',
    middleware: [can('restaurant.outlets.manage', { property: propertyFromRequest }), feature],
    request: { body: createOutletBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createOutlet(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/outlets/:id',
    tags,
    summary: 'Update an outlet (hours, department, kitchen stations, reservation rules)',
    middleware: [can('restaurant.outlets.manage'), feature],
    request: { params: idParams, body: updateOutletBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateOutlet(ctx, req.valid.params.id, req.valid.body)),
  })
  // ───────────── tables and floor ─────────────
  .route({
    method: 'get',
    path: '/outlets/:id/tables',
    tags,
    summary: 'Tables of an outlet',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => listTables(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/outlets/:id/tables',
    tags,
    summary: 'Add a table',
    middleware: [can('restaurant.tables.manage'), feature],
    request: { params: idParams, body: createTableBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createTable(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'put',
    path: '/outlets/:id/layout',
    tags,
    summary: 'Save the floor plan (positions, zones, shapes) in one call',
    middleware: [can('restaurant.tables.manage'), feature],
    request: { params: idParams, body: layoutBody },
    handler: (req) => withRCtx(req, (ctx) => saveLayout(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/outlets/:id/tables/:tableId',
    tags,
    summary: 'Edit a table',
    middleware: [can('restaurant.tables.manage'), feature],
    request: { params: tableParams, body: updateTableBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        updateTable(ctx, req.valid.params.id, req.valid.params.tableId, req.valid.body),
      ),
  })
  .route({
    method: 'delete',
    path: '/outlets/:id/tables/:tableId',
    tags,
    summary: 'Remove a table (kept when it has history)',
    middleware: [can('restaurant.tables.manage'), feature],
    request: { params: tableParams },
    handler: (req) =>
      withRCtx(req, (ctx) => deleteTable(ctx, req.valid.params.id, req.valid.params.tableId)),
  })
  .route({
    method: 'get',
    path: '/outlets/:id/floor',
    tags,
    summary: 'Service view: tables with free / occupied / reserved / bill requested',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => floorView(ctx, req.valid.params.id)),
  })
  // ───────────── menu ─────────────
  .route({
    method: 'get',
    path: '/outlets/:id/menu',
    tags,
    summary: 'Menu: categories, items (allergens, modifiers, availability) and specials of the day',
    middleware: [read, feature],
    request: { params: idParams, query: menuQuery },
    handler: (req) => withRCtx(req, (ctx) => getMenu(ctx, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/outlets/:id/menu/categories',
    tags,
    summary: 'Add a menu category',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: idParams, body: categoryBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => createCategory(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/outlets/:id/menu/categories/:categoryId',
    tags,
    summary: 'Edit a menu category',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: categoryParams, body: categoryPatch },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        updateCategory(ctx, req.valid.params.id, req.valid.params.categoryId, req.valid.body),
      ),
  })
  .route({
    method: 'delete',
    path: '/outlets/:id/menu/categories/:categoryId',
    tags,
    summary: 'Remove a menu category',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: categoryParams },
    handler: (req) =>
      withRCtx(req, (ctx) => deleteCategory(ctx, req.valid.params.id, req.valid.params.categoryId)),
  })
  .route({
    method: 'post',
    path: '/outlets/:id/menu/items',
    tags,
    summary: 'Add a menu item (XOF price, VAT, allergens, dietary tags, modifiers)',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: idParams, body: createItemBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createItem(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/outlets/:id/menu/items/:itemId',
    tags,
    summary: 'Edit a menu item',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: itemParams, body: updateItemBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        updateItem(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'put',
    path: '/outlets/:id/menu/items/:itemId/availability',
    tags,
    summary: 'Manual sold-out switch',
    middleware: [orders.update, feature],
    request: { params: itemParams, body: availabilityBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        setAvailability(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'delete',
    path: '/outlets/:id/menu/items/:itemId',
    tags,
    summary: 'Remove a menu item (kept in past orders)',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: itemParams },
    handler: (req) =>
      withRCtx(req, (ctx) => deleteItem(ctx, req.valid.params.id, req.valid.params.itemId)),
  })
  .route({
    method: 'post',
    path: '/outlets/:id/menu/specials',
    tags,
    summary: 'Daily special (dated price override)',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: idParams, body: specialBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => createSpecial(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/outlets/:id/menu/specials/:specialId',
    tags,
    summary: 'Remove a daily special',
    middleware: [can('restaurant.menu.manage'), feature],
    request: { params: specialParams },
    handler: (req) =>
      withRCtx(req, (ctx) => deleteSpecial(ctx, req.valid.params.id, req.valid.params.specialId)),
  })
  // ───────────── kitchen ─────────────
  .route({
    method: 'get',
    path: '/kitchen',
    tags,
    summary: 'Kitchen screen: lines sent and not yet served, by order, per station',
    middleware: [read, feature],
    request: { query: kitchenQuery },
    handler: (req) => withRCtx(req, (ctx) => kitchenBoard(ctx, req.valid.query)),
  })
  // ───────────── orders ─────────────
  .route({
    method: 'get',
    path: '/orders',
    tags,
    summary: 'Orders (filters: outlet, status, table, room, business date)',
    middleware: [can('restaurant.orders.read', { property: propertyFromRequest }), feature],
    request: { query: listOrdersQuery },
    handler: (req) => withRCtx(req, (ctx) => listOrders(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/orders',
    tags,
    summary: 'Open an order (table, room service or takeaway)',
    middleware: [orders.create, feature],
    request: { body: createOrderBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createOrder(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/orders/:id',
    tags,
    summary: 'Order with lines, allergy alerts and adjustments',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getOrder(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/orders/:id',
    tags,
    summary: 'Edit an open order (covers, notes, guest, waiter)',
    middleware: [orders.update, feature],
    request: { params: idParams, body: updateOrderBody },
    handler: (req) => withRCtx(req, (ctx) => updateOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/items',
    tags,
    summary: 'Add lines (EX-44: allergy conflict unless acknowledgeAllergies)',
    middleware: [orders.update, feature],
    request: { params: idParams, body: addItemsBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => addItems(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/orders/:id/items/:itemId',
    tags,
    summary: 'Change a line (quantity, note)',
    middleware: [orders.update, feature],
    request: { params: orderItemParams, body: updateItemLineBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        updateLine(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/items/:itemId/void',
    tags,
    summary: 'Cancel a line (reason; pos.void once it was sent to the kitchen)',
    middleware: [orders.update, feature],
    request: { params: orderItemParams, body: voidBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        voidLine(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/items/:itemId/status',
    tags,
    summary: 'Kitchen progress of a line (preparing, ready, served)',
    middleware: [orders.update, feature],
    request: { params: orderItemParams, body: itemStatusBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        setItemStatus(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/items/:itemId/comp',
    tags,
    summary: 'Offer a line (restaurant.comps.apply, reason)',
    middleware: [can('restaurant.comps.apply'), feature],
    request: { params: orderItemParams, body: compBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        applyComp(ctx, req.valid.params.id, req.valid.params.itemId, req.valid.body),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/send',
    tags,
    summary: 'Send pending lines to the kitchen (one ticket per station)',
    middleware: [orders.update, feature],
    request: { params: idParams, body: sendBody },
    handler: (req) =>
      withRCtx(req, (ctx) => sendToKitchen(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/serve',
    tags,
    summary: 'Mark every line served',
    middleware: [orders.update, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => serveAll(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/orders/:id/ticket',
    tags,
    summary: 'Kitchen ticket (80 mm, plain text), optionally for one station',
    middleware: [read, feature],
    request: { params: idParams, query: ticketQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => orderTicket(ctx, req.valid.params.id, req.valid.query.station)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/bill',
    tags,
    summary: 'The guest asks for the bill',
    middleware: [orders.update, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => requestBill(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/transfer',
    tags,
    summary: 'Move the order to another table',
    middleware: [orders.update, feature],
    request: { params: idParams, body: transferBody },
    handler: (req) =>
      withRCtx(req, (ctx) => transferOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/split',
    tags,
    summary: 'Split the bill: move lines to a new order',
    middleware: [orders.update, feature],
    request: { params: idParams, body: splitBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => splitOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/discount',
    tags,
    summary: 'Discount on a line or the order (restaurant.discounts.apply, reason)',
    middleware: [can('restaurant.discounts.apply'), feature],
    request: { params: idParams, body: discountBody },
    handler: (req) =>
      withRCtx(req, (ctx) => applyDiscount(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/orders/:id/room-charge',
    tags,
    summary: 'Charge the order to the room folio of an in-house stay (idempotent)',
    middleware: [can('folio.charge_room'), feature],
    request: { params: idParams, body: roomChargeBody },
    handler: (req, res) =>
      withIdempotency(req, res, `restaurant.room-charge:${req.valid.params.id}`, 200, () =>
        withRCtx(req, (ctx) => chargeToRoom(ctx, req.valid.params.id, req.valid.body)),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/pay',
    tags,
    summary: 'Immediate payment through the cashier (all modes, loyalty points included)',
    middleware: [can('pos.pay'), feature],
    request: { params: idParams, body: payBody },
    handler: (req, res) =>
      withIdempotency(req, res, `restaurant.pay:${req.valid.params.id}`, 200, () =>
        withRCtx(req, (ctx) => payOrder(ctx, req.valid.params.id, req.valid.body)),
      ),
  })
  .route({
    method: 'post',
    path: '/orders/:id/void',
    tags,
    summary: 'Cancel an order, settled or not (pos.void, reason, traced reversal)',
    middleware: [can('pos.void'), feature],
    request: { params: idParams, body: voidBody },
    handler: (req) => withRCtx(req, (ctx) => voidOrder(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/orders/:id/receipt',
    tags,
    summary: 'Receipt of a settled order (PDF link)',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => orderReceipt(ctx, req.valid.params.id)),
  })
  // ───────────── table reservations ─────────────
  .route({
    method: 'get',
    path: '/table-reservations',
    tags,
    summary: 'Table reservations of a day',
    middleware: [read, feature],
    request: { query: listTableReservationsQuery },
    handler: (req) => withRCtx(req, (ctx) => listTableReservations(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/table-reservations/availability',
    tags,
    summary: 'Slots of a day with the covers left (residents and public)',
    middleware: [read, feature],
    request: { query: availabilityQuery },
    handler: (req) => withRCtx(req, (ctx) => availability(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/table-reservations',
    tags,
    summary: 'Book a table (slot, capacity, resident priority)',
    middleware: [can('restaurant.reservations.manage'), feature],
    request: { body: tableReservationBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createTableReservation(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/table-reservations/:id',
    tags,
    summary: 'Change a booking',
    middleware: [can('restaurant.reservations.manage'), feature],
    request: { params: idParams, body: updateTableReservationBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateTableReservation(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/table-reservations/:id/status',
    tags,
    summary: 'Seat, complete, cancel or mark a no-show',
    middleware: [can('restaurant.reservations.manage'), feature],
    request: { params: idParams, body: reservationStatusBody },
    handler: (req) =>
      withRCtx(req, (ctx) => setReservationStatus(ctx, req.valid.params.id, req.valid.body)),
  })
  // ───────────── reports ─────────────
  .route({
    method: 'get',
    path: '/reports/sales',
    tags,
    summary: 'Sales by outlet, category, waiter and payment mode, by business date',
    middleware: [can('restaurant.reports.read', { property: propertyFromRequest }), feature],
    request: { query: salesQuery },
    handler: (req) => withRCtx(req, (ctx) => salesReport(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/adjustments',
    tags,
    summary: 'Discounts, offered items and cancellations with reasons and authors (OP-54)',
    middleware: [can('restaurant.reports.read', { property: propertyFromRequest }), feature],
    request: { query: salesQuery },
    handler: (req) => withRCtx(req, (ctx) => adjustmentsReport(ctx, req.valid.query)),
  });
