import type { Request } from 'express';
import type { Services } from '../../core/container.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import { auditNow } from '../audit/service.js';
import { systemCtx, type RCtx } from '../reservations/context.js';

/** The signed-in guest of a portal request: account, profile and a service context. */
export interface PortalSession {
  req: Request;
  /** Service context of the tenant (RLS) — never carries staff rights, only used by this module. */
  ctx: RCtx;
  tenantId: string;
  accountId: string;
  guestId: string;
  locale: string;
}

export function tenantIdOf(req: Request): string {
  const id = req.tenant?.id;
  if (!id) throw new AppError('NOT_FOUND', undefined, { detail: 'Unknown tenant' });
  return id;
}

/** Service context for the portal: tenant from the Host, actor = the guest account (audit). */
export function portalCtx(req: Request, accountId?: string): RCtx {
  const tenantId = tenantIdOf(req);
  const base = systemCtx(req.services, tenantId);
  return {
    ...base,
    audit: (e) =>
      auditNow(req, {
        ...e,
        tenantId,
        userId: null,
        after: { ...(e.after as Record<string, unknown> | undefined), actor: 'guest', accountId },
      } as never),
  };
}

/**
 * Loads the guest behind the portal token. The guest id always comes from the account (never from
 * the client): this is the `guest_id = self` policy (doc 05 §1) every portal query builds on.
 */
export async function portalSession(req: Request): Promise<PortalSession> {
  const auth = req.auth;
  if (!auth || auth.scope !== 'portal') throw unauthenticated();
  const tenantId = tenantIdOf(req);
  if (auth.tenantId !== tenantId) throw new AppError('TENANT_MISMATCH');
  const account = await req.services.db.guestAccount.findFirst({
    where: { id: auth.userId, isActive: true },
    select: { id: true, guestId: true, locale: true, guest: { select: { anonymizedAt: true } } },
  });
  if (!account || account.guest.anonymizedAt) throw unauthenticated('Account not found');
  return {
    req,
    ctx: portalCtx(req, account.id),
    tenantId,
    accountId: account.id,
    guestId: account.guestId,
    locale: account.locale,
  };
}

/** Optional session: undefined for an anonymous visitor (guest checkout). */
export async function optionalSession(req: Request): Promise<PortalSession | undefined> {
  if (!req.auth) return undefined;
  return portalSession(req);
}

export const hasFeature = (services: Services, tenantId: string, key: string) =>
  services.entitlements.has(tenantId, key);

export async function assertFeature(services: Services, tenantId: string, key: string) {
  if (!(await hasFeature(services, tenantId, key)))
    throw new AppError('FEATURE_NOT_IN_PLAN', undefined, {
      detail: `Feature ${key} is not included in this hotel's plan`,
      meta: { feature: key },
    });
}

export const setting = <T>(
  ctx: RCtx,
  def: { key: string; default: T },
  propertyId?: string,
): Promise<T> =>
  ctx.services.settings.get(def as never, {
    tenantId: ctx.tenantId,
    ...(propertyId ? { propertyId } : {}),
  }) as Promise<T>;

/** Not found, never "forbidden": the portal does not reveal other guests' records. */
export const notYours = (what: string) =>
  new AppError('NOT_FOUND', undefined, { detail: `${what} not found` });

