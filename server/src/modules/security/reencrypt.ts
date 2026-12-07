import type { Prisma } from '@hm/database';
import type { Services } from '../../core/container.js';
import type { CipherPurpose } from '../../lib/crypto/data-cipher.js';
import { smsHttpStoredSchema } from '../../lib/providers/index.js';
import { notificationSettings } from '../notifications/settings.js';
import { writePlatformAudit } from '../audit/service.js';

/**
 * Re-encryption under the current data key (doc 05 §5, key rotation): every ciphertext still
 * under the legacy JWT-derived key or an older key is decrypted and encrypted again; clear legacy
 * values (employee salary, SMS token) are encrypted. Idempotent: a second run finds nothing to do.
 * Runs on the platform client (BYPASSRLS), batch by batch.
 */
export interface ReencryptReport {
  keyId: number;
  scanned: number;
  updated: Record<string, number>;
  failed: Record<string, number>;
}

const BATCH = 200;

export async function reencryptAll(services: Services): Promise<ReencryptReport> {
  const { cipher, admin } = services;
  const report: ReencryptReport = {
    keyId: cipher.currentKeyId,
    scanned: 0,
    updated: {},
    failed: {},
  };
  const bump = (bucket: Record<string, number>, k: string) => (bucket[k] = (bucket[k] ?? 0) + 1);

  const rotate = (label: string, value: string, purpose: CipherPurpose): string | null => {
    report.scanned++;
    try {
      return cipher.rotate(value, purpose);
    } catch (err) {
      bump(report.failed, label);
      services.logger.error('re-encryption failed', { field: label, err: (err as Error).message });
      return null;
    }
  };

  // Paged scan by id (stable, restartable).
  async function each<T extends { id: string }>(
    load: (after: string | undefined) => Promise<T[]>,
    fn: (row: T) => Promise<void>,
  ) {
    let after: string | undefined;
    for (;;) {
      const rows = await load(after);
      for (const r of rows) await fn(r);
      if (rows.length < BATCH) return;
      after = rows[rows.length - 1]!.id;
    }
  }
  const page = (after: string | undefined) => ({
    take: BATCH,
    orderBy: { id: 'asc' as const },
    ...(after ? { cursor: { id: after }, skip: 1 } : {}),
  });

  // Staff and platform TOTP secrets.
  await each(
    (a) =>
      admin.user.findMany({
        where: { totpSecretEnc: { not: null } },
        select: { id: true, totpSecretEnc: true },
        ...page(a),
      }),
    async (u) => {
      const next = rotate('users.totp_secret_enc', u.totpSecretEnc!, 'mfa.totp');
      if (!next) return;
      await admin.user.update({ where: { id: u.id }, data: { totpSecretEnc: next } });
      bump(report.updated, 'users.totp_secret_enc');
    },
  );
  await each(
    (a) =>
      admin.platformUser.findMany({
        where: { totpSecretEnc: { not: null } },
        select: { id: true, totpSecretEnc: true },
        ...page(a),
      }),
    async (u) => {
      const next = rotate('platform_users.totp_secret_enc', u.totpSecretEnc!, 'mfa.totp');
      if (!next) return;
      await admin.platformUser.update({ where: { id: u.id }, data: { totpSecretEnc: next } });
      bump(report.updated, 'platform_users.totp_secret_enc');
    },
  );

  // Guests: identity document number.
  await each(
    (a) =>
      admin.guest.findMany({
        where: { idDocNumberEnc: { not: null } },
        select: { id: true, idDocNumberEnc: true },
        ...page(a),
      }),
    async (g) => {
      const next = rotate('guests.id_doc_number_enc', g.idDocNumberEnc!, 'guests.id_doc');
      if (!next) return;
      await admin.guest.update({ where: { id: g.id }, data: { idDocNumberEnc: next } });
      bump(report.updated, 'guests.id_doc_number_enc');
    },
  );

  // Employees: identity number + salary (clear legacy column moved to `salary_enc`).
  await each(
    (a) =>
      admin.employee.findMany({
        where: {
          OR: [
            { idNumberEnc: { not: null } },
            { salaryEnc: { not: null } },
            { salaryAmount: { not: null } },
          ],
        },
        select: { id: true, idNumberEnc: true, salaryEnc: true, salaryAmount: true },
        ...page(a),
      }),
    async (e) => {
      const data: Prisma.EmployeeUpdateInput = {};
      if (e.idNumberEnc) {
        const next = rotate('employees.id_number_enc', e.idNumberEnc, 'hr.id_number');
        if (next) data.idNumberEnc = next;
      }
      if (e.salaryEnc) {
        const next = rotate('employees.salary_enc', e.salaryEnc, 'hr.salary');
        if (next) data.salaryEnc = next;
      }
      if (e.salaryAmount !== null) {
        report.scanned++;
        if (!e.salaryEnc) data.salaryEnc = cipher.encrypt(e.salaryAmount.toString(), 'hr.salary');
        data.salaryAmount = null;
      }
      if (!Object.keys(data).length) return;
      await admin.employee.update({ where: { id: e.id }, data });
      bump(report.updated, 'employees');
    },
  );

  // Police register snapshots: only `idDocNumberEnc` may change (DB guard, `hm.reencrypt`).
  await each(
    (a) =>
      admin.policeRecord.findMany({
        where: { snapshot: { path: ['idDocNumberEnc'], string_starts_with: 'v' } },
        select: { id: true, snapshot: true },
        ...page(a),
      }),
    async (r) => {
      const snap = r.snapshot as Record<string, unknown> | null;
      const enc = snap?.idDocNumberEnc;
      if (typeof enc !== 'string') return;
      const next = rotate('police_records.snapshot', enc, 'guests.id_doc');
      if (!next) return;
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('hm.reencrypt', 'on', true)`);
        await tx.policeRecord.update({
          where: { id: r.id },
          data: { snapshot: { ...snap, idDocNumberEnc: next } as Prisma.InputJsonValue },
        });
      });
      bump(report.updated, 'police_records.snapshot');
    },
  );

  // SMS aggregator settings (tenant and platform): clear token → tokenEnc, rotate tokenEnc.
  const settings = await admin.setting.findMany({
    where: { key: notificationSettings.smsHttp.key },
    select: { id: true, value: true },
  });
  for (const s of settings) {
    const parsed = smsHttpStoredSchema.safeParse(s.value);
    if (!parsed.success) continue;
    const v = parsed.data;
    let tokenEnc: string | null = null;
    if (v.tokenEnc) tokenEnc = rotate('settings.sms_http', v.tokenEnc, 'sms.token');
    else if (v.token) {
      report.scanned++;
      tokenEnc = cipher.encrypt(v.token, 'sms.token');
    }
    if (!tokenEnc && !v.token) continue;
    const next = {
      url: v.url,
      tokenHeader: v.tokenHeader,
      sender: v.sender,
      tokenEnc: tokenEnc ?? v.tokenEnc,
    };
    await admin.setting.update({ where: { id: s.id }, data: { value: next } });
    bump(report.updated, 'settings.sms_http');
  }

  const total = Object.values(report.updated).reduce((a, b) => a + b, 0);
  services.logger.info('re-encryption done', { ...report });
  if (total || Object.keys(report.failed).length)
    await writePlatformAudit(services, {
      action: 'security.data_key.reencrypt',
      entity: 'data_key',
      entityId: `v${report.keyId}`,
      after: { updated: report.updated, failed: report.failed },
    });
  return report;
}
