// Use the existing English fallback for catalogs that do not yet have reviewed translations.
const en = {
  stakingRewards: {
    singleClaim: 'This network pays one reward at a time. Choose a reward to review its fee.',
    claimSelected: 'Review selected reward',
    validator: 'Validator',
    page: 'Era {era} · Page {page}',
    noDestination: 'Choose a rewards destination in My Stake before claiming. You may need to switch to the controller wallet.',
    empty: 'There are no rewards to claim right now.',
    unavailable: 'Could not load pending rewards. Try again.',
    comparisonUnavailable: 'A price is unavailable. Compare the reward and the network fee before continuing.',
    equalFee: 'The estimated reward and network fee have the same value.',
  },
};

const ru: typeof en = {
  stakingRewards: {
    singleClaim: 'В этой сети награды можно получать только по одной. Выберите награду, чтобы узнать комиссию.',
    claimSelected: 'Проверить награду',
    validator: 'Валидатор',
    page: 'Эра {era} · Страница {page}',
    noDestination: 'Перед получением наград выберите адрес для выплат в разделе «Мой стейкинг». Возможно, потребуется перейти в кошелёк контроллера.',
    empty: 'Сейчас нет наград к получению.',
    unavailable: 'Не удалось загрузить ожидаемые награды. Повторите попытку.',
    comparisonUnavailable: 'Цена недоступна. Сравните награду и комиссию сети, прежде чем продолжить.',
    equalFee: 'Расчётная стоимость награды равна комиссии сети.',
  },
};

export const stakingRewardMessages = { 'en-EN': en, 'ru-RU': ru } as const;
