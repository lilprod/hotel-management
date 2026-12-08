import { Prisma } from '@hm/database';
import type { z } from 'zod';
import { TenantStorage } from '../../lib/storage.js';
import { AppError } from '../../lib/errors.js';
import { decryptIdNumber, encryptIdNumber, maskIdNumber } from '../guests/crypto.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import type { UploadedFile } from '../maintenance/files.js';
import {
  allows,
  conflict,
  day,
  employeeInclude,
  fullName,
  iso,
  loadDepartment,
  loadEmployee,
  must,
  now,
  parseDay,
  propertyOfEmployee,
  requirePermission,
  settingAt,
  TX_OPTS,
  invalid,
  type Ctx,
  type EmployeeRow,
} from './common.js';
import { syncQuietly } from '../messaging/sync.js';
import { HR_EVENTS, publish } from './events.js';
import { hrSettings } from './settings.js';
import type {
  documentBody,
  employeeBody,
  employeeUpdate,
  listEmployeesQuery,
  pinBody,
} from './schemas.js';
import { localDayOf } from '../spa/time.js';
import { assertKeyServable, queueFileScan } from '../security/file-scan.js';

type In<T extends z.ZodType> = z.infer<T>;
const secretOf = (ctx: Ctx) => ctx.services.cipher;

export function toEmployee(ctx: Ctx, e: EmployeeRow, opts: { sensitive?: boolean } = {}) {
  const sensitive = opts.sensitive ?? allows(ctx, 'hr.sensitive.read');
  let idNumber: string | null = null;
  if (sensitive && e.idNumberEnc) {
    try {
      idNumber = maskIdNumber(decryptIdNumber(e.idNumberEnc, secretOf(ctx), 'hr.id_number'));
    } catch {
      idNumber = null;
    }
  }
  return {
    id: e.id,
    matricule: e.matricule,
    firstName: e.firstName,
    lastName: e.lastName,
    name: fullName(e),
    userId: e.userId,
    user: e.user ? { id: e.user.id, name: e.user.name, email: e.user.email } : null,
    departmentId: e.departmentId,
    department: e.department
      ? { id: e.department.id, code: e.department.code, name: e.department.name }
      : null,
    position: e.position,
    hireDate: day(e.hireDate),
    endDate: day(e.endDate),
    contractType: e.contractType,
    phone: e.phone,
    email: e.email,
    emergencyContact: (e.emergencyContact as Record<string, string> | null) ?? null,
    skills: e.skills,
    isActive: e.isActive && !e.deletedAt,
    deactivatedAt: iso(e.deletedAt),
    hasPin: !!e.pinSetAt,
    pinLockedUntil: e.pinLockedUntil && e.pinLockedUntil > now() ? iso(e.pinLockedUntil) : null,
    // Sensitive block: absent (null) without `hr.sensitive.read`.
    sensitive: sensitive
      ? {
          salaryAmount: salaryOf(ctx, e),
          salaryCurrency: e.salaryCurrency,
          idNumber,
        }
      : null,
  };
}

/** Salary in minor units: encrypted column first, legacy plain column until re-encrypted. */
export function salaryOf(ctx: Ctx, e: Pick<EmployeeRow, 'salaryEnc' | 'salaryAmount'>) {
  if (e.salaryEnc) {
    try {
      return Number(ctx.services.cipher.decrypt(e.salaryEnc, 'hr.salary'));
    } catch {
      return null;
    }
  }
  return e.salaryAmount === null ? null : Number(e.salaryAmount);
}

