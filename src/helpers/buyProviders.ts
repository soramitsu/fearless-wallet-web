import type { ExtensionStore } from '@/stores/extension';

// MoonPay's December 23 notice specifies January 8 without a time zone.
const EEA_BUY_CUTOFF = Date.UTC(2027, 0, 8);
const EEA_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU',
  'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

export function moonPayBuyAvailability(asset: string, trustedCountryCode: string | null, now = Date.now()) {
  const symbol = asset?.trim().toUpperCase();
  if (now < EEA_BUY_CUTOFF || (symbol !== 'USDT' && symbol !== 'PYUSD')) return 'available';

  const country = trustedCountryCode?.trim().toUpperCase();
  if (!country || !/^[A-Z]{2}$/.test(country)) return 'notice';

  return EEA_COUNTRIES.has(country) ? 'restricted' : 'available';
}

export function availableBuyProviders(
  providers: readonly string[],
  asset: string,
  store: Pick<ExtensionStore, 'features' | 'trustedBuyCountryCode'>
) {
  return providers.filter((provider) => {
    if (!store.features?.fiat[provider]) return false;
    return provider !== 'moonpay' || moonPayBuyAvailability(asset, store.trustedBuyCountryCode) !== 'restricted';
  });
}
