/* First-party interface translations. Never translate account data or input values. */
(function () {
  'use strict';
  const languages = { en: 'English', 'fr-CA': 'Français (Canada)', es: 'Español', de: 'Deutsch', ru: 'Русский', 'zh-Hans': '简体中文', ja: '日本語' };
  const columns = ['en', 'fr-CA', 'es', 'de', 'ru', 'zh-Hans', 'ja'];
  const rows = [
    ['Navigation', 'Navigation', 'Navegación', 'Navigation', 'Навигация', '导航', 'ナビゲーション'],
    ['Games', 'Jeux', 'Juegos', 'Spiele', 'Игры', '游戏', 'ゲーム'],
    ['Music', 'Musique', 'Música', 'Musik', 'Музыка', '音乐', '音楽'],
    ['Music + radio', 'Musique et radio', 'Música y radio', 'Musik und Radio', 'Музыка и радио', '音乐与电台', '音楽とラジオ'],
    ['Profiles', 'Profils', 'Perfiles', 'Profile', 'Профили', '个人资料', 'プロフィール'],
    ['Shop', 'Boutique', 'Tienda', 'Shop', 'Магазин', '商店', 'ショップ'],
    ['Inventory', 'Inventaire', 'Inventario', 'Inventar', 'Инвентарь', '库存', 'インベントリ'],
    ['Item Wiki', 'Wiki des objets', 'Wiki de objetos', 'Gegenstands-Wiki', 'Вики предметов', '物品百科', 'アイテムWiki'],
    ['Market', 'Marché', 'Mercado', 'Markt', 'Рынок', '市场', 'マーケット'],
    ['Player Market', 'Marché des joueurs', 'Mercado de jugadores', 'Spielermarkt', 'Рынок игроков', '玩家市场', 'プレイヤーマーケット'],
    ['Art', 'Art', 'Arte', 'Kunst', 'Искусство', '艺术', 'アート'],
    ['Integration Downloads', 'Téléchargements', 'Descargas de integraciones', 'Integrationsdownloads', 'Загрузки интеграций', '集成下载', '連携ツールのダウンロード'],
    ['Donations', 'Dons', 'Donaciones', 'Spenden', 'Пожертвования', '捐赠', '寄付'],
    ['Legal + Info', 'Conditions et renseignements', 'Información legal', 'Rechtliches und Infos', 'Правовая информация', '法律与信息', '規約と情報'],
    ['Quick Find', 'Recherche rapide', 'Búsqueda rápida', 'Schnellsuche', 'Быстрый поиск', '快速查找', 'クイック検索'],
    ['Open Quick Find', 'Ouvrir la recherche rapide', 'Abrir búsqueda rápida', 'Schnellsuche öffnen', 'Открыть быстрый поиск', '打开快速查找', 'クイック検索を開く'],
    ['Close Quick Find', 'Fermer la recherche rapide', 'Cerrar búsqueda rápida', 'Schnellsuche schließen', 'Закрыть быстрый поиск', '关闭快速查找', 'クイック検索を閉じる'],
    ['Go to a section or run an action', 'Aller à une section ou lancer une action', 'Ir a una sección o ejecutar una acción', 'Bereich öffnen oder Aktion ausführen', 'Перейти в раздел или выполнить действие', '前往版块或执行操作', 'セクションに移動、または操作を実行'],
    ['Find a site or integration', 'Trouver un site ou une intégration', 'Buscar un sitio o integración', 'Website oder Integration suchen', 'Найти сайт или интеграцию', '查找网站或集成', 'サイトや連携サービスを検索'],
    ['All', 'Tout', 'Todo', 'Alle', 'Все', '全部', 'すべて'],
    ['Active', 'Actif', 'Activo', 'Aktiv', 'Активно', '可用', '有効'],
    ['Disabled', 'Désactivé', 'Desactivado', 'Deaktiviert', 'Отключено', '已停用', '無効'],
    ['Former', 'Ancien', 'Anterior', 'Ehemalig', 'Ранее', '历史', '過去'],
    ['Clear', 'Effacer', 'Borrar', 'Zurücksetzen', 'Очистить', '清除', 'クリア'],
    ['Recent', 'Récent', 'Reciente', 'Zuletzt', 'Недавние', '最近', '最近使用した項目'],
    ['Go to', 'Aller à', 'Ir a', 'Gehe zu', 'Перейти', '前往', '移動先'],
    ['Actions', 'Actions', 'Acciones', 'Aktionen', 'Действия', '操作', '操作'],
    ['Arcade tools', 'Outils de jeu', 'Herramientas de arcade', 'Arcade-Werkzeuge', 'Инструменты аркады', '游戏工具', 'アーケードツール'],
    ['Navigation tools', 'Outils de navigation', 'Herramientas de navegación', 'Navigationswerkzeuge', 'Инструменты навигации', '导航工具', 'ナビゲーションツール'],
    ['Inventory tools', 'Outils d’inventaire', 'Herramientas de inventario', 'Inventarwerkzeuge', 'Инструменты инвентаря', '库存工具', 'インベントリツール'],
    ['No matching section or action.', 'Aucune section ni action correspondante.', 'No hay secciones ni acciones coincidentes.', 'Kein passender Bereich und keine passende Aktion.', 'Подходящих разделов или действий нет.', '没有匹配的版块或操作。', '該当するセクションや操作はありません。'],
    ['Open', 'Ouvrir', 'Abrir', 'Öffnen', 'Открыть', '打开', '開く'],
    ['Close', 'Fermer', 'Cerrar', 'Schließen', 'Закрыть', '关闭', '閉じる'],
    ['Move', 'Déplacer', 'Mover', 'Bewegen', 'Перемещение', '移动', '移動'],
    ['Settings', 'Paramètres', 'Configuración', 'Einstellungen', 'Настройки', '设置', '設定'],
    ['Open settings', 'Ouvrir les paramètres', 'Abrir configuración', 'Einstellungen öffnen', 'Открыть настройки', '打开设置', '設定を開く'],
    ['Save', 'Enregistrer', 'Guardar', 'Speichern', 'Сохранить', '保存', '保存'],
    ['Save Settings', 'Enregistrer les paramètres', 'Guardar configuración', 'Einstellungen speichern', 'Сохранить настройки', '保存设置', '設定を保存'],
    ['Cancel', 'Annuler', 'Cancelar', 'Abbrechen', 'Отмена', '取消', 'キャンセル'],
    ['Sign In', 'Se connecter', 'Iniciar sesión', 'Anmelden', 'Войти', '登录', 'ログイン'],
    ['Sign Out', 'Se déconnecter', 'Cerrar sesión', 'Abmelden', 'Выйти', '退出登录', 'ログアウト'],
    ['Create Account', 'Créer un compte', 'Crear cuenta', 'Konto erstellen', 'Создать аккаунт', '创建账号', 'アカウント作成'],
    ['Buy', 'Acheter', 'Comprar', 'Kaufen', 'Купить', '购买', '購入'],
    ['Buy Another', 'En acheter un autre', 'Comprar otro', 'Weiteres kaufen', 'Купить ещё', '再次购买', 'もう一つ購入'],
    ['Sell', 'Vendre', 'Vender', 'Verkaufen', 'Продать', '出售', '売却'],
    ['Trade', 'Échanger', 'Intercambiar', 'Handeln', 'Обмен', '交易', 'トレード'],
    ['Send', 'Envoyer', 'Enviar', 'Senden', 'Отправить', '发送', '送信'],
    ['Send Coins', 'Envoyer des pièces', 'Enviar monedas', 'Coins senden', 'Отправить монеты', '发送金币', 'コインを送る'],
    ['Daily Spin', 'Tour quotidien', 'Giro diario', 'Täglicher Dreh', 'Ежедневное вращение', '每日转盘', 'デイリースピン'],
    ['Follow', 'Suivre', 'Seguir', 'Folgen', 'Подписаться', '关注', 'フォロー'],
    ['Add Friend', 'Ajouter comme ami', 'Añadir amigo', 'Freund hinzufügen', 'Добавить в друзья', '添加好友', 'フレンド追加'],
    ['Refresh Shop', 'Actualiser la boutique', 'Actualizar tienda', 'Shop aktualisieren', 'Обновить магазин', '刷新商店', 'ショップを更新'],
    ['Refresh Inventory', 'Actualiser l’inventaire', 'Actualizar inventario', 'Inventar aktualisieren', 'Обновить инвентарь', '刷新库存', 'インベントリを更新'],
    ['Fullscreen', 'Plein écran', 'Pantalla completa', 'Vollbild', 'Полный экран', '全屏', '全画面'],
    ['Open as app', 'Ouvrir comme application', 'Abrir como aplicación', 'Als App öffnen', 'Открыть как приложение', '以应用形式打开', 'アプリとして開く'],
    ['Toggle light and dark theme', 'Changer le thème clair ou sombre', 'Cambiar tema claro u oscuro', 'Helles oder dunkles Design wechseln', 'Переключить светлую и тёмную тему', '切换浅色或深色主题', 'ライト・ダークテーマを切り替え'],
    ['Toggle sound effects', 'Activer ou désactiver les effets sonores', 'Activar o desactivar sonidos', 'Soundeffekte umschalten', 'Переключить звуковые эффекты', '切换音效', '効果音を切り替え'],
    ['Friends and trade notifications', 'Notifications d’amis et d’échanges', 'Notificaciones de amigos e intercambios', 'Freundes- und Handelsbenachrichtigungen', 'Уведомления о друзьях и обменах', '好友和交易通知', 'フレンドとトレードの通知'],
    ['COMMUNITY CHAT', 'CLAVARDAGE', 'CHAT DE LA COMUNIDAD', 'COMMUNITY-CHAT', 'ЧАТ СООБЩЕСТВА', '社区聊天', 'コミュニティチャット'],
    ['Chat message', 'Message de clavardage', 'Mensaje de chat', 'Chatnachricht', 'Сообщение чата', '聊天消息', 'チャットメッセージ'],
    ['Pop out chat', 'Ouvrir le clavardage dans une fenêtre', 'Abrir chat en otra ventana', 'Chat in eigenem Fenster öffnen', 'Открыть чат в отдельном окне', '在新窗口打开聊天', 'チャットを別ウィンドウで開く'],
    ['Dock chat', 'Réduire le clavardage', 'Acoplar chat', 'Chat andocken', 'Свернуть чат', '收起聊天', 'チャットを折りたたむ'],
    ['Open Alyx Guide', 'Ouvrir le guide Alyx', 'Abrir guía Alyx', 'Alyx-Ratgeber öffnen', 'Открыть справочник Alyx', '打开Alyx指南', 'Alyxガイドを開く'],
    ['Close guide', 'Fermer le guide', 'Cerrar guía', 'Ratgeber schließen', 'Закрыть справочник', '关闭指南', 'ガイドを閉じる'],
    ['Alyx Guide', 'Guide Alyx', 'Guía Alyx', 'Alyx-Ratgeber', 'Справочник Alyx', 'Alyx指南', 'Alyxガイド'],
    ['Message Alyx', 'Écrire à Alyx', 'Escribir a Alyx', 'Alyx schreiben', 'Написать Alyx', '向Alyx提问', 'Alyxに質問'],
    ['Message Alyx…', 'Écrire à Alyx…', 'Escribir a Alyx…', 'Alyx schreiben…', 'Написать Alyx…', '向Alyx提问…', 'Alyxに質問…'],
    ['Bio', 'Biographie', 'Biografía', 'Biografie', 'О себе', '简介', '自己紹介'],
    ['Write your profile bio...', 'Rédigez votre biographie…', 'Escribe tu biografía…', 'Schreibe deine Biografie…', 'Расскажите о себе…', '填写个人简介…', '自己紹介を入力…'],
    ['Up to 2,000 characters.', 'Jusqu’à 2 000 caractères.', 'Hasta 2000 caracteres.', 'Bis zu 2.000 Zeichen.', 'До 2000 символов.', '最多2000个字符。', '最大2,000文字。'],
    ['Avatar Source', 'Source de l’avatar', 'Origen del avatar', 'Avatar-Quelle', 'Источник аватара', '头像来源', 'アバターの取得元'],
    ['Avatar Shape', 'Forme de l’avatar', 'Forma del avatar', 'Avatar-Form', 'Форма аватара', '头像形状', 'アバターの形'],
    ['Circle', 'Cercle', 'Círculo', 'Kreis', 'Круг', '圆形', '円形'],
    ['Square', 'Carré', 'Cuadrado', 'Quadrat', 'Квадрат', '方形', '四角形'],
    ['Claimed', 'Réclamé', 'Reclamado', 'Beansprucht', 'Подтверждён', '已认领', '連携済み'],
    ['Unclaimed', 'Non réclamé', 'Sin reclamar', 'Nicht beansprucht', 'Не подтверждён', '未认领', '未連携'],
    ['Language', 'Langue', 'Idioma', 'Sprache', 'Язык', '语言', '言語'],
    ['Interface language', 'Langue de l’interface', 'Idioma de la interfaz', 'Sprache der Oberfläche', 'Язык интерфейса', '界面语言', '表示言語']
  ];
  const catalog = new Map(rows.map(row => [row[0], row]));
  const normalize = value => Object.hasOwn(languages, value) ? value : /^fr\b/i.test(value) ? 'fr-CA' : /^zh\b/i.test(value) ? 'zh-Hans' : Object.hasOwn(languages, String(value).split('-')[0]) ? String(value).split('-')[0] : 'en';
  let locale = 'en';
  try { locale = normalize(localStorage.getItem('omerta_language') || navigator.language || 'en'); } catch (_) {}
  const aliases = { 'Home': 'Navigation', 'Games and arcade': 'Games', 'Music and radio': 'Music + radio', 'Item wiki': 'Item Wiki', 'Player market': 'Player Market', 'Art gallery': 'Art', 'Integration downloads': 'Integration Downloads', 'Legal and information': 'Legal + Info', 'Open settings': 'Open Settings', 'Interface Language': 'Interface language' };
  const translate = text => locale === 'en' ? text : catalog.get(aliases[text] || text)?.[columns.indexOf(locale)] || text;
  const originals = new WeakMap();
  // These are interface-owned elements only. Profiles, artwork, item names,
  // messages, identifiers and editor values deliberately stay outside this list.
  const selector = '[data-i18n], #currentViewTitle, #commandPaletteTitle, .command-result-name, .command-group-label, .command-empty, .command-help-set span, .nav-filter-chip, .nav-filter-clear, .b1-claim-pill, .setting-label, #profileBioLimit, #avatarShape option, #saveSettings, #localLoginBtn, #localRegisterBtn, #statusSignInBtn, #statusSendBtn, #statusSpinBtn, #assistantTitle, #assistantAsk, .assistant-action, .omerta-btn, .mini-tab, #chatToggleBtn > span:nth-child(2)';
  const attributeSelector = '#tabBar .tab, #commandPaletteSearch, #navigationSearch, #profileBioInput, #assistantSearch, #communityChatInput, .win-btn, .hud-tool-btn, #notificationsToggle, #themeToggle, #settingsToggle, #audioToggle, #assistantToggle, #assistantClose, #chatPopoutBtn, #chatDockBtn, #closeCommandPalette, #languageSelect';
  function replace(node, property, current, write) {
    const state = originals.get(node) || {};
    const prior = state[property];
    const source = prior && current === prior.rendered ? prior.source : current;
    const trimmed = source.trim();
    const rendered = source.replace(trimmed, translate(trimmed));
    state[property] = { source, rendered };
    originals.set(node, state);
    if (current !== rendered) write(rendered);
  }
  let observer;
  function render() {
    observer?.disconnect();
    document.documentElement.lang = locale;
    document.querySelectorAll(selector).forEach(element => {
      for (const node of element.childNodes) {
        if (node.nodeType === 3 && node.nodeValue.trim()) replace(node, 'text', node.nodeValue, text => { node.nodeValue = text; });
      }
    });
    document.querySelectorAll(attributeSelector).forEach(element => {
      for (const attribute of ['title', 'aria-label', 'placeholder']) {
        const text = element.getAttribute(attribute);
        if (text) replace(element, attribute, text, value => element.setAttribute(attribute, value));
      }
    });
    const select = document.getElementById('languageSelect');
    if (select) select.value = locale;
    observer?.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'aria-label', 'placeholder'] });
  }
  function setLanguage(value) {
    locale = normalize(value);
    try { localStorage.setItem('omerta_language', locale); } catch (_) {}
    render();
    window.dispatchEvent(new CustomEvent('omerta-language-change', { detail: { locale } }));
  }
  window.OmertaI18n = Object.freeze({ t: translate, setLanguage, getLocale: () => locale, languages });
  function init() {
    const select = document.getElementById('languageSelect');
    if (select) {
      Object.entries(languages).forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        option.lang = value;
        select.appendChild(option);
      });
      select.addEventListener('change', () => setLanguage(select.value));
    }
    let pending = false;
    observer = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; render(); });
    });
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
