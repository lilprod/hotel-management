import { z } from 'zod';
import { dayString, idParams, uuid } from '../property/common.js';

export { idParams };

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm');
const instant = z.string().datetime({ offset: true });
const name = z.string().trim().min(1).max(80);
const text = (max: number) => z.string().trim().max(max);
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const limit = z.coerce.number().int().min(1).max(500).default(100);

// ───────────────────────────── employees (OP-40) ─────────────────────────────

const emergencyContact = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(3).max(40),
    relation: z.string().trim().max(60).optional(),
  })
  .strict();

export const employeeBody = z.object({
  firstName: name,
  lastName: name,
  matricule: z.string().trim().min(1).max(30).optional(),
  departmentId: uuid.nullish(),
  position: text(120).nullish(),
  hireDate: dayString.nullish(),
  endDate: dayString.nullish(),
  contractType: text(40).nullish(),
  phone: text(40).nullish(),
  email: z.string().trim().email().max(200).nullish(),
  emergencyContact: emergencyContact.nullish(),
  skills: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  /** Link to a staff account (one employee file per account). */
  userId: uuid.nullish(),
  // Sensitive: refused without `hr.sensitive.read`.
  salaryAmount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
  salaryCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullish(),
  idNumber: z.string().trim().min(3).max(60).nullish(),
});
export const employeeUpdate = employeeBody.partial().strict();

export const listEmployeesQuery = z.object({
  departmentId: uuid.optional(),
  propertyId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
  active: bool.optional(),
  linked: bool.optional(),
  limit,
  cursor: uuid.optional(),
});

export const pinBody = z.object({ pin: z.string().regex(/^\d{4,8}$/, 'Digits only') });
export const documentBody = z.object({
  kind: z.string().trim().min(1).max(40).default('OTHER'),
  name: z.string().trim().min(1).max(160).optional(),
});
export const documentParams = z.object({ id: uuid, docId: uuid });

// ───────────────────────────── planning (OP-41) ─────────────────────────────

export const shiftTemplateBody = z.object({
  departmentId: uuid,
  name: z.string().trim().min(1).max(60),
  startTime: hhmm,
  endTime: hhmm,
  breakMinutes: z.number().int().min(0).max(240).default(0),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullish(),
  isActive: z.boolean().default(true),
});
export const shiftTemplateUpdate = shiftTemplateBody
  .omit({ departmentId: true })
  .partial()
  .strict();
export const listTemplatesQuery = z.object({
  departmentId: uuid.optional(),
  active: bool.optional(),
});

export const scheduleQuery = z.object({
  departmentId: uuid,
  /** First local day shown. */
  from: dayString,
  days: z.coerce.number().int().min(1).max(31).default(7),
});

export const shiftBody = z
  .object({
    employeeId: uuid,
    date: dayString,
    shiftTemplateId: uuid.optional(),
    /** Local times, used when no template is given. An end before the start means next day. */
    startTime: hhmm.optional(),
    endTime: hhmm.optional(),
    breakMinutes: z.number().int().min(0).max(240).optional(),
    note: text(300).nullish(),
    /** Accepts a shorter rest than the minimum (acknowledged by the planner). */
    acknowledgeRest: z.boolean().default(false),
  })
  .refine((b) => b.shiftTemplateId || (b.startTime && b.endTime), {
    message: 'A template or start and end times are required',
    path: ['shiftTemplateId'],
  });

export const shiftUpdate = z
  .object({
    employeeId: uuid.optional(),
    date: dayString.optional(),
    shiftTemplateId: uuid.nullish(),
    startTime: hhmm.optional(),
    endTime: hhmm.optional(),
    breakMinutes: z.number().int().min(0).max(240).optional(),
    note: text(300).nullish(),
    acknowledgeRest: z.boolean().default(false),
  })
  .strict();

export const copyWeekBody = z.object({
  departmentId: uuid,
  /** First day of the source week and of the target week. */
  fromWeek: dayString,
  toWeek: dayString,
  days: z.number().int().min(1).max(31).default(7),
});

export const publishBody = z.object({
  departmentId: uuid,
  from: dayString,
  days: z.number().int().min(1).max(31).default(7),
});

export const mineQuery = z.object({
  from: dayString.optional(),
  days: z.coerce.number().int().min(1).max(62).default(14),
});

// ───────────────────────────── timeclock (OP-42) ─────────────────────────────

export const kioskPunchBody = z
  .object({
    employeeId: uuid.optional(),
    matricule: z.string().trim().min(1).max(30).optional(),
    pin: z.string().regex(/^\d{4,8}$/),
  })
  .refine((b) => b.employeeId || b.matricule, {
    message: 'An employee or a staff number is required',
    path: ['employeeId'],
  });

export const entriesQuery = z.object({
  from: dayString,
  to: dayString,
  employeeId: uuid.optional(),
  departmentId: uuid.optional(),
  anomaly: z.string().trim().max(30).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export const timesheetQuery = z.object({
  from: dayString,
  to: dayString,
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
});

const reasonText = z.string().trim().min(5).max(300);
export const correctBody = z
  .object({
    clockInAt: instant.optional(),
    clockOutAt: instant.nullish(),
    reason: reasonText,
  })
  .refine((b) => b.clockInAt !== undefined || b.clockOutAt !== undefined, {
    message: 'A new clock-in or clock-out time is required',
    path: ['clockInAt'],
  });
export const manualEntryBody = z.object({
  employeeId: uuid,
  clockInAt: instant,
  clockOutAt: instant.nullish(),
  reason: reasonText,
});

// ───────────────────────────── leaves (OP-45) ─────────────────────────────

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_]{2,30}$/);
const i18nName = z
  .object({ fr: z.string().trim().min(1).max(80), en: z.string().trim().max(80).optional() })
  .strict();

export const leaveTypeBody = z.object({
  code,
  name: i18nName,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullish(),
  paid: z.boolean().default(true),
  annualDays: z.number().int().min(0).max(366).nullish(),
  requiresApproval: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sort: z.number().int().min(0).max(1000).default(0),
});
export const leaveTypeUpdate = leaveTypeBody.omit({ code: true }).partial().strict();
export const leaveTypeParams = z.object({ code });

export const leaveBody = z
  .object({
    /** Omitted = the caller's own file. */
    employeeId: uuid.optional(),
    type: code,
    fromDate: dayString,
    toDate: dayString,
    reason: text(300).nullish(),
    /** Managers only: records the leave as already approved. */
    approve: z.boolean().default(false),
    /** Approval only: removes the shifts planned during the leave. */
    removeShifts: z.boolean().default(false),
  })
  .refine((b) => b.toDate >= b.fromDate, { message: 'End before start', path: ['toDate'] });
export const leaveDecisionBody = z.object({
  note: text(300).nullish(),
  removeShifts: z.boolean().default(false),
});
export const listLeavesQuery = z.object({
  from: dayString.optional(),
  to: dayString.optional(),
  status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
  employeeId: uuid.optional(),
  departmentId: uuid.optional(),
  limit,
});
export const balancesQuery = z.object({
  employeeId: uuid.optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export const balanceBody = z.object({
  employeeId: uuid,
  typeCode: code,
  year: z.number().int().min(2000).max(2100),
  allowanceDays: z.number().int().min(0).max(366),
});

// ───────────────────────────── performance ─────────────────────────────

export const performanceQuery = z.object({
  from: dayString,
  to: dayString,
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
});
