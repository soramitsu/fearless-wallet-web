import type { Lang } from './languages';

// Keep address-linking warnings available before the Send screen mounts.
// Use the English wording explicitly until reviewed Egyptian and Akkadian
// translations are available. Leave the script-specific base catalogs intact.
const en = {
  assets: {
    bitcoinOlderAddresses: 'Older Bitcoin addresses',
    bitcoinRecoveryPrivacy:
      'Your Bitcoin provider will see the additional addresses for this wallet and network. Spending these coins together can link the addresses. Receive and change addresses stay native SegWit.',
    bitcoinScanWrapped: 'Scan wrapped SegWit addresses (BIP49)',
    bitcoinRecoveryUpdating: 'Updating Bitcoin balance…',
    bitcoinRecoveryError: 'Could not read or save this setting. Reopen the wallet and try again.',
    bitcoinRecoveryRefreshError: 'Setting saved. Refresh your balance to see the change.',
    bitcoinRecoverySpend: 'This payment may combine native and wrapped SegWit coins and link their addresses.',
  },
};

const ru: typeof en = {
  assets: {
    bitcoinOlderAddresses: 'Старые адреса Bitcoin',
    bitcoinRecoveryPrivacy:
      'Провайдер Bitcoin увидит дополнительные адреса этого кошелька в выбранной сети. Совместная трата монет может связать эти адреса. Для получения и сдачи по-прежнему используется нативный SegWit.',
    bitcoinScanWrapped: 'Проверять адреса SegWit в P2SH (BIP49)',
    bitcoinRecoveryUpdating: 'Обновляем баланс Bitcoin…',
    bitcoinRecoveryError: 'Не удалось прочитать или сохранить настройку. Откройте кошелёк заново и повторите попытку.',
    bitcoinRecoveryRefreshError: 'Настройка сохранена. Обновите баланс, чтобы увидеть изменения.',
    bitcoinRecoverySpend: 'Платёж может объединить монеты с адресов SegWit и SegWit в P2SH и связать эти адреса.',
  },
};

export const bitcoinRecoveryMessages = {
  'en-EN': en,
  'ru-RU': ru,
  'egy-Egyp': en,
  'akk-Xsux-x-old': en,
} satisfies Record<Lang, typeof en>;
