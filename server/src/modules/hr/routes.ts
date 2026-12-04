import { z } from 'zod';
import { createModuleRouter } from '../../core/router.js';
import { can, canAny, requireFeature } from '../../http/helpers.js';
import { upload } from '../../lib/upload.js';
import { withRCtx } from '../reservations/context.js';
import { invalid } from '../property/common.js';
import { requireMyEmployee, SHIFTS_FEATURE, TIMECLOCK_FEATURE } from './common.js';
import * as employees from './employees.js';
import * as leaves from './leaves.js';
import { staffPerformance } from './performance.js';
import * as planning from './planning.js';
import {
  balanceBody,
  balancesQuery,
  copyWeekBody,
  correctBody,
  documentBody,
  documentParams,
  employeeBody,
  employeeUpdate,
  entriesQuery,
  idParams,
  kioskPunchBody,
  leaveBody,
  leaveDecisionBody,
  leaveTypeBody,
  leaveTypeParams,
  leaveTypeUpdate,
  listEmployeesQuery,
  listLeavesQuery,
  listTemplatesQuery,
  manualEntryBody,
  mineQuery,
  performanceQuery,
  pinBody,
  publishBody,
  scheduleQuery,
  shiftBody,
  shiftTemplateBody,
  shiftTemplateUpdate,
  shiftUpdate,
  timesheetQuery,
} from './schemas.js';
import * as clock from './timeclock.js';

const shifts = requireFeature(SHIFTS_FEATURE);
const timeclock = requireFeature(TIMECLOCK_FEATURE);
const docUpload = upload({ mimeTypes: employees.DOCUMENT_MIME_TYPES, maxBytes: 5_000_000 });
const none = z.object({}).optional();
/** UTF-8 byte order mark: spreadsheets open accented names correctly. */
const BOM = String.fromCharCode(0xfeff);

