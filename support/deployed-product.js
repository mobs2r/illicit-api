'use strict';

// Identity of THIS deployment. Vandambash and Vandamebash each ship their own
// copy of this file. Do not point two products at one database or one OAuth app.
module.exports = {
  id: 'vandambash',
  name: 'Vandambash',
  mark: 'VANDAMBASH',
  domain: 'vandambash.com',
  canonicalOrigin: 'https://vandambash.com',
  apexOrigin: 'https://vandambash.com',
  wwwOrigin: 'https://www.vandambash.com',
  httpsHosts: ['vandambash.com', 'www.vandambash.com'],
  htmlLang: 'ru',
  defaultLocale: 'ru',
  locales: ['ru'],
  preferredLanguages: 'ru',
  ogLocale: 'ru_RU',
  languageStorageKey: 'vandambash_language',
  sessionCookieName: 'vandambash.sid',
  sessionTokenCookie: 'vandambash_session_token',
  adultSessionCookie: 'vandambash_adult_session',
  authReturnCookie: 'vandambash_auth_return_to',
  signInProviders: ['steam', 'vk', 'yandex', 'telegram'],
  retiredSurfaces: ['art', 'guide', 'donations', 'legal'],
  iconSet: 'vandambash',
  palette: {
    background: '#070A12',
    widget: '#101622',
    titlebar: '#162033',
    panel: '#121826',
    structure: '#1E4B8C',
    accent: '#E23D33',
    accentRgb: '226, 61, 51',
    homeAccent: '#d6e4ff',
    theme: '#16386b',
    mark: '#E23D33'
  },
  title: 'Vandambash — чат и аркада',
  description: 'Vandambash — отдельный чат, аркада, кошелёк и профили. Интерфейс на русском.',
  manifestName: 'Vandambash — чат и аркада',
  shellPhrases: {
    'OMERTA is roomiest on desktop. Rotate your phone for larger Arcade controls; core features remain available in portrait.': 'Vandambash удобнее на компьютере. Поверните телефон, чтобы увеличить управление аркадой; основные функции работают и в портретной ориентации.',
    'New here? Create an account above, then link your services in Settings.': 'Впервые здесь? Создайте аккаунт выше, затем привяжите сервисы в Настройках.',
    'Sign in with a connected service': 'Войти через сервис',
    'Your connected accounts': 'Ваши подключённые аккаунты',
    'Sign in with ': 'Войти через ',
    'Connected: ': 'Подключено: ',
    'One coin, many worlds. You are here.': 'Одна монета, разные миры. Вы здесь.',
    'OMERTA · An Illicit Corporation service': 'VANDAMBASH · сервис Illicit Corporation',
    'Your profile': 'Ваш профиль',
    'Change your avatar': 'Сменить аватар',
    'This account is suspended from interactive features.': 'Этот аккаунт отстранён от интерактивных функций.',
    'Unlink Cod.City and permanently delete its stats, achievements, matches, and notifications from omerta.chat? Your Cod.City items and level stay in your inventory.': 'Отвязать Cod.City и навсегда удалить его статистику, достижения, матчи и уведомления из Vandambash? Предметы и уровень Cod.City останутся в инвентаре.',
    'Server timing and reset status': 'Время сервера и сброс',
    'Connections could not load. Reopen settings to retry.': 'Не удалось загрузить подключения. Откройте настройки ещё раз.'
  },
  phrases: {
    ru: {
      'Welcome to Omerta Chat!': 'Добро пожаловать в Vandambash!',
      'Sign in with a connected service': 'Войти через сервис',
      'Your connected accounts': 'Ваши подключённые аккаунты',
      'Your profile': 'Ваш профиль',
      'Change your avatar': 'Сменить аватар',
      'New here? Create an account above, then link your services in Settings.': 'Впервые здесь? Создайте аккаунт выше, затем привяжите сервисы в Настройках.',
      'One coin, many worlds. You are here.': 'Одна монета, разные миры. Вы здесь.',
      'Server timing and reset status': 'Время сервера и сброс',
      'Connections could not load. Reopen settings to retry.': 'Не удалось загрузить подключения. Откройте настройки ещё раз.',
      'This account is suspended from interactive features.': 'Этот аккаунт отстранён от интерактивных функций.'
    }
  },
  messages: {
    recoveryEmailSubjectVerify: 'Подтвердите резервную почту {name}',
    recoveryEmailSubjectReset: 'Сброс пароля {name}',
    recoveryEmailTextVerify: 'Код подтверждения резервной почты {name}: {code}. Он действует 15 минут. Если вы не запрашивали код, проигнорируйте это письмо.',
    recoveryEmailTextReset: 'Для аккаунта {name} запрошен сброс пароля. Откройте ссылку в течение {minutes} минут: {url}\n\nЕсли вы не запрашивали сброс, проигнорируйте это письмо.',
    recoveryEmailHtmlVerify: '<p>Код подтверждения резервной почты {name}:</p><p><strong>{code}</strong></p><p>Действует 15 минут. Если вы не запрашивали код, проигнорируйте это письмо.</p>',
    recoveryEmailHtmlReset: '<p>Для аккаунта {name} запрошен сброс пароля.</p><p><a href="{url}">Сбросить пароль</a> в течение {minutes} минут.</p><p>Если вы не запрашивали сброс, проигнорируйте это письмо.</p>',
    recoverySms: 'Код сброса пароля {name}: {code}. Действует {minutes} минут.',
    phoneSms: 'Код подтверждения телефона {name}: {code}. Действует {minutes} минут.',
    totpIssuer: 'Vandambash',
    frontendMissingTitle: 'Нет интерфейса Vandambash',
    frontendMissingHeader: '⚡ VANDAMBASH',
    frontendMissingBody: 'API работает, но в этой поставке нет index.html. Положите index.html рядом с server.js и задеплойте снова.',
    notFoundTitle: '404 | Vandambash',
    telegramWaiting: 'Завершаем вход через Telegram…'
  },
  embed: {
    title: 'Vandambash — чат и аркада',
    description: 'Открыть Vandambash: чат, аркада, профили и инвентарь.',
    iframeTitle: 'Vandambash: аркада, инвентарь, профили и чат',
    openLabel: 'Открыть Vandambash',
    sectionLabel: 'Приложение Vandambash: аркада и чат'
  }
};
