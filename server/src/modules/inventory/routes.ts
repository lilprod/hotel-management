import { createModuleRouter } from '../../core/router.js';
import { canAny, requireFeature } from '../../http/helpers.js';
import { withRCtx } from '../reservations/context.js';
import {
  alerts,
  categories,
  createItem,
  createWarehouse,
  getItem,
  listItems,
  listLevels,
  listWarehouses,
  updateItem,
  updateLevel,
  updateWarehouse,
} from './catalog.js';
import {
  cancelCount,
  createCount,
  getCount,
  listCounts as listInventoryCounts,
  saveCountLines,
  validateCount,
} from './counts.js';
import {
  createTemplate,
  deleteTemplate,
  listCounts as listMinibarCounts,
  listTemplates,
  minibarRooms,
  postCount,
  recordCount,
  updateTemplate,
} from './minibar.js';
import {
  adjust,
  consumables,
  consume,
  entry,
  exit,
  listMovements,
  loss,
  reverse,
  transfer,
} from './movements.js';
import {
  cancelPo,
  closePo,
  createPo,
  createSupplier,
  getPo,
  listPos,
  listSuppliers,
  poPdf,
  receivePo,
  sendPo,
  updatePo,
  updateSupplier,
} from './purchasing.js';
import { createRecipe, deleteRecipe, getRecipe, listRecipes, updateRecipe } from './recipes.js';
import { dismissSuggestion, listSuggestions, runSuggestions, suggestionsToPo } from './reorder.js';
import {
  consumptionReport,
  foodCostReport,
  lossesReport,
  movementsReport,
  valuation,
} from './reports.js';
import {
  adjustBody,
  alertsQuery,
  cancelPoBody,
  consumablesQuery,
  consumeBody,
  countLinesBody,
  createCountBody,
  createItemBody,
  createPoBody,
  createWarehouseBody,
  entryBody,
  exitBody,
  foodCostQuery,
  idParams,
  levelParams,
  listCountsQuery,
  listItemsQuery,
  listLevelsQuery,
  listMovementsQuery,
  listPoQuery,
  listRecipesQuery,
  listSuggestionsQuery,
  listSuppliersQuery,
  listWarehousesQuery,
  lossBody,
  minibarCountBody,
  minibarCountsQuery,
  minibarRoomsQuery,
  periodQuery,
  receiveBody,
  recipeBody,
  reverseBody,
  runSuggestionsBody,
  suggestionsToPoBody,
  supplierBody,
  templateBody,
  templatesQuery,
  transferBody,
  updateItemBody,
  updateLevelBody,
  updatePoBody,
  updateRecipeBody,
  updateSupplierBody,
  updateTemplateBody,
  updateWarehouseBody,
  valuationQuery,
} from './schemas.js';

const feature = requireFeature('inventory');
const tags = ['inventory'];
// `inventory.manage` covers every narrower action; the others are granted to specific roles.
const read = canAny(['inventory.read', 'inventory.manage']);
const manage = canAny(['inventory.manage']);
const consume_ = canAny(['inventory.consume', 'inventory.manage']);
const adjust_ = canAny(['inventory.adjust', 'inventory.manage']);
const po = canAny(['inventory.purchase_orders.manage', 'inventory.manage']);