/** Staff & HR (OP-40 to OP-43, OP-45) on the staff surface `/api/v1/t/hr`. */
export const hrRouter = createModuleRouter()
  // ── self service ──
  .route({
    method: 'get',
    path: '/me',
    summary: 'The employee file linked to my account (null when none), with today status',
    middleware: [can('hr.self')],
    handler: (req) =>
      withRCtx(req, async (ctx) => {
        const e = await requireMyEmployee(ctx).catch(() => null);
        return { employee: e ? employees.toEmployee(ctx, e, { sensitive: false }) : null };
      }),
  })
  .route({
    method: 'get',
    path: '/departments',
    summary: 'Departments of my properties (pick list)',
    middleware: [canAny(['hr.self', 'hr.read'])],
    handler: (req) => withRCtx(req, (ctx) => employees.listDepartments(ctx)),
  })
  // ── employees (OP-40) ──
  .route({
    method: 'get',
    path: '/employees',
    summary: 'Employees (filters: department, property, search, active, linked to an account)',
    middleware: [can('hr.read')],
    request: { query: listEmployeesQuery },
    handler: (req) => withRCtx(req, (ctx) => employees.listEmployees(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/employees',
    summary: 'Create an employee file (salary and ID number need hr.sensitive.read)',
    middleware: [can('hr.manage')],
    request: { body: employeeBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => employees.createEmployee(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/employees/:id',
    summary: 'Employee file; the sensitive block needs hr.sensitive.read (audited)',
    middleware: [can('hr.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => employees.getEmployee(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/employees/:id',
    summary: 'Update an employee file',
    middleware: [can('hr.manage')],
    request: { params: idParams, body: employeeUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => employees.updateEmployee(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/employees/:id',
    summary: 'Deactivate an employee (logical deletion; future shifts are removed)',
    middleware: [can('hr.manage')],
    request: { params: idParams },
    handler: (req) =>
      withRCtx(req, (ctx) => employees.deactivateEmployee(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/employees/:id/reactivate',
    summary: 'Reactivate a deactivated employee',
    middleware: [can('hr.manage')],
    request: { params: idParams },
    handler: (req) =>
      withRCtx(req, (ctx) => employees.reactivateEmployee(ctx, req.valid.params.id)),
  })
  .route({
    method: 'put',
    path: '/employees/:id/pin',
    summary: 'Set the timeclock PIN (hashed; the PIN is never readable again)',
    middleware: [can('hr.manage')],
    request: { params: idParams, body: pinBody },
    handler: (req) =>
      withRCtx(req, (ctx) => employees.setPin(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/employees/:id/pin',
    summary: 'Remove the timeclock PIN',
    middleware: [can('hr.manage')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => employees.clearPin(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/employees/:id/pin/unlock',
    summary: 'Lift a PIN lock',
    middleware: [can('hr.manage')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => employees.unlockPin(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/employees/:id/documents',
    summary: 'Documents of the file (contract, ID copy…)',
    middleware: [can('hr.sensitive.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => employees.listDocuments(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/employees/:id/documents',
    summary: 'Upload a document (multipart field `file`: pdf, jpeg, png, webp ≤ 5 MB)',
    middleware: [can('hr.sensitive.read'), docUpload],
    request: { params: idParams, body: documentBody },
    status: 201,
    handler: (req) => {
      const file = req.file;
      if (!file) throw invalid('file', 'A file is required', 'required');
      return withRCtx(req, (ctx) =>
        employees.addDocument(ctx, req.valid.params.id, file, req.valid.body),
      );
    },
  })
  .route({
    method: 'get',
    path: '/employees/:id/documents/:docId/url',
    summary: 'Signed download URL (5 minutes) of a document; audited',
    middleware: [can('hr.sensitive.read')],
    request: { params: documentParams },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        employees.documentUrl(ctx, req.valid.params.id, req.valid.params.docId),
      ),
  })
  .route({
    method: 'delete',
    path: '/employees/:id/documents/:docId',
    summary: 'Remove a document',
    middleware: [can('hr.sensitive.read')],
    request: { params: documentParams },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        employees.deleteDocument(ctx, req.valid.params.id, req.valid.params.docId),
      ),
  })
  // ── shift planning (OP-41) ──
  .route({
    method: 'get',
    path: '/shift-templates',
    summary: 'Shift models of a department',
    middleware: [can('hr.read'), shifts],
    request: { query: listTemplatesQuery },
    handler: (req) => withRCtx(req, (ctx) => planning.listTemplates(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/shift-templates',
    summary: 'Create a shift model (hours, break, colour)',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { body: shiftTemplateBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => planning.createTemplate(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/shift-templates/:id',
    summary: 'Update a shift model',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { params: idParams, body: shiftTemplateUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => planning.updateTemplate(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/shift-templates/:id',
    summary: 'Deactivate a shift model',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => planning.deactivateTemplate(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/schedule',
    summary: 'Planning of a department over a period: employees, shifts, leaves, planned hours',
    middleware: [can('hr.read'), shifts],
    request: { query: scheduleQuery },
    handler: (req) => withRCtx(req, (ctx) => planning.getSchedule(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/schedule/shifts',
    summary: 'Plan a shift (409 SCHEDULE_CONFLICT: double shift, leave, minimal rest)',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { body: shiftBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => planning.createShift(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/schedule/shifts/:id',
    summary: 'Move or edit a shift (employee, day, hours); the employee is notified once published',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { params: idParams, body: shiftUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => planning.updateShift(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/schedule/shifts/:id',
    summary: 'Remove a shift',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => planning.deleteShift(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/schedule/copy-week',
    summary: 'Copy a week of a department to another (drafts; conflicting shifts are skipped)',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { body: copyWeekBody },
    handler: (req) => withRCtx(req, (ctx) => planning.copyWeek(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/schedule/publish',
    summary: 'Publish the draft shifts of a period; the employees are notified',
    middleware: [can('hr.schedules.manage'), shifts],
    request: { body: publishBody },
    handler: (req) => withRCtx(req, (ctx) => planning.publishSchedule(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/me/schedule',
    summary: 'My published shifts and leaves',
    middleware: [can('hr.self'), shifts],
    request: { query: mineQuery },
    handler: (req) =>
      withRCtx(req, async (ctx) =>
        planning.myPlanning(
          ctx,
          await requireMyEmployee(ctx),
          req.valid.query.from,
          req.valid.query.days,
        ),
      ),
  })
  // ── timeclock (OP-42) ──
  .route({
    method: 'get',
    path: '/me/clock',
    summary: 'My clock state: open entry, shifts of the day, last entries',
    middleware: [can('hr.self'), timeclock],
    handler: (req) =>
      withRCtx(req, async (ctx) => clock.myClock(ctx, await requireMyEmployee(ctx))),
  })
  .route({
    method: 'post',
    path: '/me/clock-in',
    summary: 'Clock in (my own account)',
    middleware: [can('hr.self'), timeclock],
    request: { body: none },
    status: 201,
    handler: (req) =>
      withRCtx(req, async (ctx) => clock.clockIn(ctx, await requireMyEmployee(ctx), 'WEB')),
  })
  .route({
    method: 'post',
    path: '/me/clock-out',
    summary: 'Clock out (my own account)',
    middleware: [can('hr.self'), timeclock],
    request: { body: none },
    handler: (req) =>
      withRCtx(req, async (ctx) => clock.clockOut(ctx, await requireMyEmployee(ctx))),
  })
  .route({
    method: 'get',
    path: '/kiosk/roster',
    summary: 'Employees the shared tablet can punch for',
    middleware: [can('hr.timeclock.kiosk'), timeclock],
    handler: (req) => withRCtx(req, (ctx) => clock.kioskRoster(ctx)),
  })
  .route({
    method: 'post',
    path: '/kiosk/punch',
    summary: 'PIN punch on the shared tablet: clocks in, or out when already in (423 when locked)',
    middleware: [can('hr.timeclock.kiosk'), timeclock],
    request: { body: kioskPunchBody },
    handler: (req) => withRCtx(req, (ctx) => clock.kioskPunch(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/timeclock/entries',
    summary: 'Time entries of a period (anomalies, delays, overtime)',
    middleware: [can('hr.timeclock.read'), timeclock],
    request: { query: entriesQuery },
    handler: (req) => withRCtx(req, (ctx) => clock.listEntries(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/timeclock/timesheet',
    summary: 'Timesheet of a period: planned vs clocked hours per employee',
    middleware: [can('hr.timeclock.read'), timeclock],
    request: { query: timesheetQuery },
    handler: (req) => withRCtx(req, (ctx) => clock.timesheet(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/timeclock/timesheet.csv',
    summary: 'Timesheet export (CSV, local times, minutes) for payroll',
    middleware: [can('hr.timeclock.read'), timeclock],
    request: { query: timesheetQuery },
    handler: (req, res) =>
      withRCtx(req, async (ctx) => {
        const csv = await clock.timesheetCsv(ctx, req.valid.query);
        res
          .status(200)
          .type('text/csv; charset=utf-8')
          .setHeader(
            'Content-Disposition',
            `attachment; filename="timesheet-${req.valid.query.from}-${req.valid.query.to}.csv"`,
          )
          .send(`${BOM}${csv}`);
      }),
  })
  .route({
    method: 'post',
    path: '/timeclock/entries',
    summary: 'Record a forgotten punch (hr.timeclock.edit, reason required, audited)',
    middleware: [can('hr.timeclock.edit'), timeclock],
    request: { body: manualEntryBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => clock.addManualEntry(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/timeclock/entries/:id',
    summary: 'Correct an entry (hr.timeclock.edit, reason required; the original is kept)',
    middleware: [can('hr.timeclock.edit'), timeclock],
    request: { params: idParams, body: correctBody },
    handler: (req) =>
      withRCtx(req, (ctx) => clock.correctEntry(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/timeclock/entries/:id/history',
    summary: 'Corrections of an entry (before / after / reason / who)',
    middleware: [can('hr.timeclock.read'), timeclock],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => clock.entryHistory(ctx, req.valid.params.id)),
  })
  // ── leaves and absences (OP-45) ──
  .route({
    method: 'get',
    path: '/leave-types',
    summary: 'Leave and absence types',
    middleware: [canAny(['hr.self', 'hr.read']), shifts],
    handler: (req) => withRCtx(req, (ctx) => leaves.listLeaveTypes(ctx)),
  })
  .route({
    method: 'post',
    path: '/leave-types',
    summary: 'Create a leave type (code, names FR/EN, paid, yearly allowance)',
    middleware: [can('hr.leaves.manage'), shifts],
    request: { body: leaveTypeBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => leaves.createLeaveType(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/leave-types/:code',
    summary: 'Update a leave type',
    middleware: [can('hr.leaves.manage'), shifts],
    request: { params: leaveTypeParams, body: leaveTypeUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => leaves.updateLeaveType(ctx, req.valid.params.code, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/leaves',
    summary: 'Leaves: all of the scope for managers, else my own',
    middleware: [canAny(['hr.read', 'hr.leaves.manage', 'hr.self']), shifts],
    request: { query: listLeavesQuery },
    handler: (req) => withRCtx(req, (ctx) => leaves.listLeaves(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/leaves',
    summary: 'Request a leave (managers can record one for somebody, already approved)',
    middleware: [canAny(['hr.self', 'hr.leaves.manage']), shifts],
    request: { body: leaveBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => leaves.createLeave(ctx, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/leaves/:id/approve',
    summary:
      'Approve (409 PLANNING_CONFLICT unless the planned shifts are removed, balance checked)',
    middleware: [can('hr.leaves.manage'), shifts],
    request: { params: idParams, body: leaveDecisionBody },
    handler: (req) =>
      withRCtx(req, (ctx) => leaves.approveLeave(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/leaves/:id/reject',
    summary: 'Reject a leave request',
    middleware: [can('hr.leaves.manage'), shifts],
    request: { params: idParams, body: leaveDecisionBody },
    handler: (req) =>
      withRCtx(req, (ctx) => leaves.rejectLeave(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/leaves/:id/cancel',
    summary: 'Cancel a leave (the requester before it starts, or a manager)',
    middleware: [canAny(['hr.self', 'hr.leaves.manage']), shifts],
    request: { params: idParams, body: none },
    handler: (req) => withRCtx(req, (ctx) => leaves.cancelLeave(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/leave-balances',
    summary: 'Balance per leave type and year (mine, or an employee for managers)',
    middleware: [canAny(['hr.self', 'hr.leaves.manage', 'hr.read']), shifts],
    request: { query: balancesQuery },
    handler: (req) => withRCtx(req, (ctx) => leaves.balances(ctx, req.valid.query)),
  })
  .route({
    method: 'put',
    path: '/leave-balances',
    summary: 'Set the yearly allowance of an employee for a type',
    middleware: [can('hr.leaves.manage'), shifts],
    request: { body: balanceBody },
    handler: (req) => withRCtx(req, (ctx) => leaves.setBalance(ctx, req.valid.body)),
  })
  // ── performance aggregates (consumed by L16) ──
  .route({
    method: 'get',
    path: '/performance',
    summary: 'Planned vs clocked hours, delays, overtime and tasks done per employee',
    middleware: [can('hr.timeclock.read'), timeclock],
    request: { query: performanceQuery },
    handler: (req) => withRCtx(req, (ctx) => staffPerformance(ctx, req.valid.query)),
  });
