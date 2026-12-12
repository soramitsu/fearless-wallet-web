// Like sidePanelMessages.ts, these stay outside translation.json until reviewed Akkadian and Egyptian translations
// exist: those locales read the English text through the fallback. Registered at locale initialization: the sound
// switch is in Settings and the arrival toast can show on any wallet screen.
const en = {
  swapProgress: {
    title: 'Swap in progress',
    preparing: 'Preparing your swap',
    quote: 'Checking the latest quote',
    fee: 'Checking the network fee',
    balances: 'Checking token balances',
    signing: 'Signing and sending the swap',
    queued: 'Swap signed and queued',
    broadcast: 'Waiting for a block',
    sent: 'Sent to SORA',
    inBlock: 'Waiting for final confirmation',
    included: 'In a block',
    retracted: 'Waiting for a new block',
    blockChanged: 'Block changed',
    elapsed: '{time} elapsed',
  },
  feel: {
    soundEffects: 'Sound effects',
    soundEffectsDescription: 'A short sound when a transfer is sent and when tokens arrive',
    received: 'Tokens received',
    receivedAmount: '+{amount} {symbol}',
    receivedMore: '+{amount} {symbol} and {count} more',
  },
};

const ru: typeof en = {
  swapProgress: {
    title: 'Идёт обмен',
    preparing: 'Подготовка обмена',
    quote: 'Проверка курса обмена',
    fee: 'Проверка комиссии сети',
    balances: 'Проверка балансов токенов',
    signing: 'Подписание и отправка',
    queued: 'Обмен подписан и в очереди',
    broadcast: 'Ожидание включения в блок',
    sent: 'В сети SORA',
    inBlock: 'Ожидание подтверждения',
    included: 'Включено в блок',
    retracted: 'Ожидание нового блока',
    blockChanged: 'Блок изменился',
    elapsed: 'Прошло {time}',
  },
  feel: {
    soundEffects: 'Звуковые эффекты',
    soundEffectsDescription: 'Короткий звук, когда перевод отправлен и когда приходят токены',
    received: 'Токены получены',
    receivedAmount: '+{amount} {symbol}',
    receivedMore: '+{amount} {symbol} и ещё {count}',
  },
};

export const feelMessages = { 'en-EN': en, 'ru-RU': ru } as const;