export const inventoryRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/items',
    tags,
    summary: 'Items with on-hand quantity and value',
    middleware: [read, feature],
    request: { query: listItemsQuery },
    handler: (req) => withRCtx(req, (ctx) => listItems(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/items/categories',
    tags,
    summary: 'Item categories',
    middleware: [read, feature],
    handler: (req) => withRCtx(req, (ctx) => categories(ctx)),
  })
  .route({
    method: 'post',
    path: '/items',
    tags,
    summary: 'Create an item (units, thresholds, opening cost)',
    middleware: [manage, feature],
    request: { body: createItemBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createItem(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/items/:id',
    tags,
    summary: 'Item with its levels',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getItem(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/items/:id',
    tags,
    summary: 'Edit an item',
    middleware: [manage, feature],
    request: { params: idParams, body: updateItemBody },
    handler: (req) => withRCtx(req, (ctx) => updateItem(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/warehouses',
    tags,
    summary: 'Stores of a property',
    middleware: [read, feature],
    request: { query: listWarehousesQuery },
    handler: (req) => withRCtx(req, (ctx) => listWarehouses(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/warehouses',
    tags,
    summary: 'Create a store',
    middleware: [manage, feature],
    request: { body: createWarehouseBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createWarehouse(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/warehouses/:id',
    tags,
    summary: 'Edit a store',
    middleware: [manage, feature],
    request: { params: idParams, body: updateWarehouseBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateWarehouse(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/levels',
    tags,
    summary: 'Stock levels per store and item',
    middleware: [read, feature],
    request: { query: listLevelsQuery },
    handler: (req) => withRCtx(req, (ctx) => listLevels(ctx, req.valid.query)),
  })
  .route({
    method: 'patch',
    path: '/levels/:itemId/:warehouseId',
    tags,
    summary: 'Set the minimum / reorder quantity of a level',
    middleware: [manage, feature],
    request: { params: levelParams, body: updateLevelBody },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        updateLevel(ctx, req.valid.params.itemId, req.valid.params.warehouseId, req.valid.body),
      ),
  })
  .route({
    method: 'get',
    path: '/alerts',
    tags,
    summary: 'Items at or under their minimum',
    middleware: [read, feature],
    request: { query: alertsQuery },
    handler: (req) => withRCtx(req, (ctx) => alerts(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/movements',
    tags,
    summary: 'Immutable movement journal',
    middleware: [read, feature],
    request: { query: listMovementsQuery },
    handler: (req) => withRCtx(req, (ctx) => listMovements(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/movements/entry',
    tags,
    summary: 'Stock entry (feeds the weighted average cost)',
    middleware: [manage, feature],
    request: { body: entryBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => entry(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/exit',
    tags,
    summary: 'Manual outflow',
    middleware: [manage, feature],
    request: { body: exitBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => exit(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/loss',
    tags,
    summary: 'Declare a loss (breakage, expiry, theft)',
    middleware: [manage, feature],
    request: { body: lossBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => loss(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/consume',
    tags,
    summary: 'Consumption of items by a department (housekeeping amenities)',
    middleware: [consume_, feature],
    request: { body: consumeBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => consume(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/transfer',
    tags,
    summary: 'Transfer between two stores',
    middleware: [manage, feature],
    request: { body: transferBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => transfer(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/adjust',
    tags,
    summary: 'Bring a level to the counted quantity',
    middleware: [adjust_, feature],
    request: { body: adjustBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => adjust(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/movements/:id/reverse',
    tags,
    summary: 'Cancel a movement by counter-entry',
    middleware: [adjust_, feature],
    request: { params: idParams, body: reverseBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => reverse(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/consumables',
    tags,
    summary: 'Mobile view: items available in the housekeeping / maintenance stores',
    middleware: [consume_, feature],
    request: { query: consumablesQuery },
    handler: (req) => withRCtx(req, (ctx) => consumables(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/recipes',
    tags,
    summary: 'Technical sheets',
    middleware: [read, feature],
    request: { query: listRecipesQuery },
    handler: (req) => withRCtx(req, (ctx) => listRecipes(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/recipes/:id',
    tags,
    summary: 'Technical sheet with cost',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getRecipe(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/recipes',
    tags,
    summary: 'Create a technical sheet',
    middleware: [manage, feature],
    request: { body: recipeBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createRecipe(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/recipes/:id',
    tags,
    summary: 'Edit a technical sheet',
    middleware: [manage, feature],
    request: { params: idParams, body: updateRecipeBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateRecipe(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/recipes/:id',
    tags,
    summary: 'Delete a technical sheet (dishes are unlinked)',
    middleware: [manage, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => deleteRecipe(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/suppliers',
    tags,
    summary: 'Suppliers',
    middleware: [read, feature],
    request: { query: listSuppliersQuery },
    handler: (req) => withRCtx(req, (ctx) => listSuppliers(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/suppliers',
    tags,
    summary: 'Create a supplier',
    middleware: [po, feature],
    request: { body: supplierBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createSupplier(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/suppliers/:id',
    tags,
    summary: 'Edit a supplier',
    middleware: [po, feature],
    request: { params: idParams, body: updateSupplierBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateSupplier(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/purchase-orders',
    tags,
    summary: 'Purchase orders',
    middleware: [read, feature],
    request: { query: listPoQuery },
    handler: (req) => withRCtx(req, (ctx) => listPos(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/purchase-orders',
    tags,
    summary: 'Create a draft purchase order',
    middleware: [po, feature],
    request: { body: createPoBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createPo(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/purchase-orders/:id',
    tags,
    summary: 'Purchase order with lines and receipts',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getPo(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/purchase-orders/:id',
    tags,
    summary: 'Edit a draft purchase order',
    middleware: [po, feature],
    request: { params: idParams, body: updatePoBody },
    handler: (req) => withRCtx(req, (ctx) => updatePo(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/purchase-orders/:id/send',
    tags,
    summary: 'Send the order (assigns the gap-free number)',
    middleware: [po, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => sendPo(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/purchase-orders/:id/receive',
    tags,
    summary: 'Receive (partially) the order: creates the stock entries',
    middleware: [po, feature],
    request: { params: idParams, body: receiveBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => receivePo(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/purchase-orders/:id/close',
    tags,
    summary: 'Close a partially received order',
    middleware: [po, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => closePo(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/purchase-orders/:id/cancel',
    tags,
    summary: 'Cancel an order not yet received',
    middleware: [po, feature],
    request: { params: idParams, body: cancelPoBody },
    handler: (req) => withRCtx(req, (ctx) => cancelPo(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/purchase-orders/:id/pdf',
    tags,
    summary: 'Purchase order PDF with the tenant branding',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => poPdf(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/suggestions',
    tags,
    summary: 'Reorder suggestions',
    middleware: [read, feature],
    request: { query: listSuggestionsQuery },
    handler: (req) => withRCtx(req, (ctx) => listSuggestions(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/suggestions/run',
    tags,
    summary: 'Recompute the suggestions now',
    middleware: [po, feature],
    request: { body: runSuggestionsBody },
    handler: (req) => withRCtx(req, (ctx) => runSuggestions(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/suggestions/purchase-order',
    tags,
    summary: 'Draft purchase order(s) from suggestions',
    middleware: [po, feature],
    request: { body: suggestionsToPoBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => suggestionsToPo(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/suggestions/:id/dismiss',
    tags,
    summary: 'Dismiss a suggestion',
    middleware: [po, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => dismissSuggestion(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/counts',
    tags,
    summary: 'Physical inventories',
    middleware: [read, feature],
    request: { query: listCountsQuery },
    handler: (req) => withRCtx(req, (ctx) => listInventoryCounts(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/counts',
    tags,
    summary: 'Open an inventory session on a store',
    middleware: [adjust_, feature],
    request: { body: createCountBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createCount(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/counts/:id',
    tags,
    summary: 'Inventory session with valued variances',
    middleware: [read, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => getCount(ctx, req.valid.params.id)),
  })
  .route({
    method: 'put',
    path: '/counts/:id/lines',
    tags,
    summary: 'Enter counted quantities',
    middleware: [adjust_, feature],
    request: { params: idParams, body: countLinesBody },
    handler: (req) =>
      withRCtx(req, (ctx) => saveCountLines(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/counts/:id/validate',
    tags,
    summary: 'Validate: adjustments for the variances',
    middleware: [adjust_, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => validateCount(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/counts/:id/cancel',
    tags,
    summary: 'Cancel an inventory session',
    middleware: [adjust_, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => cancelCount(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/minibar/templates',
    tags,
    summary: 'Standard minibar compositions',
    middleware: [read, feature],
    request: { query: templatesQuery },
    handler: (req) => withRCtx(req, (ctx) => listTemplates(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/minibar/templates',
    tags,
    summary: 'Create a composition (per room type)',
    middleware: [manage, feature],
    request: { body: templateBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createTemplate(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/minibar/templates/:id',
    tags,
    summary: 'Edit a composition',
    middleware: [manage, feature],
    request: { params: idParams, body: updateTemplateBody },
    handler: (req) =>
      withRCtx(req, (ctx) => updateTemplate(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/minibar/templates/:id',
    tags,
    summary: 'Delete a composition without counts',
    middleware: [manage, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => deleteTemplate(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/minibar/rooms',
    tags,
    summary: 'Mobile view: rooms to count with their composition and guest in house',
    middleware: [consume_, feature],
    request: { query: minibarRoomsQuery },
    handler: (req) => withRCtx(req, (ctx) => minibarRooms(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/minibar/counts',
    tags,
    summary: 'Minibar counts',
    middleware: [consume_, feature],
    request: { query: minibarCountsQuery },
    handler: (req) => withRCtx(req, (ctx) => listMinibarCounts(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/minibar/counts',
    tags,
    summary: 'Count a room minibar: folio re-invoicing and stock outflow',
    middleware: [consume_, feature],
    request: { body: minibarCountBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => recordCount(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/minibar/counts/:id/post',
    tags,
    summary: 'Replay the posting of a count (idempotent)',
    middleware: [consume_, feature],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => postCount(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/reports/valuation',
    tags,
    summary: 'Stock value per store',
    middleware: [read, feature],
    request: { query: valuationQuery },
    handler: (req) => withRCtx(req, (ctx) => valuation(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/movements',
    tags,
    summary: 'Movements of a period',
    middleware: [read, feature],
    request: { query: periodQuery },
    handler: (req) => withRCtx(req, (ctx) => movementsReport(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/consumption',
    tags,
    summary: 'Consumption per department',
    middleware: [read, feature],
    request: { query: periodQuery },
    handler: (req) => withRCtx(req, (ctx) => consumptionReport(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/losses',
    tags,
    summary: 'Losses of a period',
    middleware: [read, feature],
    request: { query: periodQuery },
    handler: (req) => withRCtx(req, (ctx) => lossesReport(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports/food-cost',
    tags,
    summary: 'Restaurant food cost: recipe cost against price',
    middleware: [read, feature],
    request: { query: foodCostQuery },
    handler: (req) => withRCtx(req, (ctx) => foodCostReport(ctx, req.valid.query)),
  });
