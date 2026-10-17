'use strict';

// Identity of THIS deployment. Vandambash and Vandamebash each ship their own
// copy of this file. Do not point two products at one database or one OAuth app.
module.exports = {
  id: 'vandamebash',
  name: 'Vandamebash',
  mark: 'VANDAMEBASH',
  domain: 'vandamebash.com',
  canonicalOrigin: 'https://vandamebash.com',
  apexOrigin: 'https://vandamebash.com',
  wwwOrigin: 'https://www.vandamebash.com',
  httpsHosts: ['vandamebash.com', 'www.vandamebash.com'],
  htmlLang: 'uk',
  defaultLocale: 'uk',
  locales: ['uk', 'en'],
  preferredLanguages: 'uk, en',
  ogLocale: 'uk_UA',
  languageStorageKey: 'vandamebash_language',
  sessionCookieName: 'vandamebash.sid',
  sessionTokenCookie: 'vandamebash_session_token',
  adultSessionCookie: 'vandamebash_adult_session',
  authReturnCookie: 'vandamebash_auth_return_to',
  signInProviders: ['steam', 'google', 'discord', 'telegram'],
  retiredSurfaces: ['art', 'guide', 'donations', 'legal'],
  iconSet: 'vandamebash',
  palette: {
    background: '#071018',
    widget: '#0c1828',
    titlebar: '#123056',
    panel: '#102033',
    structure: '#1B4F8A',
    accent: '#F5C518',
    accentRgb: '245, 197, 24',
    homeAccent: '#ffe56a',
    theme: '#1B4F8A',
    mark: '#F5C518'
  },
  title: 'Vandamebash — чат і аркада',
  description: 'Vandamebash — окремий чат, аркада, гаманець і профілі. Українська за замовчуванням, англійська поруч.',
  manifestName: 'Vandamebash — чат і аркада',
  shellPhrases: {
    'OMERTA is roomiest on desktop. Rotate your phone for larger Arcade controls; core features remain available in portrait.': 'Vandamebash зручніше на комп’ютері. Поверніть телефон, щоб збільшити керування аркадою; основні функції працюють і в портретній орієнтації.',
    'New here? Create an account above, then link your services in Settings.': 'Уперше тут? Створіть обліковий запис вище, потім прив’яжіть сервіси в Налаштуваннях.',
    'Sign in with a connected service': 'Увійти через сервіс',
    'Your connected accounts': 'Ваші підключені облікові записи',
    'Sign in with ': 'Увійти через ',
    'Connected: ': 'Підключено: ',
    'One coin, many worlds. You are here.': 'Одна монета, різні світи. Ви тут.',
    'OMERTA · An Illicit Corporation service': 'VANDAMEBASH · сервіс Illicit Corporation',
    'Your profile': 'Ваш профіль',
    'Change your avatar': 'Змінити аватар',
    'This account is suspended from interactive features.': 'Цей обліковий запис відсторонено від інтерактивних функцій.',
    'Unlink Cod.City and permanently delete its stats, achievements, matches, and notifications from omerta.chat? Your Cod.City items and level stay in your inventory.': 'Відв’язати Cod.City і назавжди видалити його статистику, досягнення, матчі та сповіщення з Vandamebash? Предмети й рівень Cod.City залишаться в інвентарі.',
    'Server timing and reset status': 'Час сервера і скидання',
    'Connections could not load. Reopen settings to retry.': 'Не вдалося завантажити підключення. Відкрийте налаштування ще раз.'
  },
  phrases: {
    uk: {
      'Welcome to Omerta Chat!': 'Ласкаво просимо до Vandamebash!',
      'Sign in with a connected service': 'Увійти через сервіс',
      'Your connected accounts': 'Ваші підключені облікові записи',
      'Your profile': 'Ваш профіль',
      'Change your avatar': 'Змінити аватар',
      'New here? Create an account above, then link your services in Settings.': 'Уперше тут? Створіть обліковий запис вище, потім прив’яжіть сервіси в Налаштуваннях.',
      'One coin, many worlds. You are here.': 'Одна монета, різні світи. Ви тут.',
      'Server timing and reset status': 'Час сервера і скидання',
      'Connections could not load. Reopen settings to retry.': 'Не вдалося завантажити підключення. Відкрийте налаштування ще раз.',
      'This account is suspended from interactive features.': 'Цей обліковий запис відсторонено від інтерактивних функцій.'
    },
    en: {
      'Welcome to Omerta Chat!': 'Welcome to Vandamebash!'
    }
  },
  messages: {
    recoveryEmailSubjectVerify: 'Підтвердьте резервну пошту {name}',
    recoveryEmailSubjectReset: 'Скидання пароля {name}',
    recoveryEmailTextVerify: 'Код підтвердження резервної пошти {name}: {code}. Він діє 15 хвилин. Якщо ви не запитували код, проігноруйте цей лист.',
    recoveryEmailTextReset: 'Для облікового запису {name} запитано скидання пароля. Відкрийте посилання протягом {minutes} хвилин: {url}\n\nЯкщо ви не запитували скидання, проігноруйте цей лист.',
    recoveryEmailHtmlVerify: '<p>Код підтвердження резервної пошти {name}:</p><p><strong>{code}</strong></p><p>Діє 15 хвилин. Якщо ви не запитували код, проігноруйте цей лист.</p>',
    recoveryEmailHtmlReset: '<p>Для облікового запису {name} запитано скидання пароля.</p><p><a href="{url}">Скинути пароль</a> протягом {minutes} хвилин.</p><p>Якщо ви не запитували скидання, проігноруйте цей лист.</p>',
    recoverySms: 'Код скидання пароля {name}: {code}. Діє {minutes} хвилин.',
    phoneSms: 'Код підтвердження телефону {name}: {code}. Діє {minutes} хвилин.',
    totpIssuer: 'Vandamebash',
    frontendMissingTitle: 'Немає інтерфейсу Vandamebash',
    frontendMissingHeader: '⚡ VANDAMEBASH',
    frontendMissingBody: 'API працює, але в цій поставці немає index.html. Покладіть index.html поруч із server.js і задеплойте знову.',
    notFoundTitle: '404 | Vandamebash',
    telegramWaiting: 'Завершуємо вхід через Telegram…'
  },
  embed: {
    title: 'Vandamebash — чат і аркада',
    description: 'Відкрити Vandamebash: чат, аркада, профілі та інвентар.',
    iframeTitle: 'Vandamebash: аркада, інвентар, профілі та чат',
    openLabel: 'Відкрити Vandamebash',
    sectionLabel: 'Застосунок Vandamebash: аркада і чат'
  }
};
