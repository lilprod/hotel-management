import { requireTenantId, runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { AppError } from '../../lib/errors.js';
import {
  createVirusScanner,
  type ScanVerdict,
  type VirusScanner,
} from '../../lib/providers/virus-scanner.js';
import { TenantStorage } from '../../lib/storage.js';
import { writeTenantAudit } from '../audit/service.js';
import { createNotices } from '../notifications/center.js';
import { queuesOf } from '../reservations/context.js';

/**
 * Antivirus of uploaded files (doc 05 §6). Every user upload is stored `PENDING` and scanned by
 * the `file-scan` job (BullMQ, queue `files`): `CLEAN` → servable, `INFECTED` → object moved to
 * `quarantine/`, audit entry and bell notice to the tenant's security managers. Signed URLs are
 * only issued for `CLEAN` files (`assertServable`): `PENDING` → 409, `INFECTED` → 410.
 * A sweeper re-queues the files still pending (enqueue lost, worker down).
 */
export const FILES_QUEUE = 'files';

/** Platform setting: serve PENDING files (development / tests only, never in production). */
export const ALLOW_PENDING_SETTING = 'files.allow_pending_downloads';

export interface ScanStorage {
  get(key: string): Promise<Buffer>;
  copy(from: string, to: string): Promise<string>;
  delete(key: string): Promise<void>;
}

interface ScanDeps {
  scanner: VirusScanner;
  storage: ScanStorage;
}

let overrides: Partial<ScanDeps> = {};
const scanners = new WeakMap<Services, VirusScanner>();
const storages = new WeakMap<Services, ScanStorage>();

/** Test seam: fake scanner / storage. Call with `{}` to reset. */
export function overrideFileScanDeps(next: Partial<ScanDeps>): void {
  overrides = next;
}

export function fileScanDeps(services: Services): ScanDeps {
  let scanner = overrides.scanner ?? scanners.get(services);
  if (!scanner) {
    scanner = createVirusScanner(services.config, services.logger);
    scanners.set(services, scanner);
  }
  let storage = overrides.storage ?? storages.get(services);
  if (!storage) {
    storage = TenantStorage.fromConfig(services.config);
    storages.set(services, storage);
  }
  return { scanner, storage };
}

export interface FileScanData {
  tenantId: string;
  fileId: string;
}

export const fileScanJob = defineJob<FileScanData>({
  name: 'file-scan',
  queue: FILES_QUEUE,
  options: { attempts: 8, backoff: { type: 'exponential', delay: 5_000 } },
  handler: (data, { services, tenantId }) => scanFile(services, tenantId!, data.fileId),
});

/**
 * Queues the scan of a freshly stored file (current tenant context). Never throws: a lost
 * enqueue is caught up by the sweeper, the file stays PENDING (not servable) meanwhile.
 */
export async function queueFileScan(services: Services, fileId: string): Promise<void> {
  try {
    await enqueueForTenant(
      queuesOf(services),
      fileScanJob,
      { fileId },
      { jobId: `file-scan__${fileId}` },
    );
  } catch (err) {
    services.logger.warn('file scan enqueue failed (sweeper will retry)', {
      fileId,
      tenantId: requireTenantId(),
      err: (err as Error).message,
    });
  }
}

/** Scans one file (inside the tenant context). Idempotent: only PENDING files are scanned. */
export async function scanFile(
  services: Services,
  tenantId: string,
  fileId: string,
): Promise<{ status: string; signature?: string }> {
  const file = await services.db.file.findFirst({
    where: { id: fileId },
    select: { id: true, key: true, scanStatus: true, createdBy: true, originalName: true },
  });
  if (!file) return { status: 'MISSING' };
  if (file.scanStatus !== 'PENDING') return { status: file.scanStatus };
  const { scanner, storage } = fileScanDeps(services);
  const bytes = await storage.get(file.key);
  const verdict: ScanVerdict = await scanner.scan(bytes);
  if (verdict.status === 'CLEAN') {
    await services.db.file.updateMany({
      where: { id: fileId, scanStatus: 'PENDING' },
      data: { scanStatus: 'CLEAN', scannedAt: new Date(), scanDetail: scanner.name },
    });
    return { status: 'CLEAN' };
  }
  await quarantine(services, tenantId, file, verdict.signature);
  return { status: 'INFECTED', signature: verdict.signature };
}

async function quarantine(
  services: Services,
  tenantId: string,
  file: { id: string; key: string; createdBy: string | null; originalName: string | null },
  signature: string,
) {
  const { storage } = fileScanDeps(services);
  let quarantineKey: string | null = null;
  try {
    quarantineKey = await storage.copy(file.key, `quarantine/${file.id}`);
    await storage.delete(file.key);
  } catch (err) {
    // The row is INFECTED anyway: never served, whatever happened to the object.
    services.logger.error('quarantine move failed', {
      fileId: file.id,
      err: (err as Error).message,
    });
  }
  const recipients = await services.db.user.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      OR: [
        ...(file.createdBy ? [{ id: file.createdBy }] : []),
        {
          userRoles: {
            some: {
              role: {
                rolePermissions: { some: { permissionKey: { in: ['*', 'security.manage'] } } },
              },
            },
          },
        },
      ],
    },
    select: { id: true },
  });
  await services.db.$transaction(async (tx) => {
    await tx.file.updateMany({
      where: { id: file.id },
      data: { scanStatus: 'INFECTED', scannedAt: new Date(), scanDetail: signature.slice(0, 200) },
    });
    await createNotices(
      tx,
      recipients.map((u) => ({
        tenantId,
        userId: u.id,
        type: 'security.file_infected',
        title: 'Fichier infecté mis en quarantaine',
        body: `${file.originalName ?? 'Fichier'} : ${signature}`,
        link: null,
      })),
    );
  });
  await writeTenantAudit(services, {
    tenantId,
    userId: null,
    action: 'file.quarantine',
    entity: 'file',
    entityId: file.id,
    after: { signature, quarantined: !!quarantineKey, uploadedBy: file.createdBy },
  });
  services.logger.warn('infected file quarantined', { tenantId, fileId: file.id, signature });
}

