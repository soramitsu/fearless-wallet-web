import type { Lang } from './languages';

const en = {
  assets: {
    tonMemo: 'Memo (optional)',
    tonMemoHint: 'Exchanges use a memo to credit your deposit. If you were given one, enter it exactly.',
    tonMemoReview: 'Memo',
    tonMemoRequired: 'This address needs a memo',
    tonMemoRequiredHint: 'The recipient credits payments only by their memo. Enter the memo they gave you.',
    tonMemoTooLong: 'The memo is too long',
    tonRecipientRequiresMemo: 'The recipient credits payments only by their memo. Add it and try again. Nothing was sent.',
  },
};

const ru: typeof en = {
  assets: {
    tonMemo: 'Комментарий (memo), необязательно',
    tonMemoHint: 'Биржи зачисляют депозит по комментарию (memo). Если вам его дали, введите его точно.',
    tonMemoReview: 'Комментарий (memo)',
    tonMemoRequired: 'Для этого адреса нужен комментарий',
    tonMemoRequiredHint: 'Получатель зачисляет платежи только по комментарию (memo). Введите тот, который вам дали.',
    tonMemoTooLong: 'Комментарий слишком длинный',
    tonRecipientRequiresMemo: 'Получатель зачисляет платежи только по комментарию (memo). Добавьте его и повторите. Средства не отправлены.',
  },
};

export const tonTransferMessages = {
  'en-EN': en,
  'ru-RU': ru,
  'egy-Egyp': en,
  'akk-Xsux-x-old': en,
} satisfies Record<Lang, typeof en>;
