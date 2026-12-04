import { useSite } from '../api/portal';
import { useTenantBranding } from '../branding';

export interface HotelContact {
  address: string | null;
  phone: string | null;
  email: string | null;
  checkinTime: string | null;
  checkoutTime: string | null;
}

/**
 * Contact details of the hotel: always the tenant's own (branding contact first, then the
 * property record of the storefront). Never a placeholder from another hotel.
 */
export function useContact(): HotelContact {
  const branding = useTenantBranding();
  const { site } = useSite();
  const c = branding.contact;
  const h = site?.hotel;
  const property = [h?.address, h?.city].filter(Boolean).join(', ');
  return {
    address: c?.address || property || null,
    phone: c?.phone || h?.phone || null,
    email: c?.email || h?.email || null,
    checkinTime: h?.checkinTime ?? null,
    checkoutTime: h?.checkoutTime ?? null,
  };
}
