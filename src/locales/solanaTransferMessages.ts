import type { Lang } from './languages';

const en = {
  assets: {
    solanaSplitPayment: 'This payment combines {accounts} token accounts in one transaction. View amounts and addresses.',
    solanaSourceLimit: 'A payment can use up to 16 token accounts. Use Max to see how much you can send at once.',
    solanaPlanChanged: 'The token accounts or amounts changed. Review the payment again. Nothing was sent.',
    unsupportedSolanaTokenTransfer: "The wallet could not confirm this token's rules on the network, so it cannot be sent. Nothing was sent.",
    solanaTokenTransferFee: 'This token takes a fee out of every transfer. Fearless cannot send it yet. Nothing was sent.',
    solanaTokenTransferHook: "This token runs its issuer's own program on every transfer. Fearless cannot send it yet. Nothing was sent.",
    solanaTokenPaused: 'The issuer has paused transfers of this token. Nothing was sent.',
    solanaTokenNonTransferable: 'This token is tied to your account and cannot be transferred.',
    solanaTokenScaledAmount: 'The amount shown for this token is not the amount a transfer moves. Fearless cannot send it yet. Nothing was sent.',
    solanaTokenRuleUnknown: 'This token has a rule that Fearless does not support yet. Nothing was sent.',
    solanaTokenRecipientNotApproved: "The token's issuer must approve the recipient's account first. Nothing was sent.",
    solanaRecipientRequiresMemo: 'The recipient takes this token only with a memo, which Fearless cannot add yet. Nothing was sent.',
  },
};

const ru: typeof en = {
  assets: {
    solanaSplitPayment: 'Токены будут отправлены с нескольких счетов ({accounts}) одной транзакцией. Показать суммы и адреса.',
    solanaSourceLimit: 'В одном платеже можно использовать до 16 счетов токена. Нажмите «Макс.», чтобы узнать доступную сумму.',
    solanaPlanChanged: 'Счета токена или суммы изменились. Проверьте платёж ещё раз. Средства не отправлены.',
    unsupportedSolanaTokenTransfer: 'Кошелёк не смог проверить правила этого токена в сети, поэтому отправить его нельзя. Средства не отправлены.',
    solanaTokenTransferFee: 'Этот токен удерживает комиссию с каждого перевода. Fearless пока не может его отправить. Средства не отправлены.',
    solanaTokenTransferHook: 'При каждом переводе этого токена запускается программа эмитента. Fearless пока не может его отправить. Средства не отправлены.',
    solanaTokenPaused: 'Эмитент приостановил переводы этого токена. Средства не отправлены.',
    solanaTokenNonTransferable: 'Этот токен привязан к вашему счёту, и перевести его нельзя.',
    solanaTokenScaledAmount: 'Показанная сумма этого токена отличается от суммы перевода в сети. Fearless пока не может его отправить. Средства не отправлены.',
    solanaTokenRuleUnknown: 'У этого токена есть правило, которое Fearless пока не поддерживает. Средства не отправлены.',
    solanaTokenRecipientNotApproved: 'Сначала эмитент токена должен одобрить счёт получателя. Средства не отправлены.',
    solanaRecipientRequiresMemo: 'Получатель принимает этот токен только с комментарием (memo), а Fearless пока не может его добавить. Средства не отправлены.',
  },
};

export const solanaTransferMessages = {
  'en-EN': en,
  'ru-RU': ru,
  'egy-Egyp': en,
  'akk-Xsux-x-old': en,
} satisfies Record<Lang, typeof en>;