/** Next free staff number `EMP-0001`… (unique per tenant, retried on a concurrent insert). */
async function nextMatricule(ctx: Ctx): Promise<string> {
  const n = await ctx.db.employee.count();
  for (let i = n + 1; i < n + 50; i++) {
    const m = `EMP-${String(i).padStart(4, '0')}`;
    if (!(await ctx.db.employee.findFirst({ where: { matricule: m }, select: { id: true } })))
      return m;
  }
  return `EMP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

async function assertLinkable(ctx: Ctx, userId: string, selfId?: string) {
  must(await ctx.db.user.findFirst({ where: { id: userId, deletedAt: null } }), 'User');
  const other = await ctx.db.employee.findFirst({ where: { userId } });
  if (other && other.id !== selfId)
    throw conflict('This account is already linked to another employee', {
      reason: 'USER_ALREADY_LINKED',
    });
}

function sensitiveData(ctx: Ctx, input: Record<string, unknown>) {
  const has = ['salaryAmount', 'salaryCurrency', 'idNumber'].some((k) => input[k] !== undefined);
  if (!has) return {};
  requirePermission(ctx, 'hr.sensitive.read', 'Salary and identity data need hr.sensitive.read');
  const data: {
    salaryAmount?: bigint | null;
    salaryEnc?: string | null;
    salaryCurrency?: string | null;
    idNumberEnc?: string | null;
  } = {};
  if (input.salaryAmount !== undefined) {
    // Never stored in clear any more (FIX-8a): the legacy column is emptied.
    data.salaryAmount = null;
    data.salaryEnc =
      input.salaryAmount === null
        ? null
        : secretOf(ctx).encrypt(String(Math.trunc(input.salaryAmount as number)), 'hr.salary');
  }
  if (input.salaryCurrency !== undefined)
    data.salaryCurrency = input.salaryCurrency as string | null;
  if (input.idNumber !== undefined)
    data.idNumberEnc = input.idNumber
      ? encryptIdNumber(input.idNumber as string, secretOf(ctx), 'hr.id_number')
      : null;
  return data;
}

function isUniqueViolation(e: unknown, field: string): boolean {
  const msg = `${(e as Error)?.message ?? ''} ${JSON.stringify((e as { meta?: unknown })?.meta ?? {})}`;
  return /unique|P2002/i.test(msg) && msg.includes(field);
}

export async function createEmployee(ctx: Ctx, input: In<typeof employeeBody>) {
  if (input.departmentId) await loadDepartment(ctx, input.departmentId);
  if (input.userId) await assertLinkable(ctx, input.userId);
  const sens = sensitiveData(ctx, input);
  const matricule = input.matricule ?? (await nextMatricule(ctx));
  try {
    const row = await ctx.db.employee.create({
      data: {
        tenantId: ctx.tenantId,
        matricule,
        firstName: input.firstName,
        lastName: input.lastName,
        departmentId: input.departmentId ?? null,
        position: input.position ?? null,
        hireDate: input.hireDate ? parseDay(input.hireDate) : null,
        endDate: input.endDate ? parseDay(input.endDate) : null,
        contractType: input.contractType ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        emergencyContact: input.emergencyContact ?? undefined,
        skills: input.skills,
        userId: input.userId ?? null,
        ...sens,
      },
      include: employeeInclude,
    });
    await ctx.audit({
      action: 'hr.employee.create',
      entity: 'employee',
      entityId: row.id,
      after: { name: fullName(row), departmentId: row.departmentId, userId: row.userId },
    });
    await syncQuietly(ctx, [row.departmentId]);
    return toEmployee(ctx, row);
  } catch (e) {
    if (isUniqueViolation(e, 'matricule'))
      throw conflict('This staff number is already used', { reason: 'MATRICULE_TAKEN' });
    throw e;
  }
}

export async function updateEmployee(ctx: Ctx, id: string, input: In<typeof employeeUpdate>) {
  const before = await loadEmployee(ctx, id);
  if (input.departmentId) await loadDepartment(ctx, input.departmentId);
  if (input.userId) await assertLinkable(ctx, input.userId, id);
  const sens = sensitiveData(ctx, input);
  const data: Prisma.EmployeeUncheckedUpdateInput = { ...sens };
  const set = <K extends keyof typeof input>(
    k: K,
    f: (v: NonNullable<(typeof input)[K]>) => unknown,
    col = k as string,
  ) => {
    if (input[k] === undefined) return;
    (data as Record<string, unknown>)[col] = input[k] === null ? null : f(input[k] as never);
  };
  for (const k of [
    'firstName',
    'lastName',
    'matricule',
    'departmentId',
    'position',
    'contractType',
    'phone',
    'email',
    'userId',
  ] as const)
    set(k, (v) => v);
  set('hireDate', (v) => parseDay(v as string));
  set('endDate', (v) => parseDay(v as string));
  if (input.emergencyContact !== undefined)
    data.emergencyContact = input.emergencyContact ?? Prisma.DbNull;
  if (input.skills !== undefined) data.skills = input.skills;
  try {
    const row = await ctx.db.employee.update({ where: { id }, data, include: employeeInclude });
    await ctx.audit({
      action: 'hr.employee.update',
      entity: 'employee',
      entityId: id,
      before: {
        name: fullName(before),
        departmentId: before.departmentId,
        position: before.position,
      },
      after: {
        name: fullName(row),
        departmentId: row.departmentId,
        position: row.position,
        sensitiveChanged: Object.keys(sens).length > 0,
      },
    });
    // Department conversations follow the employee file (department, account link).
    await syncQuietly(ctx, [before.departmentId, row.departmentId]);
    return toEmployee(ctx, row);
  } catch (e) {
    if (isUniqueViolation(e, 'matricule'))
      throw conflict('This staff number is already used', { reason: 'MATRICULE_TAKEN' });
    throw e;
  }
}

export async function listEmployees(ctx: Ctx, q: In<typeof listEmployeesQuery>) {
  const scope = ctx.grants.permissions.includes('*')
    ? {}
    : {
        OR: [
          { departmentId: null },
          { department: { propertyId: { in: ctx.grants.propertyIds } } },
        ],
      };
  const where: Prisma.EmployeeWhereInput = {
    AND: [
      scope,
      q.active === false
        ? { deletedAt: { not: null } }
        : q.active === true
          ? { deletedAt: null }
          : {},
      q.departmentId ? { departmentId: q.departmentId } : {},
      q.propertyId ? { department: { propertyId: q.propertyId } } : {},
      q.linked === true ? { userId: { not: null } } : q.linked === false ? { userId: null } : {},
      q.q
        ? {
            OR: [
              { firstName: { contains: q.q, mode: 'insensitive' } },
              { lastName: { contains: q.q, mode: 'insensitive' } },
              { matricule: { contains: q.q, mode: 'insensitive' } },
              { position: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {},
    ],
  };
  const rows = await ctx.db.employee.findMany({
    where,
    include: employeeInclude,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((e) =>
    // The list never carries the sensitive block.
    toEmployee(ctx, e, { sensitive: false }),
  );
  return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
}

export async function getEmployee(ctx: Ctx, id: string) {
  const e = await loadEmployee(ctx, id, { includeInactive: true });
  const out = toEmployee(ctx, e);
  if (out.sensitive && (e.salaryAmount !== null || e.salaryEnc || e.idNumberEnc))
    await ctx.audit({
      action: 'hr.employee.sensitive_read',
      entity: 'employee',
      entityId: id,
      after: { fields: ['salary', 'idNumber'] },
    });
  return out;
}

/** Logical deletion: the file stays (history, timesheets); future shifts are removed. */
export async function deactivateEmployee(ctx: Ctx, id: string) {
  const e = await loadEmployee(ctx, id);
  const tz = (await propertyOfEmployee(ctx, e)).timezone;
  const today = parseDay(localDayOf(now(), tz));
  const row = await ctx.db.$transaction(async (tx) => {
    const removed = await tx.staffSchedule.deleteMany({
      where: { employeeId: id, date: { gte: today } },
    });
    await tx.therapist.updateMany({ where: { employeeId: id }, data: { isActive: false } });
    const out = await tx.employee.update({
      where: { id },
      data: { isActive: false, deletedAt: now(), pinHash: null, pinSetAt: null },
      include: employeeInclude,
    });
    if (removed.count)
      await publish(tx, HR_EVENTS.planningChanged, { departmentId: e.departmentId });
    return out;
  }, TX_OPTS);
  await ctx.audit({
    action: 'hr.employee.deactivate',
    entity: 'employee',
    entityId: id,
    before: { name: fullName(e) },
  });
  await syncQuietly(ctx, [e.departmentId]);
  return toEmployee(ctx, row);
}

export async function reactivateEmployee(ctx: Ctx, id: string) {
  await loadEmployee(ctx, id, { includeInactive: true });
  const row = await ctx.db.employee.update({
    where: { id },
    data: { isActive: true, deletedAt: null },
    include: employeeInclude,
  });
  await ctx.audit({ action: 'hr.employee.reactivate', entity: 'employee', entityId: id });
  await syncQuietly(ctx, [row.departmentId]);
  return toEmployee(ctx, row);
}

// ───────────────────────────── timeclock PIN ─────────────────────────────

export async function setPin(ctx: Ctx, id: string, input: In<typeof pinBody>) {
  const e = await loadEmployee(ctx, id);
  const p = await propertyOfEmployee(ctx, e);
  const min = await settingAt(ctx, hrSettings.pinLength, p.propertyId);
  if (input.pin.length < min)
    throw invalid('pin', `The PIN needs at least ${min} digits`, 'PIN_TOO_SHORT');
  // Trivial PINs (0000, 1234…) are refused.
  if (
    /^(\d)\1+$/.test(input.pin) ||
    '0123456789'.includes(input.pin) ||
    '9876543210'.includes(input.pin)
  )
    throw invalid('pin', 'This PIN is too easy to guess', 'PIN_TOO_WEAK');
  const pinHash = await hashPassword(input.pin);
  await ctx.db.employee.update({
    where: { id },
    data: { pinHash, pinSetAt: now(), pinFailedCount: 0, pinLockedUntil: null },
  });
  await ctx.audit({ action: 'hr.employee.pin_set', entity: 'employee', entityId: id });
  return { id, hasPin: true };
}

export async function clearPin(ctx: Ctx, id: string) {
  await loadEmployee(ctx, id);
  await ctx.db.employee.update({
    where: { id },
    data: { pinHash: null, pinSetAt: null, pinFailedCount: 0, pinLockedUntil: null },
  });
  await ctx.audit({ action: 'hr.employee.pin_clear', entity: 'employee', entityId: id });
  return { id, hasPin: false };
}

export async function unlockPin(ctx: Ctx, id: string) {
  await loadEmployee(ctx, id);
  await ctx.db.employee.update({
    where: { id },
    data: { pinFailedCount: 0, pinLockedUntil: null },
  });
  await ctx.audit({ action: 'hr.employee.pin_unlock', entity: 'employee', entityId: id });
  return { id, hasPin: true };
}

export type PinCheck = { ok: true } | { ok: false; reason: 'NO_PIN' | 'WRONG_PIN' | 'LOCKED' };

/**
 * Verifies a PIN. The counter is persisted before answering: `hr.pin_max_attempts` failures lock
 * the PIN for `hr.pin_lock_minutes`; a locked PIN is refused even with the right digits.
 */
export async function verifyPin(
  ctx: Ctx,
  e: Pick<EmployeeRow, 'id' | 'pinHash' | 'pinFailedCount' | 'pinLockedUntil' | 'department'>,
  pin: string,
): Promise<PinCheck & { attemptsLeft?: number; lockedUntil?: Date }> {
  const p = await propertyOfEmployee(ctx, e);
  const t = now();
  if (e.pinLockedUntil && e.pinLockedUntil > t)
    return { ok: false, reason: 'LOCKED', lockedUntil: e.pinLockedUntil };
  if (!e.pinHash) return { ok: false, reason: 'NO_PIN' };
  if (await verifyPassword(e.pinHash, pin)) {
    if (e.pinFailedCount || e.pinLockedUntil)
      await ctx.db.employee.update({
        where: { id: e.id },
        data: { pinFailedCount: 0, pinLockedUntil: null },
      });
    return { ok: true };
  }
  const [max, lockMin] = await Promise.all([
    settingAt(ctx, hrSettings.pinMaxAttempts, p.propertyId),
    settingAt(ctx, hrSettings.pinLockMinutes, p.propertyId),
  ]);
  // A lock that already expired restarts the counter.
  const failed = (e.pinLockedUntil && e.pinLockedUntil <= t ? 0 : e.pinFailedCount) + 1;
  const lock = failed >= max;
  const lockedUntil = lock ? new Date(t.getTime() + lockMin * 60_000) : null;
  await ctx.db.employee.update({
    where: { id: e.id },
    data: { pinFailedCount: lock ? 0 : failed, pinLockedUntil: lockedUntil },
  });
  if (lock) {
    await ctx.audit({
      action: 'hr.employee.pin_locked',
      entity: 'employee',
      entityId: e.id,
      after: { lockedUntil: lockedUntil!.toISOString() },
    });
    return { ok: false, reason: 'LOCKED', lockedUntil: lockedUntil! };
  }
  return { ok: false, reason: 'WRONG_PIN', attemptsLeft: max - failed };
}

// ───────────────────────────── documents ─────────────────────────────

type Storage = Pick<TenantStorage, 'put' | 'signedUrl' | 'delete'>;
let factory: (ctx: Ctx) => Storage = (ctx) => TenantStorage.fromConfig(ctx.services.config);
/** Test seam: replaces the S3-backed storage of the employee documents. */
export function setHrStorage(f: ((ctx: Ctx) => Storage) | null): void {
  factory = f ?? ((ctx) => TenantStorage.fromConfig(ctx.services.config));
}
export const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const toDocument = (d: {
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  uploadedBy: string | null;
}) => ({
  id: d.id,
  kind: d.kind,
  name: d.name,
  mimeType: d.mimeType,
  sizeBytes: d.sizeBytes,
  uploadedBy: d.uploadedBy,
  createdAt: d.createdAt.toISOString(),
});

export async function listDocuments(ctx: Ctx, employeeId: string) {
  await loadEmployee(ctx, employeeId, { includeInactive: true });
  const rows = await ctx.db.employeeDocument.findMany({
    where: { employeeId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  return { items: rows.map(toDocument) };
}

export async function addDocument(
  ctx: Ctx,
  employeeId: string,
  file: UploadedFile,
  input: In<typeof documentBody>,
) {
  await loadEmployee(ctx, employeeId);
  const ext = EXT[file.mimetype];
  if (!ext) throw invalid('file', 'Unsupported file type', 'invalid_type');
  const storage = factory(ctx);
  const { key, size } = await storage.put({
    key: `hr/employees/${employeeId}/${crypto.randomUUID()}.${ext}`,
    body: file.buffer,
    contentType: file.mimetype,
  });
  const fileRow = await ctx.db.file.create({
    data: {
      tenantId: ctx.tenantId,
      key,
      originalName: (input.name ?? file.originalname).slice(0, 200),
      mime: file.mimetype,
      size: BigInt(size),
      isSensitive: true,
      scanStatus: 'PENDING',
      createdBy: ctx.actorId,
    },
  });
  await queueFileScan(ctx.services, fileRow.id);
  const row = await ctx.db.employeeDocument.create({
    data: {
      tenantId: ctx.tenantId,
      employeeId,
      kind: input.kind,
      name: (input.name ?? file.originalname).slice(0, 160),
      storageKey: key,
      mimeType: file.mimetype,
      sizeBytes: size,
      uploadedBy: ctx.actorId,
    },
  });
  await ctx.audit({
    action: 'hr.employee.document_add',
    entity: 'employee',
    entityId: employeeId,
    after: { documentId: row.id, kind: row.kind },
  });
  return toDocument(row);
}

/** Signed URL (5 minutes) of a document; reading it is audited. */
export async function documentUrl(ctx: Ctx, employeeId: string, docId: string) {
  await loadEmployee(ctx, employeeId, { includeInactive: true });
  const d = must(
    await ctx.db.employeeDocument.findFirst({ where: { id: docId, employeeId, deletedAt: null } }),
    'Document',
  );
  await ctx.audit({
    action: 'hr.employee.document_read',
    entity: 'employee',
    entityId: employeeId,
    after: { documentId: docId },
  });
  await assertKeyServable(ctx.services, d.storageKey, {
    mime: d.mimeType,
    originalName: d.name,
    isSensitive: true,
  });
  return { id: d.id, url: await factory(ctx).signedUrl(d.storageKey) };
}

export async function deleteDocument(ctx: Ctx, employeeId: string, docId: string) {
  await loadEmployee(ctx, employeeId);
  const d = must(
    await ctx.db.employeeDocument.findFirst({ where: { id: docId, employeeId, deletedAt: null } }),
    'Document',
  );
  await ctx.db.employeeDocument.update({ where: { id: d.id }, data: { deletedAt: now() } });
  await factory(ctx)
    .delete(d.storageKey)
    .catch(() => undefined);
  await ctx.audit({
    action: 'hr.employee.document_delete',
    entity: 'employee',
    entityId: employeeId,
    after: { documentId: docId },
  });
  return { id: docId };
}

export { AppError };

/** Departments of the properties the caller can reach (pick list of the staff screens). */
export async function listDepartments(ctx: Ctx) {
  const all = ctx.grants.permissions.includes('*');
  const rows = await ctx.db.department.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      ...(all ? {} : { propertyId: { in: ctx.grants.propertyIds } }),
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, code: true, name: true, propertyId: true },
  });
  return { items: rows };
}
