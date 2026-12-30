import { afterEach, describe, expect, it, vi } from 'vitest';
import { startWallet } from '@/bootstrap/startup';
import { startupCopy } from '@/bootstrap/startupCopy';
import en from '@/locales/en/translation.json';
import ru from '@/locales/ru/translation.json';

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the startup surface copy', () => {
  it('says what translation.json says', () => {
    for (const [copy, catalog] of [
      [startupCopy.en, en.ux],
      [startupCopy.ru, ru.ux],
    ] as const) {
      for (const [key, text] of Object.entries(copy)) expect(text, key).toBe(catalog[key as keyof typeof catalog]);
    }
  });

  it('greets a Russian browser in Russian and any other in English', async () => {
    for (const [language, copy] of [
      ['ru-RU', startupCopy.ru],
      ['de-DE', startupCopy.en],
    ] as const) {
      vi.stubGlobal('navigator', { ...navigator, language });
      let surfaceText = '';

      await startWallet(async () => ({
        mountApplication: async () => {
          surfaceText = document.querySelector('[data-testid="walletStartup"]')?.textContent ?? '';
        },
      }));

      expect(surfaceText).toContain(copy.startingWallet);
      vi.unstubAllGlobals();
    }
  });
});
