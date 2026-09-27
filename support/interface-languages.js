/* First-party interface translations. Never translate account data or input values. */
(function () {
  'use strict';
  const languages = { en: 'English', 'fr-CA': 'Français (Canada)', es: 'Español', de: 'Deutsch', ru: 'Русский', uk: 'Українська', ko: '한국어', 'zh-Hans': '简体中文', ja: '日本語' };
  const columns = ['en', 'fr-CA', 'es', 'de', 'ru', 'zh-Hans', 'ja', 'uk', 'ko'];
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
    'Friends and trade notifications': ['Сповіщення про друзів та обміни', '친구 및 거래 알림'],
    'COMMUNITY CHAT': ['ЧАТ СПІЛЬНОТИ', '커뮤니티 채팅'], 'Chat message': ['Повідомлення чату', '채팅 메시지'],
    'Pop out chat': ['Відкрити чат в окремому вікні', '채팅 창 분리'], 'Dock chat': ['Прикріпити чат', '채팅 창 고정'],
    'Open Alyx Guide': ['Відкрити довідник Alyx', 'Alyx 가이드 열기'], 'Close guide': ['Закрити довідник', '가이드 닫기'],
    'Alyx Guide': ['Довідник Alyx', 'Alyx 가이드'], 'Message Alyx': ['Написати Alyx', 'Alyx에게 메시지'],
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
  const normalize = value => Object.hasOwn(languages, value) ? value : /^fr\b/i.test(value) ? 'fr-CA' : /^zh\b/i.test(value) ? 'zh-Hans' : Object.hasOwn(languages, String(value).split('-')[0]) ? String(value).split('-')[0] : 'en';
  let locale = 'en';
  try { locale = normalize(localStorage.getItem('omerta_language') || navigator.language || 'en'); } catch (_) {}
  const aliases = { 'Home': 'Navigation', 'Games and arcade': 'Games', 'Music and radio': 'Music + radio', 'Item wiki': 'Item Wiki', 'Player market': 'Player Market', 'Art gallery': 'Art', 'Integration downloads': 'Integration Downloads', 'Legal and information': 'Legal + Info', 'Interface Language': 'Interface language' };
  const translate = text => locale === 'en' ? text : catalog.get(aliases[text] || text)?.[columns.indexOf(locale)] || text;
  const originals = new WeakMap();
  // These are interface-owned elements only. Profiles, artwork, item names,
  // messages, identifiers and editor values deliberately stay outside this list.
  const selector = '[data-i18n], #currentViewTitle, #commandPaletteTitle, .command-result-name, .command-group-label, .command-empty, .command-help-set span, .nav-filter-chip, .nav-filter-clear, .b1-claim-pill, .setting-label, .settings-section-title, .settings-subgroup-title, .danger-action-title, #apiConnectionCategory option, #refreshApiConnections, #profileShowcaseInput option, #profileBioLimit, #avatarShape option, #saveSettings, #localLoginBtn, #localRegisterBtn, #statusSignInBtn, #statusSendBtn, #statusSpinBtn, #assistantTitle, #assistantAsk, .assistant-action, .omerta-btn, .mini-tab, #chatToggleBtn > span:nth-child(2), .donation-cost-title, .domain-cost-group strong';
  const attributeSelector = '#tabBar .tab, #commandPaletteSearch, #navigationSearch, #profileBioInput, #assistantSearch, #communityChatInput, .win-btn, .hud-tool-btn, #notificationsToggle, #themeToggle, #settingsToggle, #audioToggle, #assistantToggle, #assistantClose, #chatPopoutBtn, #chatDockBtn, #closeCommandPalette, #languageSelect';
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
    locale = normalize(value);
    try { localStorage.setItem('omerta_language', locale); } catch (_) {}
    render();
    window.dispatchEvent(new CustomEvent('omerta-language-change', { detail: { locale } }));
  }
  window.OmertaI18n = Object.freeze({ t: translate, setLanguage, getLocale: () => locale, languages });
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
