import type { Ctx, Tx } from './common.js';

/** Appointment whose treatment was performed (products of its recipe leave the spa store). */
export interface SpaStockRef {
  id: string;
  propertyId: string;
  serviceId: string;
  label: string;
}

/** Consumption of the products of a treatment (L12 stock lot plugs it, see inventory/hooks). */
export type SpaStockHook = (ctx: Ctx, tx: Tx, appointment: SpaStockRef) => Promise<void>;

let hook: SpaStockHook | null = null;

export function setSpaStockHook(fn: SpaStockHook | null): void {
  hook = fn;
}

export async function spaStockOnCompleted(ctx: Ctx, tx: Tx, a: SpaStockRef): Promise<void> {
  if (hook) await hook(ctx, tx, a);
}
