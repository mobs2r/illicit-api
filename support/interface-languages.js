/* First-party interface translations. Never translate account data or input values. */
(function () {
  'use strict';
  const languages = { en: 'English', 'fr-CA': 'Français (Canada)', es: 'Español', de: 'Deutsch', ru: 'Русский', uk: 'Українська', ko: '한국어', 'zh-Hans': '简体中文', ja: '日本語' };
  const productWorld = window.PRODUCT_WORLD && typeof window.PRODUCT_WORLD === 'object' ? window.PRODUCT_WORLD : null;
  const languageStorageKey = String(productWorld?.languageStorageKey || 'omerta_language');
  const offeredLocales = Array.isArray(productWorld?.locales) && productWorld.locales.length ? [...new Set(productWorld.locales.map(value => String(value)))] : null;
  if (offeredLocales) {
    for (const key of Object.keys(languages)) {
      if (!offeredLocales.includes(key)) delete languages[key];
    }
  }
  const columns = ['en', 'fr-CA', 'es', 'de', 'ru', 'zh-Hans', 'ja', 'uk', 'ko'];
  const rows = [
    ['Your account', 'Votre compte', 'Tu cuenta', 'Dein Konto', 'Ваш аккаунт', '你的账户', 'あなたのアカウント', 'Ваш обліковий запис', '내 계정'],
    ['Connections', 'Connexions', 'Conexiones', 'Verknüpfungen', 'Подключения', '关联账户', '連携', 'Підключення', '연결'],
    ['Preferences', 'Préférences', 'Preferencias', 'Einstellungen', 'Настройки', '偏好设置', '環境設定', 'Налаштування', '환경 설정'],
    ['Security', 'Sécurité', 'Seguridad', 'Sicherheit', 'Безопасность', '安全', 'セキュリティ', 'Безпека', '보안'],
    ['Coming soon', 'À venir', 'Próximamente', 'Demnächst', 'Скоро', '即将推出', '近日公開', 'Незабаром', '출시 예정'],
    ['Add connection', 'Ajouter une connexion', 'Añadir conexión', 'Verknüpfung hinzufügen', 'Добавить подключение', '添加关联', '連携を追加', 'Додати підключення', '연결 추가'],
    ['Add wallet', 'Ajouter un portefeuille', 'Añadir billetera', 'Wallet hinzufügen', 'Добавить кошелёк', '添加钱包', 'ウォレットを追加', 'Додати гаманець', '지갑 추가'],
    ['Connected wallets', 'Portefeuilles connectés', 'Billeteras conectadas', 'Verbundene Wallets', 'Подключённые кошельки', '已连接钱包', '接続済みウォレット', 'Підключені гаманці', '연결된 지갑'],
    ['Wallet', 'Portefeuille', 'Billetera', 'Wallet', 'Кошелёк', '钱包', 'ウォレット', 'Гаманець', '지갑'],
    ['Illicit items', 'Objets Illicit', 'Objetos Illicit', 'Illicit-Gegenstände', 'Предметы Illicit', 'Illicit 物品', 'Illicitアイテム', 'Предмети Illicit', 'Illicit 아이템'],
    ['Steam items', 'Objets Steam', 'Objetos Steam', 'Steam-Gegenstände', 'Предметы Steam', 'Steam 物品', 'Steamアイテム', 'Предмети Steam', 'Steam 아이템'],
    ['Wallet collectibles', 'Collections du portefeuille', 'Coleccionables de la billetera', 'Wallet-Sammlerstücke', 'Коллекции кошелька', '钱包藏品', 'ウォレットのコレクション', 'Колекції гаманця', '지갑 수집품'],
    ['Load inventory', 'Charger l’inventaire', 'Cargar inventario', 'Inventar laden', 'Загрузить инвентарь', '加载库存', 'インベントリを読み込む', 'Завантажити інвентар', '인벤토리 불러오기'],
    ['Load more NFTs', 'Charger plus de NFT', 'Cargar más NFT', 'Weitere NFTs laden', 'Загрузить ещё NFT', '加载更多 NFT', 'NFTをさらに読み込む', 'Завантажити ще NFT', 'NFT 더 불러오기'],
    ['NFT profile picture', 'Photo de profil NFT', 'Foto de perfil NFT', 'NFT-Profilbild', 'Аватар NFT', 'NFT 头像', 'NFTプロフィール画像', 'Аватар NFT', 'NFT 프로필 사진'],
    ['Not available yet', 'Pas encore disponible', 'Aún no disponible', 'Noch nicht verfügbar', 'Пока недоступно', '尚未开放', 'まだ利用できません', 'Поки недоступно', '아직 사용할 수 없음'],
    ['View collection', 'Voir la collection', 'Ver colección', 'Sammlung ansehen', 'Посмотреть коллекцию', '查看藏品', 'コレクションを見る', 'Переглянути колекцію', '컬렉션 보기'],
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
    ['Sound Effects Volume', 'Volume des effets sonores', 'Volumen de efectos de sonido', 'Lautstärke der Soundeffekte', 'Громкость звуковых эффектов', '音效音量', '効果音の音量'],
    ['Friends and trade notifications', 'Notifications d’amis et d’échanges', 'Notificaciones de amigos e intercambios', 'Freundes- und Handelsbenachrichtigungen', 'Уведомления о друзьях и обменах', '好友和交易通知', 'フレンドとトレードの通知'],
    ['COMMUNITY CHAT', 'CLAVARDAGE', 'CHAT DE LA COMUNIDAD', 'COMMUNITY-CHAT', 'ЧАТ СООБЩЕСТВА', '社区聊天', 'コミュニティチャット'],
    ['Chat message', 'Message de clavardage', 'Mensaje de chat', 'Chatnachricht', 'Сообщение чата', '聊天消息', 'チャットメッセージ'],
    ['Pop out chat', 'Ouvrir le clavardage dans une fenêtre', 'Abrir chat en otra ventana', 'Chat in eigenem Fenster öffnen', 'Открыть чат в отдельном окне', '在新窗口打开聊天', 'チャットを別ウィンドウで開く'],
    ['Dock chat', 'Réduire le clavardage', 'Acoplar chat', 'Chat andocken', 'Свернуть чат', '收起聊天', 'チャットを折りたたむ'],
    ['Open Alyx Guide', 'Ouvrir le guide Alyx', 'Abrir guía Alyx', 'Alyx-Ratgeber öffnen', 'Открыть справочник Alyx', '打开Alyx指南', 'Alyxガイドを開く'],
    ['Close guide', 'Fermer le guide', 'Cerrar guía', 'Ratgeber schließen', 'Закрыть справочник', '关闭指南', 'ガイドを閉じる'],
    ['Alyx Guide', 'Guide Alyx', 'Guía Alyx', 'Alyx-Ratgeber', 'Справочник Alyx', 'Alyx指南', 'Alyxガイド'],
    ['Alyx guide assistant', 'Guide Alyx', 'Asistente de guía Alyx', 'Alyx-Hilfe', 'Помощник Alyx', 'Alyx 指南助手', 'Alyxガイドアシスタント'],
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
  const newLocales = {
    'Navigation': ['Навігація', '탐색'], 'Games': ['Ігри', '게임'], 'Music': ['Музика', '음악'],
    'Music + radio': ['Музика й радіо', '음악 및 라디오'], 'Profiles': ['Профілі', '프로필'],
    'Shop': ['Крамниця', '상점'], 'Inventory': ['Інвентар', '인벤토리'], 'Item Wiki': ['Вікі предметів', '아이템 위키'],
    'Market': ['Ринок', '시장'], 'Player Market': ['Ринок гравців', '플레이어 시장'], 'Art': ['Мистецтво', '아트'],
    'Integration Downloads': ['Завантаження інтеграцій', '연동 도구 다운로드'], 'Donations': ['Пожертви', '후원'],
    'Legal + Info': ['Правова інформація', '법률 및 정보'], 'Quick Find': ['Швидкий пошук', '빠른 찾기'],
    'Open Quick Find': ['Відкрити швидкий пошук', '빠른 찾기 열기'], 'Close Quick Find': ['Закрити швидкий пошук', '빠른 찾기 닫기'],
    'Go to a section or run an action': ['Перейдіть до розділу або виконайте дію', '섹션으로 이동하거나 작업 실행'],
    'Find a site or integration': ['Знайти сайт або інтеграцію', '사이트 또는 연동 서비스 찾기'],
    'All': ['Усі', '전체'], 'Active': ['Активні', '활성'], 'Disabled': ['Вимкнено', '비활성'],
    'Former': ['Колишні', '이전'], 'Clear': ['Очистити', '지우기'], 'Recent': ['Нещодавні', '최근'],
    'Go to': ['Перейти', '이동'], 'Actions': ['Дії', '작업'], 'Arcade tools': ['Інструменти аркади', '아케이드 도구'],
    'Navigation tools': ['Інструменти навігації', '탐색 도구'], 'Inventory tools': ['Інструменти інвентарю', '인벤토리 도구'],
    'No matching section or action.': ['Розділів або дій не знайдено.', '일치하는 섹션이나 작업이 없습니다.'],
    'Open': ['Відкрити', '열기'], 'Close': ['Закрити', '닫기'], 'Move': ['Перемістити', '이동'],
    'Settings': ['Налаштування', '설정'], 'Open settings': ['Відкрити налаштування', '설정 열기'],
    'Save': ['Зберегти', '저장'], 'Save Settings': ['Зберегти налаштування', '설정 저장'],
    'Cancel': ['Скасувати', '취소'], 'Sign In': ['Увійти', '로그인'], 'Sign Out': ['Вийти', '로그아웃'],
    'Create Account': ['Створити обліковий запис', '계정 만들기'], 'Buy': ['Купити', '구매'],
    'Buy Another': ['Купити ще', '하나 더 구매'], 'Sell': ['Продати', '판매'], 'Trade': ['Обміняти', '거래'],
    'Send': ['Надіслати', '보내기'], 'Send Coins': ['Надіслати монети', '코인 보내기'],
    'Daily Spin': ['Щоденне обертання', '일일 돌리기'], 'Follow': ['Підписатися', '팔로우'],
    'Add Friend': ['Додати друга', '친구 추가'], 'Refresh Shop': ['Оновити крамницю', '상점 새로고침'],
    'Refresh Inventory': ['Оновити інвентар', '인벤토리 새로고침'], 'Fullscreen': ['Повний екран', '전체 화면'],
    'Open as app': ['Відкрити як застосунок', '앱으로 열기'],
    'Toggle light and dark theme': ['Перемкнути світлу й темну тему', '라이트/다크 테마 전환'],
    'Toggle sound effects': ['Увімкнути або вимкнути звуки', '효과음 켜기/끄기'],
    'Sound Effects Volume': ['Гучність звукових ефектів', '효과음 음량'],
    'Friends and trade notifications': ['Сповіщення про друзів та обміни', '친구 및 거래 알림'],
    'COMMUNITY CHAT': ['ЧАТ СПІЛЬНОТИ', '커뮤니티 채팅'], 'Chat message': ['Повідомлення чату', '채팅 메시지'],
    'Pop out chat': ['Відкрити чат в окремому вікні', '채팅 창 분리'], 'Dock chat': ['Прикріпити чат', '채팅 창 고정'],
    'Open Alyx Guide': ['Відкрити довідник Alyx', 'Alyx 가이드 열기'], 'Close guide': ['Закрити довідник', '가이드 닫기'],
    'Alyx Guide': ['Довідник Alyx', 'Alyx 가이드'], 'Message Alyx': ['Написати Alyx', 'Alyx에게 메시지'],
    'Alyx guide assistant': ['Помічник Alyx', 'Alyx 가이드 도우미'],
    'Message Alyx…': ['Написати Alyx…', 'Alyx에게 메시지…'], 'Bio': ['Про себе', '소개'],
    'Write your profile bio...': ['Напишіть про себе…', '프로필 소개를 작성하세요…'],
    'Up to 2,000 characters.': ['До 2 000 символів.', '최대 2,000자.'],
    'Avatar Source': ['Джерело аватара', '아바타 출처'], 'Avatar Shape': ['Форма аватара', '아바타 모양'],
    'Circle': ['Коло', '원형'], 'Square': ['Квадрат', '사각형'], 'Claimed': ['Підтверджено', '연결됨'],
    'Unclaimed': ['Не підтверджено', '연결되지 않음'], 'Language': ['Мова', '언어'],
    'Interface language': ['Мова інтерфейсу', '인터페이스 언어']
  };
  const costRows = [
    ['Project costs', 'Coûts du projet', 'Costos del proyecto', 'Projektkosten', 'Расходы проекта', '项目成本', 'プロジェクト費用', 'Витрати проєкту', '프로젝트 비용'],
    ['Where support goes', 'Où va votre soutien', 'A dónde va tu apoyo', 'Wohin die Unterstützung fließt', 'На что идёт поддержка', '支持资金去向', '支援の使途', 'Куди йде підтримка', '후원금 사용처'],
    ['Details in', 'Détails en', 'Detalles en', 'Details in', 'Подробности в', '以此币种查看', '表示通貨', 'Деталі у', '상세 통화'],
    ['Domains', 'Domaines', 'Dominios', 'Domains', 'Домены', '域名', 'ドメイン', 'Домени', '도메인'],
    ['Services', 'Services', 'Servicios', 'Dienste', 'Сервисы', '服务', 'サービス', 'Сервіси', '서비스'],
    ['Annual costs', 'Coûts annuels', 'Costos anuales', 'Jährliche Kosten', 'Годовые расходы', '年度成本', '年間費用', 'Річні витрати', '연간 비용'],
    ['Annual total', 'Total annuel', 'Total anual', 'Jahressumme', 'Итого за год', '年度总计', '年間合計', 'Річний підсумок', '연간 합계'],
    ['per month', 'par mois', 'por mes', 'pro Monat', 'в месяц', '每月', '月額', 'на місяць', '월'],
    ['per year', 'par an', 'por año', 'pro Jahr', 'в год', '每年', '年額', 'на рік', '연'],
    ['month', 'mois', 'mes', 'Monat', 'месяц', '月', '月', 'місяць', '월'],
    ['year', 'an', 'año', 'Jahr', 'год', '年', '年', 'рік', '년'],
    ['Indicative rates', 'Taux indicatifs', 'Tipos indicativos', 'Ungefähre Kurse', 'Ориентировочные курсы', '参考汇率', '参考為替レート', 'Орієнтовні курси', '참고 환율'],
    ['Conversions unavailable. Original-currency costs remain visible.', 'Conversions indisponibles. Les coûts d’origine restent visibles.', 'Conversiones no disponibles. Se muestran los costos originales.', 'Umrechnung nicht verfügbar. Originalbeträge bleiben sichtbar.', 'Конвертация недоступна. Исходные суммы показаны.', '无法换算，仍显示原币种费用。', '換算不可。元の通貨で表示します。', 'Конвертація недоступна. Початкові суми залишаються видимими.', '환산할 수 없어 원래 통화의 비용을 표시합니다.'],
    ['Multiple-currency estimates will appear when rates return.', 'Les estimations réapparaîtront avec les taux.', 'Las estimaciones aparecerán cuando vuelvan los tipos.', 'Schätzungen erscheinen wieder, sobald Kurse verfügbar sind.', 'Оценки появятся после восстановления курсов.', '汇率恢复后将显示多币种估算。', 'レートが戻ると複数通貨の概算を表示します。', 'Оцінки з’являться після відновлення курсів.', '환율이 복구되면 여러 통화의 예상 비용이 표시됩니다.'],
    ['Owner-reported costs, not vendor quotes. Currency conversions are estimates; taxes and usage charges are not included.', 'Coûts déclarés par le propriétaire, non des devis. Les conversions sont estimatives; taxes et frais d’utilisation exclus.', 'Costos declarados por el propietario, no presupuestos. Las conversiones son estimaciones; no incluyen impuestos ni cargos por uso.', 'Vom Betreiber gemeldete Kosten, keine Anbieterangebote. Umrechnungen sind Schätzungen; Steuern und nutzungsabhängige Kosten fehlen.', 'Расходы указаны владельцем, не поставщиками. Конвертация приблизительная; налоги и плата за использование не включены.', '费用由站长申报，非供应商报价。换算仅供参考，不含税费及用量费用。', '運営者が申告した費用で、事業者の見積もりではありません。換算は概算で、税金や従量料金を含みません。', 'Витрати вказані власником, не постачальниками. Конвертація приблизна; податки та плата за використання не враховані.', '운영자가 신고한 비용이며 업체 견적이 아닙니다. 환산은 추정치로, 세금과 사용량 요금은 제외됩니다.']
  ];
  const guideUiKeys = ['subtitle', 'topics', 'chooseTopic', 'welcomeTitle', 'welcomeText', 'unknownTitle', 'unknownText', 'you', 'Open Settings', 'Open Arcade', 'Open Shop', 'Open Inventory', 'Open Wiki', 'Open Market', 'Open WEBFISHING', 'Open Chat', 'Open Legal', 'Open Profiles', 'Open Art', 'Open Music', 'Open Navigation'];
  const guideUiLocales = {
    en: ['Answers about Omerta', 'Topics', 'Choose a topic', 'How can I help?', 'Pick a topic or ask me how something works. I can point you to the right place.', 'Try another question', 'I can help with coins, items, the market, chat, profiles, privacy, and connected games.', 'You', 'Open Settings', 'Open Arcade', 'Open Shop', 'Open Inventory', 'Open Wiki', 'Open Market', 'Open WEBFISHING', 'Open Chat', 'Open Legal', 'Open Profiles', 'Open Art', 'Open Music', 'Open Navigation'],
    'fr-CA': ['Aide sur Omerta', 'Sujets', 'Choisir un sujet', 'Comment puis-je aider?', 'Choisissez un sujet ou posez une question. Je vous guiderai vers la bonne section.', 'Essayez une autre question', 'Je peux aider avec les pièces, les objets, le marché, le clavardage, les profils, la confidentialité et les jeux liés.', 'Vous', 'Ouvrir les paramètres', "Ouvrir l'arcade", 'Ouvrir la boutique', "Ouvrir l'inventaire", 'Ouvrir le wiki', 'Ouvrir le marché', 'Ouvrir WEBFISHING', 'Ouvrir le clavardage', 'Ouvrir les mentions légales', 'Ouvrir les profils', "Ouvrir l'art", 'Ouvrir la musique', 'Ouvrir la navigation'],
    es: ['Ayuda sobre Omerta', 'Temas', 'Elige un tema', '¿Cómo puedo ayudar?', 'Elige un tema o pregunta cómo funciona algo. Te llevaré a la sección adecuada.', 'Prueba otra pregunta', 'Puedo ayudar con monedas, objetos, mercado, chat, perfiles, privacidad y juegos conectados.', 'Tú', 'Abrir configuración', 'Abrir arcade', 'Abrir tienda', 'Abrir inventario', 'Abrir wiki', 'Abrir mercado', 'Abrir WEBFISHING', 'Abrir chat', 'Abrir información legal', 'Abrir perfiles', 'Abrir arte', 'Abrir música', 'Abrir navegación'],
    de: ['Hilfe zu Omerta', 'Themen', 'Thema auswählen', 'Wie kann ich helfen?', 'Wähle ein Thema oder frage, wie etwas funktioniert. Ich zeige dir den passenden Bereich.', 'Andere Frage versuchen', 'Ich helfe bei Münzen, Gegenständen, Markt, Chat, Profilen, Datenschutz und verbundenen Spielen.', 'Du', 'Einstellungen öffnen', 'Arcade öffnen', 'Shop öffnen', 'Inventar öffnen', 'Wiki öffnen', 'Markt öffnen', 'WEBFISHING öffnen', 'Chat öffnen', 'Rechtliches öffnen', 'Profile öffnen', 'Kunst öffnen', 'Musik öffnen', 'Navigation öffnen'],
    ru: ['Помощь по Omerta', 'Темы', 'Выберите тему', 'Чем помочь?', 'Выберите тему или спросите, как что-то работает. Я покажу нужный раздел.', 'Попробуйте другой вопрос', 'Я могу помочь с монетами, предметами, рынком, чатом, профилями, приватностью и подключёнными играми.', 'Вы', 'Открыть настройки', 'Открыть аркаду', 'Открыть магазин', 'Открыть инвентарь', 'Открыть вики', 'Открыть рынок', 'Открыть WEBFISHING', 'Открыть чат', 'Открыть правовую информацию', 'Открыть профили', 'Открыть искусство', 'Открыть музыку', 'Открыть навигацию'],
    uk: ['Допомога з Omerta', 'Теми', 'Оберіть тему', 'Чим допомогти?', 'Оберіть тему або запитайте, як щось працює. Я покажу потрібний розділ.', 'Спробуйте інше запитання', 'Я допоможу з монетами, предметами, ринком, чатом, профілями, приватністю та підключеними іграми.', 'Ви', 'Відкрити налаштування', 'Відкрити аркаду', 'Відкрити крамницю', 'Відкрити інвентар', 'Відкрити вікі', 'Відкрити ринок', 'Відкрити WEBFISHING', 'Відкрити чат', 'Відкрити правову інформацію', 'Відкрити профілі', 'Відкрити мистецтво', 'Відкрити музику', 'Відкрити навігацію'],
    ko: ['Omerta 도움말', '주제', '주제 선택', '무엇을 도와드릴까요?', '주제를 선택하거나 궁금한 기능을 물어보세요. 알맞은 화면으로 안내할게요.', '다른 질문을 해보세요', '코인, 아이템, 시장, 채팅, 프로필, 개인정보 및 연동 게임을 안내할 수 있어요.', '나', '설정 열기', '아케이드 열기', '상점 열기', '인벤토리 열기', '위키 열기', '시장 열기', 'WEBFISHING 열기', '채팅 열기', '법률 정보 열기', '프로필 열기', '아트 열기', '음악 열기', '탐색 열기'],
    'zh-Hans': ['Omerta 帮助', '主题', '选择主题', '有什么可以帮您？', '选择主题或询问某项功能，我会带您前往对应页面。', '试试其他问题', '我可以介绍金币、物品、市场、聊天、个人资料、隐私和已连接的游戏。', '你', '打开设置', '打开街机', '打开商店', '打开库存', '打开维基', '打开市场', '打开 WEBFISHING', '打开聊天', '打开法律信息', '打开个人资料', '打开艺术', '打开音乐', '打开导航'],
    ja: ['Omertaの使い方', 'トピック', 'トピックを選択', '何をお手伝いしましょうか？', 'トピックを選ぶか、使い方を質問してください。該当する画面をご案内します。', '別の質問を試してください', 'コイン、アイテム、マーケット、チャット、プロフィール、プライバシー、連携ゲームについて案内できます。', 'あなた', '設定を開く', 'アーケードを開く', 'ショップを開く', 'インベントリを開く', 'Wikiを開く', 'マーケットを開く', 'WEBFISHINGを開く', 'チャットを開く', '法的情報を開く', 'プロフィールを開く', 'アートを開く', '音楽を開く', 'ナビゲーションを開く']
  };
  for (const words of Object.values(guideUiLocales)) words[2] += '...';
  // Each reviewed guide entry contains its menu label, reply heading and reply body.
  // User messages are never passed through these dictionaries.
  const guideTopicLocales = {
    'fr-CA': {
      start: ['Débuter', 'Premiers pas', 'Connectez-vous dans Paramètres avec un fournisseur disponible. Dans Compte et OAuth, associez vos autres comptes à votre portefeuille actuel.'],
      coins: ['Pièces', 'Gagner et dépenser des pièces', 'Consultez Récompenses pour les défis, les succès et la roue. Les mises peuvent aussi faire perdre des pièces. Les jeux liés attribuent seulement des activités validées par le serveur.'],
      inventory: ['Objets', 'Inventaire et objets', 'Ouvrez une fiche pour voir son état, sa qualité, sa peinture et ses actions. Certaines qualités ne s’usent pas. La fiche indique aussi si la réparation ou le recyclage est possible.'],
      market: ['Marché', 'Marché des joueurs', 'Comparez les annonces et les offres d’achat. L’historique montre les échanges conclus, pas les prix demandés. Les filtres portent sur les annonces chargées. Connectez-vous pour échanger.'],
      trades: ['Échanges', 'Échanges et contacts', 'Depuis un profil public, vous pouvez suivre une personne, demander son amitié, envoyer des pièces ou proposer un échange. Les demandes d’amitié exigent une approbation.'],
      arcade: ['Arcade', 'Jeux d’arcade', 'Choisissez un jeu et lisez ses règles et limites de mise. Votre portefeuille est partagé avec les jeux liés, qui peuvent limiter les activités simultanées.'],
      webfishing: ['WEBFISHING', 'Intégration WEBFISHING', 'Le module Resupply Locker est en développement. Il conserve les sauvegardes du jeu et ajoute un profil Illicit distinct. Consultez Téléchargements pour la configuration et l’authentification Steam.'],
      chat: ['Clavardage', 'Clavardage communautaire', 'Utilisez les salons publics ou les messages privés. Les comptes Steam et Twitch associés peuvent fournir des émoticônes admissibles selon l’accès du fournisseur.'],
      privacy: ['Confidentialité', 'Confidentialité et sécurité', 'Dans Paramètres, choisissez la visibilité de votre activité, inventaire et comptes liés. Vérifiez aussi les sessions et la récupération. La suppression conserve un identifiant neutralisé et les objets déjà transférés.'],
      profiles: ['Profils', 'Profils et classements', 'Trouvez des personnes, consultez leurs statistiques publiques et les classements. Chaque compte choisit les détails d’activité et d’inventaire visibles.'],
      b1: ['B1', 'Collectionneurs B1', 'Le classement B1 inclut les profils Steam analysés, associés ou non à Illicit. Les noms associés mènent au profil Illicit; les autres mènent à Steam.'],
      art: ['Art', 'Art communautaire', 'Parcourez les œuvres et artistes, ouvrez les images en grand et suivez les liens sociaux vérifiés. Les artistes peuvent associer leur profil Illicit pour recevoir le crédit.'],
      music: ['Musique', 'Musique et radio', 'Retrouvez les stations, diffusions et activités d’écoute connectées. La disponibilité dépend des services associés à votre profil.'],
      navigation: ['Navigation', 'Sites et intégrations', 'La navigation répertorie les sites et intégrations, avec les entrées actives en premier. Recherchez ou filtrez par état pour trouver un service.'],
      help: ['Aide', 'Dépannage', 'En cas d’échec, conservez le message d’erreur et réessayez une fois. Ne partagez jamais vos secrets OAuth ni vos jetons de session. Vérifiez l’état du site avant de refaire un achat.']
    },
    es: {
      start: ['Empezar', 'Primeros pasos', 'Inicia sesión desde Configuración con un proveedor disponible. En Cuenta y OAuth, vincula otras cuentas a tu cartera actual.'],
      coins: ['Monedas', 'Ganar y gastar monedas', 'Consulta Recompensas para ver desafíos, logros y la rueda. Las apuestas también pueden hacerte perder monedas. Los juegos conectados solo otorgan actividad validada por el servidor.'],
      inventory: ['Objetos', 'Inventario y objetos', 'Abre una ficha para ver estado, calidad, pintura y acciones. Algunas calidades no se desgastan. La ficha indica si puedes reparar o reciclar el objeto.'],
      market: ['Mercado', 'Mercado de jugadores', 'Compara anuncios y órdenes de compra. El historial muestra operaciones completadas, no precios solicitados. Los filtros solo incluyen anuncios cargados. Inicia sesión para comerciar.'],
      trades: ['Intercambios', 'Intercambios y contactos', 'Desde un perfil público puedes seguir a alguien, enviar una solicitud de amistad, monedas o una oferta. Las solicitudes de amistad requieren aprobación.'],
      arcade: ['Arcade', 'Juegos de arcade', 'Elige un juego y lee sus reglas y límites de apuesta. La cartera se comparte con los juegos conectados, que pueden limitar las partidas simultáneas.'],
      webfishing: ['WEBFISHING', 'Integración WEBFISHING', 'El módulo Resupply Locker está en desarrollo. Conserva tus partidas originales y añade un perfil Illicit aparte. Consulta Descargas para la instalación y autenticación de Steam.'],
      chat: ['Chat', 'Chat de la comunidad', 'Usa los canales públicos o mensajes directos. Las cuentas vinculadas de Steam y Twitch pueden ofrecer emotes según el acceso del proveedor.'],
      privacy: ['Privacidad', 'Privacidad y seguridad', 'En Configuración puedes controlar la visibilidad de tu actividad, inventario y cuentas vinculadas. Revisa también sesiones y recuperación. Al borrar la cuenta se conserva un identificador anónimo y los objetos ya transferidos.'],
      profiles: ['Perfiles', 'Perfiles y clasificaciones', 'Busca personas, consulta estadísticas públicas y explora clasificaciones. Cada cuenta decide qué actividad e inventario son visibles.'],
      b1: ['B1', 'Coleccionistas B1', 'La clasificación B1 incluye perfiles de Steam analizados, tengan o no cuenta Illicit. Los vinculados llevan a Illicit; los demás, a Steam.'],
      art: ['Arte', 'Arte de la comunidad', 'Explora obras y artistas, abre imágenes a tamaño completo y usa enlaces sociales verificados. Los artistas pueden vincular su perfil Illicit para recibir crédito.'],
      music: ['Música', 'Música y radio', 'Encuentra emisoras, transmisiones y actividad musical conectada. La disponibilidad depende de los servicios vinculados a tu perfil.'],
      navigation: ['Navegación', 'Sitios e integraciones', 'Navegación reúne sitios e integraciones, con los activos primero. Busca o filtra por estado para encontrar un servicio.'],
      help: ['Ayuda', 'Solución de problemas', 'Si algo falla, guarda el error exacto e inténtalo una vez más. Nunca compartas secretos OAuth ni tokens de sesión. Comprueba el estado del sitio antes de repetir una compra.']
    },
    de: {
      start: ['Start', 'Erste Schritte', 'Melde dich in den Einstellungen über einen verfügbaren Anbieter an. Unter Konto und OAuth kannst du weitere Konten mit derselben Wallet verknüpfen.'],
      coins: ['Münzen', 'Münzen verdienen und ausgeben', 'Unter Belohnungen findest du Aufgaben, Erfolge und das Glücksrad. Bei Einsätzen kannst du Münzen verlieren. Verbundene Spiele belohnen nur serverseitig geprüfte Aktivität.'],
      inventory: ['Gegenstände', 'Inventar und Gegenstände', 'Öffne eine Karte für Zustand, Qualität, Lackierung und Aktionen. Manche Qualitätsstufen nutzen sich nicht ab. Reparatur und Verwertung stehen auf der Karte.'],
      market: ['Markt', 'Spielermarkt', 'Vergleiche Angebote und Kaufaufträge. Der Verlauf zeigt abgeschlossene Geschäfte statt Wunschpreise. Filter gelten nur für geladene Angebote. Melde dich zum Handeln an.'],
      trades: ['Handel', 'Handel und Kontakte', 'Auf einem öffentlichen Profil kannst du folgen, eine Freundschaftsanfrage stellen, Münzen senden oder einen Handel vorschlagen. Freundschaften müssen bestätigt werden.'],
      arcade: ['Arcade', 'Arcade-Spiele', 'Wähle ein Spiel und lies Regeln und Einsatzgrenzen. Deine Wallet wird mit verbundenen Spielen geteilt; gleichzeitige Aktivitäten können begrenzt sein.'],
      webfishing: ['WEBFISHING', 'WEBFISHING-Integration', 'Die Resupply-Locker-Erweiterung ist noch in Arbeit. Sie erhält die Originalspielstände und ergänzt ein separates Illicit-Profil. Einrichtung und Steam-Anmeldung findest du unter Downloads.'],
      chat: ['Chat', 'Community-Chat', 'Nutze öffentliche Kanäle oder Direktnachrichten. Verknüpfte Steam- und Twitch-Konten können verfügbare Emotes bereitstellen, abhängig vom Anbieterzugriff.'],
      privacy: ['Datenschutz', 'Datenschutz und Sicherheit', 'In den Einstellungen regelst du die Sichtbarkeit von Aktivität, Inventar und verknüpften Konten. Prüfe dort auch Sitzungen und Wiederherstellung. Nach Kontolöschung bleiben eine anonymisierte Kennung und bereits übertragene Gegenstände erhalten.'],
      profiles: ['Profile', 'Profile und Bestenlisten', 'Finde Personen, sieh öffentliche Statistiken und Bestenlisten an. Jedes Konto bestimmt, welche Aktivitäten und Inventardaten sichtbar sind.'],
      b1: ['B1', 'B1-Sammler', 'Die B1-Liste enthält alle erfassten Steam-Profile, auch ohne Illicit-Konto. Verknüpfte Namen führen zu Illicit, andere zu Steam.'],
      art: ['Kunst', 'Community-Kunst', 'Durchsuche Werke und Künstler, öffne Bilder in voller Größe und nutze bestätigte Social-Links. Künstler können ihr Illicit-Profil für die Namensnennung verknüpfen.'],
      music: ['Musik', 'Musik und Radio', 'Hier findest du Sender, Streams und verbundene Höraktivität. Die Verfügbarkeit hängt von den mit deinem Profil verknüpften Diensten ab.'],
      navigation: ['Navigation', 'Seiten und Integrationen', 'Die Navigation zeigt verbundene Seiten und Integrationen, aktive zuerst. Suche oder filtere nach Status, um einen Dienst zu finden.'],
      help: ['Hilfe', 'Probleme lösen', 'Wenn etwas fehlschlägt, notiere die genaue Fehlermeldung und versuche es einmal erneut. Teile niemals OAuth-Geheimnisse oder Sitzungstoken. Prüfe den Seitenstatus vor einem erneuten Kauf.']
    },
    ru: {
      start: ['Начало', 'С чего начать', 'Войдите через доступного провайдера в Настройках. В разделе «Аккаунт и OAuth» привяжите другие учётные записи к тому же кошельку.'],
      coins: ['Монеты', 'Как получать и тратить монеты', 'В Наградах доступны задания, достижения и колесо. На ставках можно не только выиграть, но и потерять монеты. Подключённые игры начисляют награды лишь за проверенные сервером действия.'],
      inventory: ['Предметы', 'Инвентарь и предметы', 'Откройте карточку, чтобы увидеть состояние, качество, окраску и доступные действия. Некоторые предметы не изнашиваются. Возможность ремонта и разбора указана там же.'],
      market: ['Рынок', 'Рынок игроков', 'Сравнивайте объявления и заявки на покупку. История показывает состоявшиеся сделки, а не запрошенные цены. Фильтры работают с загруженными объявлениями. Для торговли войдите в аккаунт.'],
      trades: ['Обмены', 'Обмены и общение', 'В публичном профиле можно подписаться, отправить запрос в друзья, монеты или предложение обмена. Дружбу нужно подтвердить.'],
      arcade: ['Аркада', 'Аркадные игры', 'Выберите игру и прочитайте правила и ограничения ставок. Кошелёк общий с подключёнными играми; одновременная активность может быть ограничена.'],
      webfishing: ['WEBFISHING', 'Интеграция WEBFISHING', 'Модуль Resupply Locker ещё разрабатывается. Он сохраняет обычные игровые сохранения и добавляет отдельный профиль Illicit. Инструкции по установке и входу через Steam находятся в Загрузках.'],
      chat: ['Чат', 'Чат сообщества', 'Общайтесь в публичных каналах или личных сообщениях. Привязанные Steam и Twitch могут предоставлять доступные эмоции в зависимости от прав у провайдера.'],
      privacy: ['Приватность', 'Приватность и безопасность', 'В Настройках задаётся видимость активности, инвентаря и связанных аккаунтов. Там же проверьте сеансы и восстановление. После удаления сохраняются обезличенный UID и ранее переданные предметы.'],
      profiles: ['Профили', 'Профили и рейтинги', 'Ищите пользователей, просматривайте публичную статистику и рейтинги. Каждый аккаунт сам выбирает, какие сведения об активности и инвентаре видны.'],
      b1: ['B1', 'Коллекционеры B1', 'В рейтинге B1 есть все обработанные профили Steam, даже без аккаунта Illicit. Привязанные имена ведут в Illicit, остальные в Steam.'],
      art: ['Искусство', 'Работы сообщества', 'Просматривайте работы и авторов, открывайте изображения целиком и переходите по подтверждённым ссылкам. Автор может привязать профиль Illicit для указания заслуг.'],
      music: ['Музыка', 'Музыка и радио', 'Здесь собраны станции, трансляции и данные о прослушивании. Доступность зависит от сервисов, привязанных к вашему профилю.'],
      navigation: ['Навигация', 'Сайты и интеграции', 'В навигации собраны подключённые сайты и интеграции, сначала активные. Ищите сервис или фильтруйте по статусу.'],
      help: ['Помощь', 'Решение проблем', 'Если действие не удалось, сохраните точный текст ошибки и повторите попытку один раз. Никому не передавайте секреты OAuth и токены сеанса. Перед повторной покупкой проверьте состояние сайта.']
    },
    uk: {
      start: ['Початок', 'З чого почати', 'Увійдіть через доступного провайдера в Налаштуваннях. У розділі «Обліковий запис і OAuth» прив’яжіть інші записи до того самого гаманця.'],
      coins: ['Монети', 'Як заробляти й витрачати монети', 'У Нагородах є завдання, досягнення та колесо. На ставках можна і виграти, і втратити монети. Підключені ігри винагороджують лише за перевірені сервером дії.'],
      inventory: ['Предмети', 'Інвентар і предмети', 'Відкрийте картку предмета, щоб побачити стан, якість, фарбу й доступні дії. Деякі якості не зношуються. Можливість ремонту й розбирання вказана там само.'],
      market: ['Ринок', 'Ринок гравців', 'Порівнюйте оголошення та заявки на купівлю. Історія показує завершені угоди, а не запитані ціни. Фільтри діють лише для завантажених оголошень. Для торгівлі увійдіть.'],
      trades: ['Обміни', 'Обміни й спілкування', 'У публічному профілі можна підписатися, надіслати запит у друзі, монети або пропозицію обміну. Дружбу потрібно підтвердити.'],
      arcade: ['Аркада', 'Аркадні ігри', 'Оберіть гру й прочитайте правила та межі ставок. Гаманець спільний із підключеними іграми; одночасні дії можуть бути обмежені.'],
      webfishing: ['WEBFISHING', 'Інтеграція WEBFISHING', 'Модуль Resupply Locker ще розробляється. Він зберігає звичайні ігрові збереження та додає окремий профіль Illicit. Налаштування й вхід через Steam описані в Завантаженнях.'],
      chat: ['Чат', 'Чат спільноти', 'Спілкуйтеся в публічних каналах або приватних повідомленнях. Прив’язані Steam і Twitch можуть надавати доступні емоції залежно від прав у провайдера.'],
      privacy: ['Приватність', 'Приватність і безпека', 'У Налаштуваннях керуйте видимістю активності, інвентарю та пов’язаних облікових записів. Перевірте сеанси й відновлення. Після видалення залишаються знеособлений UID і раніше передані предмети.'],
      profiles: ['Профілі', 'Профілі й рейтинги', 'Шукайте людей, переглядайте публічну статистику й рейтинги. Кожен обліковий запис сам визначає видимість активності та інвентарю.'],
      b1: ['B1', 'Колекціонери B1', 'У рейтингу B1 є всі оброблені профілі Steam, навіть без облікового запису Illicit. Пов’язані імена ведуть в Illicit, решта в Steam.'],
      art: ['Мистецтво', 'Роботи спільноти', 'Переглядайте роботи й авторів, відкривайте зображення повністю та переходьте за перевіреними посиланнями. Автори можуть прив’язати профіль Illicit для зазначення внеску.'],
      music: ['Музика', 'Музика й радіо', 'Тут зібрано станції, трансляції та пов’язану активність прослуховування. Доступність залежить від сервісів, прив’язаних до вашого профілю.'],
      navigation: ['Навігація', 'Сайти й інтеграції', 'Навігація показує підключені сайти й інтеграції, спочатку активні. Шукайте сервіс або фільтруйте за станом.'],
      help: ['Допомога', 'Вирішення проблем', 'Якщо дія не вдалася, збережіть точний текст помилки й повторіть спробу один раз. Нікому не передавайте секрети OAuth і токени сеансу. Перед повторною покупкою перевірте стан сайту.']
    },
    ko: {
      start: ['시작', '처음 시작하기', '설정에서 지원되는 서비스로 로그인하세요. 계정 및 OAuth에서 다른 계정을 연결하면 같은 지갑을 사용할 수 있습니다.'],
      coins: ['코인', '코인 획득과 사용', '보상에서 도전 과제, 업적, 룰렛을 확인하세요. 베팅에서는 코인을 잃을 수도 있습니다. 연동 게임은 서버가 확인한 활동에만 보상을 지급합니다.'],
      inventory: ['아이템', '인벤토리와 아이템', '아이템 카드를 열면 상태, 품질, 도색 및 가능한 작업을 볼 수 있습니다. 일부 품질은 마모되지 않습니다. 수리와 분해 가능 여부도 카드에 표시됩니다.'],
      market: ['시장', '플레이어 시장', '판매 목록과 구매 주문을 비교하세요. 거래 내역에는 희망 가격이 아닌 완료된 거래가 나옵니다. 필터는 불러온 목록에만 적용됩니다. 거래하려면 로그인하세요.'],
      trades: ['거래', '거래와 친구', '공개 프로필에서 팔로우, 친구 신청, 코인 보내기, 거래 제안을 할 수 있습니다. 친구 신청은 상대방의 승인이 필요합니다.'],
      arcade: ['아케이드', '아케이드 게임', '게임을 선택하고 규칙과 베팅 한도를 읽어보세요. 지갑은 연동 게임과 공유되며 동시 플레이가 제한될 수 있습니다.'],
      webfishing: ['WEBFISHING', 'WEBFISHING 연동', 'Resupply Locker 모듈은 개발 중입니다. 기존 저장 데이터는 유지하고 별도의 Illicit 프로필을 추가합니다. 설치와 Steam 인증은 다운로드에서 확인하세요.'],
      chat: ['채팅', '커뮤니티 채팅', '공개 채널이나 1:1 메시지를 이용하세요. 연결된 Steam과 Twitch 계정은 서비스 접근 권한에 따라 이모트를 제공할 수 있습니다.'],
      privacy: ['개인정보', '개인정보와 보안', '설정에서 활동, 인벤토리, 연결 계정의 공개 범위를 정하세요. 세션과 복구 방법도 확인하세요. 계정을 삭제해도 익명 처리된 UID와 이미 양도한 아이템은 남습니다.'],
      profiles: ['프로필', '프로필과 순위표', '사용자를 찾고 공개 통계와 순위표를 확인하세요. 각 계정이 활동과 인벤토리의 공개 범위를 직접 정합니다.'],
      b1: ['B1', 'B1 수집가', 'B1 순위표에는 Illicit 계정 연결 여부와 관계없이 분석된 Steam 프로필이 표시됩니다. 연결된 이름은 Illicit으로, 나머지는 Steam으로 이동합니다.'],
      art: ['아트', '커뮤니티 아트', '작품과 작가를 둘러보고 원본 크기로 열거나 확인된 소셜 링크를 방문하세요. 작가는 Illicit 프로필을 연결해 기여를 표시할 수 있습니다.'],
      music: ['음악', '음악과 라디오', '방송국, 스트림, 연결된 청취 활동을 한곳에서 볼 수 있습니다. 이용 가능 여부는 프로필에 연결된 서비스에 따라 달라집니다.'],
      navigation: ['탐색', '사이트와 연동 서비스', '탐색에는 연결된 사이트와 연동 서비스가 활성 항목부터 표시됩니다. 검색하거나 상태별로 필터링하세요.'],
      help: ['도움말', '문제 해결', '작업이 실패하면 정확한 오류 내용을 남기고 한 번만 다시 시도하세요. OAuth 비밀 정보나 세션 토큰은 절대 공유하지 마세요. 결제를 재시도하기 전에 사이트 상태를 확인하세요.']
    },
    'zh-Hans': {
      start: ['开始', '入门', '在设置中使用可用的服务登录。登录后可在“账户与 OAuth”中关联其他账户，共用同一个钱包。'],
      coins: ['金币', '获取和使用金币', '在奖励页面查看挑战、成就和转盘。下注也可能损失金币。已连接的游戏只会奖励经过服务器验证的活动。'],
      inventory: ['物品', '库存与物品', '打开物品卡片可查看状态、品质、涂装及可用操作。某些品质不会磨损。卡片也会显示能否修复或分解。'],
      market: ['市场', '玩家市场', '比较出售列表和求购单。历史记录显示已完成的交易，而非标价。筛选仅作用于已加载的列表。登录后才能交易。'],
      trades: ['交易', '交易与社交', '在公开个人资料中，你可以关注、发送好友申请、赠送金币或发起交易。好友申请需要对方同意。'],
      arcade: ['街机', '街机游戏', '选择游戏前请阅读规则和下注限额。钱包与已连接的游戏共用，同时进行的游戏活动可能受限。'],
      webfishing: ['WEBFISHING', 'WEBFISHING 集成', 'Resupply Locker 模块仍在开发中。它保留原有存档，并添加独立的 Illicit 档案。安装方法和 Steam 验证说明见下载页面。'],
      chat: ['聊天', '社区聊天', '使用公开频道或私信。关联的 Steam 和 Twitch 账户可能提供表情，具体取决于服务访问权限。'],
      privacy: ['隐私', '隐私与安全', '在设置中控制活动、库存和关联账户的可见范围，并检查会话及恢复方式。删除账户后会保留匿名 UID 和已转让的物品。'],
      profiles: ['个人资料', '个人资料与排行榜', '查找用户、查看公开统计和排行榜。每个账户都能决定公开哪些活动和库存信息。'],
      b1: ['B1', 'B1 收藏者', 'B1 排行榜包含所有已解析的 Steam 资料，无论是否关联 Illicit。已关联名称指向 Illicit，其余指向 Steam。'],
      art: ['艺术', '社区作品', '浏览作品和艺术家、查看原图并访问已验证的社交链接。艺术家可关联 Illicit 资料来显示署名。'],
      music: ['音乐', '音乐与电台', '这里汇集电台、直播和已连接的收听活动。可用内容取决于个人资料关联的服务。'],
      navigation: ['导航', '站点与集成', '导航页面列出已连接的站点和集成，启用项优先。可搜索或按状态筛选服务。'],
      help: ['帮助', '故障排查', '操作失败时请记录完整错误信息，并只重试一次。切勿分享 OAuth 密钥或会话令牌。再次购买前先检查站点状态。']
    },
    ja: {
      start: ['はじめに', '利用を始める', '設定から利用可能なサービスでログインしてください。ログイン後、アカウントとOAuthで他のアカウントを連携すると、同じウォレットを使えます。'],
      coins: ['コイン', 'コインを獲得・使用する', '報酬ページでチャレンジ、実績、ルーレットを確認できます。賭けではコインを失うこともあります。連携ゲームの報酬はサーバーが確認した行動に限られます。'],
      inventory: ['アイテム', 'インベントリとアイテム', 'アイテムカードを開くと状態、品質、塗装、操作を確認できます。一部の品質は摩耗しません。修理や分解の可否もカードに表示されます。'],
      market: ['マーケット', 'プレイヤーマーケット', '出品と購入注文を比較できます。履歴に表示されるのは希望価格ではなく成立した取引です。フィルターは読み込んだ出品にだけ適用されます。取引にはログインが必要です。'],
      trades: ['トレード', 'トレードと交流', '公開プロフィールからフォロー、フレンド申請、コインの送付、取引の提案ができます。フレンド申請には相手の承認が必要です。'],
      arcade: ['アーケード', 'アーケードゲーム', 'ゲームを選ぶ前にルールと賭け金の上限を確認してください。ウォレットは連携ゲームと共通で、同時プレイが制限される場合があります。'],
      webfishing: ['WEBFISHING', 'WEBFISHING連携', 'Resupply Lockerの連携機能は開発中です。元のセーブデータを保ち、別のIllicitプロフィールを追加します。導入方法とSteam認証はダウンロードページを確認してください。'],
      chat: ['チャット', 'コミュニティチャット', '公開チャンネルやダイレクトメッセージを利用できます。連携したSteamとTwitchのエモートは、各サービスの利用権限に応じて表示されます。'],
      privacy: ['プライバシー', 'プライバシーと安全', '設定から活動、インベントリ、連携アカウントの公開範囲を選べます。セッションと復旧方法も確認してください。アカウント削除後も匿名化されたUIDと譲渡済みアイテムは残ります。'],
      profiles: ['プロフィール', 'プロフィールとランキング', 'ユーザーを探し、公開統計やランキングを見られます。活動とインベントリの公開範囲は各アカウントが決められます。'],
      b1: ['B1', 'B1コレクター', 'B1ランキングにはIllicitとの連携に関係なく、解析済みのSteamプロフィールが表示されます。連携済みの名前はIllicitへ、それ以外はSteamへ移動します。'],
      art: ['アート', 'コミュニティアート', '作品やアーティストを探し、原寸画像や確認済みのSNSリンクを開けます。アーティストはIllicitプロフィールを連携してクレジットを表示できます。'],
      music: ['音楽', '音楽とラジオ', 'ラジオ局、配信、連携サービスの視聴履歴をまとめて見られます。利用できる内容はプロフィールに連携したサービスによって異なります。'],
      navigation: ['ナビゲーション', 'サイトと連携', 'ナビゲーションには連携サイトやサービスが有効なものから表示されます。検索や状態フィルターで探せます。'],
      help: ['ヘルプ', '問題が起きたとき', '操作に失敗したら正確なエラーを控え、再試行は一度だけにしてください。OAuthの秘密情報やセッショントークンは共有しないでください。購入をやり直す前にサイトの状態を確認してください。']
    }
  };
  const menuRows = [
    ['API keys & data widgets', 'Clés API et widgets', 'Claves API y widgets', 'API-Schlüssel und Widgets', 'API-ключи и виджеты', 'API 密钥与小组件', 'APIキーとウィジェット', 'Ключі API та віджети', 'API 키 및 위젯'],
    ['👤 Profile identity', '👤 Identité du profil', '👤 Identidad del perfil', '👤 Profilidentität', '👤 Данные профиля', '👤 个人资料身份', '👤 プロフィール情報', '👤 Дані профілю', '👤 프로필 정보'],
    ['🔒 Privacy', '🔒 Confidentialité', '🔒 Privacidad', '🔒 Datenschutz', '🔒 Приватность', '🔒 隐私', '🔒 プライバシー', '🔒 Приватність', '🔒 개인정보'],
    ['🧰 Utility', '🧰 Utilitaires', '🧰 Utilidades', '🧰 Hilfsfunktionen', '🧰 Утилиты', '🧰 实用工具', '🧰 ユーティリティ', '🧰 Утиліти', '🧰 유틸리티'],
    ['⚠️ Danger Zone', '⚠️ Zone sensible', '⚠️ Zona de riesgo', '⚠️ Gefahrenzone', '⚠️ Опасная зона', '⚠️ 危险区域', '⚠️ 危険な操作', '⚠️ Небезпечна зона', '⚠️ 위험 구역'],
    ['Profile icons', 'Icônes du profil', 'Iconos del perfil', 'Profilsymbole', 'Значки профиля', '个人资料图标', 'プロフィールアイコン', 'Іконки профілю', '프로필 아이콘'],
    ['Profile Showcase', 'Vitrine du profil', 'Vitrina del perfil', 'Profil-Schaukasten', 'Витрина профиля', '个人资料展示', 'プロフィール展示', 'Вітрина профілю', '프로필 전시'],
    ['Birthday Confetti', 'Confettis d’anniversaire', 'Confeti de cumpleaños', 'Geburtstagskonfetti', 'Конфетти на день рождения', '生日彩纸', '誕生日の紙吹雪', 'Конфеті на день народження', '생일 축하 색종이'],
    ['Hide From Leaderboards', 'Masquer des classements', 'Ocultar de las clasificaciones', 'Aus Ranglisten ausblenden', 'Скрыть из таблиц лидеров', '从排行榜隐藏', 'ランキングから非表示', 'Приховати з таблиць лідерів', '순위표에서 숨기기'],
    ['Profile', 'Profil', 'Perfil', 'Profil', 'Профиль', '个人资料', 'プロフィール', 'Профіль', '프로필'],
    ['Inventory & loadout', 'Inventaire et équipement', 'Inventario y equipo', 'Inventar und Ausrüstung', 'Инвентарь и снаряжение', '库存与装备', 'インベントリと装備', 'Інвентар і спорядження', '인벤토리 및 장비'],
    ['Game Stats', 'Statistiques de jeu', 'Estadísticas de juego', 'Spielstatistik', 'Игровая статистика', '游戏统计', 'ゲーム統計', 'Ігрова статистика', '게임 통계'],
    ['8-Ball Stats', 'Statistiques du 8-ball', 'Estadísticas de bola 8', '8-Ball-Statistik', 'Статистика 8-ball', '八球统计', 'エイトボールの統計', 'Статистика 8-ball', '8볼 통계'],
    ['9-Ball Stats', 'Statistiques du 9-ball', 'Estadísticas de bola 9', '9-Ball-Statistik', 'Статистика 9-ball', '九球统计', 'ナインボールの統計', 'Статистика 9-ball', '9볼 통계'],
    ['Bets', 'Mises', 'Apuestas', 'Wetten', 'Ставки', '投注', '賭け', 'Ставки', '베팅'],
    ['Tips', 'Pourboires', 'Propinas', 'Trinkgelder', 'Чаевые', '打赏', 'チップ', 'Чайові', '팁'],
    ['Light Mode', 'Mode clair', 'Modo claro', 'Heller Modus', 'Светлая тема', '浅色模式', 'ライトモード', 'Світла тема', '라이트 모드'],
    ['Sound Effects', 'Effets sonores', 'Efectos de sonido', 'Soundeffekte', 'Звуковые эффекты', '音效', '効果音', 'Звукові ефекти', '효과음'],
    ['Volume', 'Volume', 'Volumen', 'Lautstärke', 'Громкость', '音量', '音量', 'Гучність', '음량'],
    ['18+ Mode', 'Mode 18+', 'Modo 18+', '18+-Modus', 'Режим 18+', '18+ 模式', '18+モード', 'Режим 18+', '18+ 모드'],
    ['Off', 'Désactivé', 'Desactivado', 'Aus', 'Выкл.', '关闭', 'オフ', 'Вимкнено', '꺼짐'],
    ['Connected', 'Connectés', 'Conectados', 'Verbunden', 'Подключено', '已连接', '接続済み', 'Підключені', '연결됨'],
    ['Typing', 'Saisie', 'Mecanografía', 'Tippen', 'Печать', '打字', 'タイピング', 'Набір тексту', '타이핑'],
    ['Activity', 'Activité', 'Actividad', 'Aktivität', 'Активность', '活动', 'アクティビティ', 'Активність', '활동'],
    ['Developer', 'Développement', 'Desarrollo', 'Entwicklung', 'Разработка', '开发', '開発', 'Розробка', '개발'],
    ['Social', 'Réseaux sociaux', 'Social', 'Soziales', 'Соцсети', '社交', 'ソーシャル', 'Соцмережі', '소셜'],
    ['Creator', 'Création', 'Creadores', 'Kreative', 'Авторы', '创作者', 'クリエイター', 'Автори', '크리에이터'],
    ['Self-hosted', 'Auto-hébergé', 'Alojamiento propio', 'Selbst gehostet', 'Самостоятельный хостинг', '自行托管', 'セルフホスト', 'Власний хостинг', '자체 호스팅'],
    ['Refresh', 'Actualiser', 'Actualizar', 'Aktualisieren', 'Обновить', '刷新', '更新', 'Оновити', '새로고침']
  ];
  const catalog = new Map([...rows.map(row => [row[0], [...row, ...(newLocales[row[0]] || ['', ''])]]), ...costRows.map(row => [row[0], row]), ...menuRows.map(row => [row[0], row])]);
  for (const [localeKey, map] of Object.entries(productWorld?.phrases || {})) {
    const column = columns.indexOf(localeKey);
    if (column < 0 || !map || typeof map !== 'object') continue;
    for (const [english, translated] of Object.entries(map)) {
      if (!translated) continue;
      const row = catalog.get(english)?.slice() || Array(columns.length).fill('');
      row[0] = row[0] || english;
      row[column] = String(translated);
      catalog.set(english, row);
    }
  }
  const normalize = value => Object.hasOwn(languages, value) ? value : /^fr\b/i.test(value) ? 'fr-CA' : /^zh\b/i.test(value) ? 'zh-Hans' : Object.hasOwn(languages, String(value).split('-')[0]) ? String(value).split('-')[0] : 'en';
  function productNormalize(value) {
    const raw = String(value || '');
    if (!offeredLocales) return normalize(raw);
    const base = raw.split('-')[0];
    const requested = Object.hasOwn(languages, raw) ? raw : Object.hasOwn(languages, base) ? base : '';
    if (requested && offeredLocales.includes(requested)) return requested;
    return offeredLocales.includes(productWorld.defaultLocale) ? productWorld.defaultLocale : offeredLocales[0];
  }
  function initialLocale() {
    let requested = '';
    try { requested = new URLSearchParams(window.location.search).get('lang') || ''; } catch (_) {}
    let stored = '';
    try { stored = localStorage.getItem(languageStorageKey) || ''; } catch (_) {}
    return productNormalize(requested || stored || productWorld?.defaultLocale || navigator.language || 'en');
  }
  let locale = initialLocale();
  const aliases = { 'Home': 'Navigation', 'Games and arcade': 'Games', 'Music and radio': 'Music + radio', 'Item wiki': 'Item Wiki', 'Player market': 'Player Market', 'Art gallery': 'Art', 'Integration downloads': 'Integration Downloads', 'Legal and information': 'Legal + Info', 'Interface Language': 'Interface language' };
  const translate = text => {
    const key = aliases[text] || text;
    if (locale === 'en') return productWorld?.phrases?.en?.[key] || text;
    return catalog.get(key)?.[columns.indexOf(locale)] || text;
  };
  const guideUi = key => {
    const index = guideUiKeys.indexOf(key);
    return index < 0 ? key : guideUiLocales[locale]?.[index] || guideUiLocales.en[index];
  };
  const guideTopic = id => {
    const row = guideTopicLocales[locale]?.[id];
    return row ? { label: row[0], title: row[1], text: row[2] } : null;
  };
  const originals = new WeakMap();
  // These are interface-owned elements only. Profiles, artwork, item names,
  // messages, identifiers and editor values deliberately stay outside this list.
  const selector = '[data-i18n], #navigationGreeting h1, #currentViewTitle, #commandPaletteTitle, .command-result-name, .command-group-label, .command-empty, .command-help-set span, .nav-filter-chip, .nav-filter-clear, .b1-claim-pill, .setting-label, .settings-section-title, .settings-subgroup-title, .danger-action-title, #apiConnectionCategory option, #refreshApiConnections, #profileShowcaseInput option, #profileBioLimit, #avatarShape option, #saveSettings, #localLoginBtn, #localRegisterBtn, #statusSignInBtn, #statusSendBtn, #statusSpinBtn, #assistantTitle, #assistantAsk, .assistant-action, .omerta-btn, .mini-tab, #chatToggleBtn > span:nth-child(2), .donation-cost-title, .domain-cost-group strong';
  const attributeSelector = '#tabBar .tab, #commandPaletteSearch, #navigationSearch, #profileBioInput, #assistantSearch, #communityChatInput, .win-btn, .hud-tool-btn, #notificationsToggle, #themeToggle, #settingsToggle, #audioToggle, #audioVolumeMenu, #quickVolume, #assistantToggle, #assistantClose, #chatPopoutBtn, #chatDockBtn, #closeCommandPalette, #languageSelect';
  const initialTextTargets = [];
  const initialAttributeTargets = [];
  function captureInitialInterface() {
    // Capture author-owned markup once. Newly inserted profiles, chat and
    // account data are never swept into the translation set.
    document.querySelectorAll('body *').forEach(element => {
      if (element.closest('script, style, noscript, template, [contenteditable], #communityChatMessages, #chatMessages, .profile-bio')) return;
      if ([...element.childNodes].some(node => node.nodeType === 3 && catalog.has(aliases[node.nodeValue.trim()] || node.nodeValue.trim()))) initialTextTargets.push(element);
      if (['title', 'aria-label', 'placeholder'].some(name => catalog.has(aliases[element.getAttribute(name)] || element.getAttribute(name)))) initialAttributeTargets.push(element);
    });
  }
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
    new Set([...initialTextTargets, ...document.querySelectorAll(selector)]).forEach(element => {
      if (!element.isConnected) return;
      for (const node of element.childNodes) {
        if (node.nodeType === 3 && node.nodeValue.trim()) replace(node, 'text', node.nodeValue, text => { node.nodeValue = text; });
      }
    });
    new Set([...initialAttributeTargets, ...document.querySelectorAll(attributeSelector)]).forEach(element => {
      if (!element.isConnected) return;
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
    locale = productNormalize(value);
    try { localStorage.setItem(languageStorageKey, locale); } catch (_) {}
    render();
    window.dispatchEvent(new CustomEvent('omerta-language-change', { detail: { locale } }));
  }
  window.OmertaI18n = Object.freeze({ t: translate, guideUi, guideTopic, setLanguage, getLocale: () => locale, languages });
  function init() {
    captureInitialInterface();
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
      if (offeredLocales && offeredLocales.length < 2) select.hidden = true;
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
