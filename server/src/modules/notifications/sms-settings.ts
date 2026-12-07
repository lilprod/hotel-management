import { runWithTenant, type Prisma } from '@hm/database';
import { z } from 'zod';
import type { Services } from '../../core/container.js';
import {
  maskSecret,
  providerSettings,
  smsHttpConfigSchema,
  smsHttpStoredSchema,
  type SmsHttpConfig,
  type SmsHttpStored,
} from '../../lib/providers/index.js';
import { AppError } from '../../lib/errors.js';
import { notificationSettings } from './settings.js';

/**
 * SMS adapter settings of a tenant (`TENANT` scope) or of the platform (`PLATFORM` scope, the
 * fallback of every tenant). The aggregator token is encrypted at rest with the data key and the
 * API only ever returns its mask `••••1234` (doc 05 §5, FIX-8a).
 */
export const SMS_PROVIDERS = ['sms-console', 'sms-http'] as const;

export const smsSettingsBody = z
  .object({
    provider: z.enum(SMS_PROVIDERS),
    url: smsHttpConfigSchema.shape.url.optional(),
    tokenHeader: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,40}$/)
      .optional(),
    /** New token; omit to keep the stored one. Never returned. */
    token: z.string().min(1).max(500).optional(),
    sender: z.string().min(1).max(20).optional(),
  })
  .strict();
export type SmsSettingsBody = z.infer<typeof smsSettingsBody>;

export interface SmsSettingsView {
  provider: string;
  configured: boolean;
  url: string | null;
  tokenHeader: string | null;
  /** `••••1234`, null when no token is stored. */
  tokenMasked: string | null;
  sender: string | null;
}

type Target = { kind: 'tenant'; tenantId: string } | { kind: 'platform' };

const SMS_HTTP_KEY = notificationSettings.smsHttp.key;
const PROVIDER_KEY = providerSettings.sms.key;

/** Plain token of a stored configuration (legacy clear value accepted until re-encrypted). */
export function smsToken(services: Services, cfg: SmsHttpStored): string {
  if (cfg.tokenEnc) return services.cipher.decrypt(cfg.tokenEnc, 'sms.token');
  return cfg.token ?? '';
}

/** Runtime configuration (token decrypted in memory only) for the HTTP adapter. */
export function toRuntimeConfig(services: Services, cfg: SmsHttpStored): SmsHttpConfig {
  return {
    url: cfg.url,
    tokenHeader: cfg.tokenHeader,
    token: smsToken(services, cfg),
    sender: cfg.sender,
  };
}

async function readRows(services: Services, target: Target) {
  const where =
    target.kind === 'tenant'
      ? { scope: 'TENANT' as const, scopeId: target.tenantId }
      : { scope: 'PLATFORM' as const, tenantId: null };
  const rows = await services.admin.setting.findMany({
    where: { ...where, key: { in: [SMS_HTTP_KEY, PROVIDER_KEY] } },
  });
  const raw = rows.find((r) => r.key === SMS_HTTP_KEY)?.value;
  const parsed = raw ? smsHttpStoredSchema.safeParse(raw) : null;
  const provider = rows.find((r) => r.key === PROVIDER_KEY)?.value;
  return {
    stored: parsed?.success ? parsed.data : null,
    provider: typeof provider === 'string' ? provider : null,
  };
}

function view(services: Services, provider: string, stored: SmsHttpStored | null): SmsSettingsView {
  let tokenMasked: string | null = null;
  if (stored) {
    try {
      tokenMasked = maskSecret(smsToken(services, stored));
    } catch {
      tokenMasked = '••••';
    }
  }
  return {
    provider,
    configured: provider !== 'sms-http' || !!stored,
    url: stored?.url ?? null,
    tokenHeader: stored?.tokenHeader ?? null,
    tokenMasked,
    sender: stored?.sender ?? null,
  };
}

export async function getSmsSettings(services: Services, target: Target): Promise<SmsSettingsView> {
  const { stored, provider } = await readRows(services, target);
  return view(services, provider ?? providerSettings.sms.default, stored);
}

async function upsert(services: Services, target: Target, key: string, value: unknown) {
  const json = value as Prisma.InputJsonValue;
  if (target.kind === 'tenant') {
    await runWithTenant(target.tenantId, () =>
      services.db.setting.upsert({
        where: { scope_scopeId_key: { scope: 'TENANT', scopeId: target.tenantId, key } },
        create: {
          tenantId: target.tenantId,
          scope: 'TENANT',
          scopeId: target.tenantId,
          key,
          value: json,
        },
        update: { value: json },
      }),
    );
    return;
  }
  // PLATFORM rows have no scope id: the unique index does not apply (NULL), find then write.
  const row = await services.admin.setting.findFirst({
    where: { scope: 'PLATFORM', tenantId: null, key },
    select: { id: true },
  });
  if (row) await services.admin.setting.update({ where: { id: row.id }, data: { value: json } });
  else await services.admin.setting.create({ data: { scope: 'PLATFORM', key, value: json } });
}

/**
 * Saves the adapter choice and the aggregator configuration. The token is encrypted before it is
 * written; omitting it keeps the stored one. Returns the masked view and the audit diff (which
 * never contains the token, only whether it changed).
 */
export async function saveSmsSettings(services: Services, target: Target, body: SmsSettingsBody) {
  const { stored, provider: prevProvider } = await readRows(services, target);
  const before = view(services, prevProvider ?? providerSettings.sms.default, stored);
  let next: SmsHttpStored | null = stored;
  const touchesHttp =
    body.url !== undefined ||
    body.tokenHeader !== undefined ||
    body.token !== undefined ||
    body.sender !== undefined;
  if (touchesHttp || (body.provider === 'sms-http' && !stored)) {
    const url = body.url ?? stored?.url;
    const sender = body.sender ?? stored?.sender;
    const tokenEnc = body.token
      ? services.cipher.encrypt(body.token, 'sms.token')
      : (stored?.tokenEnc ??
        (stored?.token ? services.cipher.encrypt(stored.token, 'sms.token') : undefined));
    if (!url || !sender || !tokenEnc)
      throw new AppError('VALIDATION_ERROR', undefined, {
        errors: [
          ...(!url ? [{ path: 'url', message: 'Required', code: 'invalid_type' }] : []),
          ...(!sender ? [{ path: 'sender', message: 'Required', code: 'invalid_type' }] : []),
          ...(!tokenEnc ? [{ path: 'token', message: 'Required', code: 'invalid_type' }] : []),
        ],
      });
    next = smsHttpStoredSchema.parse({
      url,
      tokenHeader: body.tokenHeader ?? stored?.tokenHeader ?? 'Authorization',
      tokenEnc,
      sender,
    });
    await upsert(services, target, SMS_HTTP_KEY, next);
  }
  await upsert(services, target, PROVIDER_KEY, body.provider);
  const after = view(services, body.provider, next);
  return {
    view: after,
    audit: {
      before: { ...before, tokenMasked: undefined },
      after: { ...after, tokenMasked: undefined, tokenChanged: body.token !== undefined },
    },
  };
}
