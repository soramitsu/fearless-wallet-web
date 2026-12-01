// What the startup surface says before the wallet's translations load (startup.ts). These are the `ux` strings of
// locales/en and locales/ru translation.json, copied: importing those files here put both whole catalogs (~160 KB) in
// the popup's first script, ahead of its first paint. popup-startup-copy.spec.ts keeps the copies equal.
export const startupCopy = {
  en: {
    startingWallet: 'Starting your wallet…',
    retry: 'Try again',
    storageUnavailable: 'Your wallet data could not be read. Nothing was changed. Please try again.',
    startupUnavailable: 'Your wallet could not start. Check your connection and try again.',
  },
  ru: {
    startingWallet: 'Запускаем кошелёк…',
    retry: 'Повторить',
    storageUnavailable: 'Не удалось прочитать данные кошелька. Ничего не изменено. Попробуйте ещё раз.',
    startupUnavailable: 'Не удалось запустить кошелёк. Проверьте соединение и попробуйте ещё раз.',
  },
} as const;