/** Re-queues the files still PENDING after 2 minutes (lost enqueue, worker restart). */
export async function sweepPendingFiles(services: Services, at: Date = new Date()) {
  const rows = await services.admin.file.findMany({
    where: { scanStatus: 'PENDING', createdAt: { lt: new Date(at.getTime() - 120_000) } },
    select: { id: true, tenantId: true },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  for (const r of rows)
    await runWithTenant(r.tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        fileScanJob,
        { fileId: r.id },
        { jobId: `file-scan__${r.id}` },
      ),
    );
  return { requeued: rows.length };
}

export const fileScanSweepJob = defineJob<Record<string, never>>({
  name: 'file-scan-sweep',
  queue: FILES_QUEUE,
  tenantScoped: false,
  repeat: { every: 5 * 60_000 },
  options: { attempts: 1 },
  handler: (_d, { services }) => sweepPendingFiles(services),
});

async function allowPending(services: Services): Promise<boolean> {
  const env = services.config.NODE_ENV;
  if (env !== 'development' && env !== 'test') return false;
  const row = await services.admin.platformSetting.findUnique({
    where: { key: ALLOW_PENDING_SETTING },
    select: { value: true },
  });
  return row?.value === true;
}

/**
 * Gate of every signed URL of an uploaded file: CLEAN only. PENDING → 409 (scan in progress,
 * retry later; allowed in development / tests by the platform setting), INFECTED → 410, ERROR
 * → 409 (re-scanned by the sweeper once reset by an operator).
 */
export async function assertServable(
  services: Services,
  file: { scanStatus: string } | null | undefined,
): Promise<void> {
  if (!file || file.scanStatus === 'CLEAN') return;
  if (file.scanStatus === 'INFECTED')
    throw new AppError('CONFLICT', 'File quarantined', {
      status: 410,
      detail: 'Fichier infecté : il a été mis en quarantaine.',
      meta: { reason: 'FILE_INFECTED' },
    });
  if (file.scanStatus === 'PENDING' && (await allowPending(services))) return;
  throw new AppError('CONFLICT', 'File scan in progress', {
    detail: 'Analyse antivirus en cours, réessayez dans un instant.',
    meta: { reason: file.scanStatus === 'PENDING' ? 'FILE_SCAN_PENDING' : 'FILE_SCAN_ERROR' },
  });
}

/** Non-throwing variant for lists: true when a signed URL may be issued. */
export async function isServable(
  services: Services,
  file: { scanStatus: string } | null | undefined,
): Promise<boolean> {
  try {
    await assertServable(services, file);
    return true;
  } catch {
    return false;
  }
}

/** Gate by file id (current tenant context): loads the status, then `assertServable`. */
export async function assertFileServable(services: Services, fileId: string): Promise<void> {
  const f = await services.db.file.findFirst({
    where: { id: fileId },
    select: { scanStatus: true },
  });
  await assertServable(services, f);
}

/** Describes an object stored before the antivirus existed (no `files` row yet). */
export interface LegacyObject {
  mime: string;
  originalName?: string | null;
  isSensitive?: boolean;
}

/**
 * Gate by object key (modules that keep the key, not the file id). An object uploaded before the
 * antivirus has no `files` row: with `legacy`, the row is created PENDING and its scan queued,
 * so the object is served only once it is found CLEAN (never served unscanned).
 */
export async function assertKeyServable(
  services: Services,
  key: string,
  legacy?: LegacyObject,
): Promise<void> {
  const tenantId = requireTenantId();
  const full = key.startsWith('t/') ? key : `t/${tenantId}/${key}`;
  let f = await services.db.file.findFirst({
    where: { key: full },
    select: { id: true, scanStatus: true },
  });
  if (!f && legacy) {
    f = await services.db.file.upsert({
      where: { key: full },
      create: {
        tenantId,
        key: full,
        originalName: legacy.originalName?.slice(0, 200) ?? null,
        mime: legacy.mime,
        size: 0n,
        isSensitive: legacy.isSensitive ?? false,
        scanStatus: 'PENDING',
      },
      update: {},
      select: { id: true, scanStatus: true },
    });
    if (f.scanStatus === 'PENDING') {
      await queueFileScan(services, f.id);
      services.logger.info('legacy file registered for scanning', { tenantId, fileId: f.id });
    }
  }
  await assertServable(services, f);
}
