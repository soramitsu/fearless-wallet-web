import type { Lang } from './languages';

const en = {
  assets: {
    solanaSplitPayment: 'This payment combines {accounts} token accounts in one transaction. View amounts and addresses.',
    solanaSourceLimit: 'A payment can use up to 16 token accounts. Use Max to see how much you can send at once.',
    solanaPlanChanged: 'The token accounts or amounts changed. Review the payment again. Nothing was sent.',
  },
};

const ru: typeof en = {
  assets: {
    solanaSplitPayment: 'Токены будут отправлены с нескольких счетов ({accounts}) одной транзакцией. Показать суммы и адреса.',
    solanaSourceLimit: 'В одном платеже можно использовать до 16 счетов токена. Нажмите «Макс.», чтобы узнать доступную сумму.',
    solanaPlanChanged: 'Счета токена или суммы изменились. Проверьте платёж ещё раз. Средства не отправлены.',
  },
};

export const solanaTransferMessages = {
  'en-EN': en,
  'ru-RU': ru,
  'egy-Egyp': en,
  'akk-Xsux-x-old': en,
} satisfies Record<Lang, typeof en>;
