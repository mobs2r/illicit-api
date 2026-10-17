(function () {
  const services = window.VANDAMBASH_SERVICES || {};

  function initVkMiniApp() {
    if (!services.vkMiniApp) return;
    const params = new URLSearchParams(location.search);
    if (!params.get('sign') || !params.get('vk_user_id')) return;
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'vk-connect', handler: 'VKWebAppInit', params: {}, request_id: 1 }, '*');
      }
    } catch (err) {}
    if (sessionStorage.getItem('vandambash_vk_launch') === params.get('sign')) return;
    sessionStorage.setItem('vandambash_vk_launch', params.get('sign'));
    const body = {};
    params.forEach((value, key) => { body[key] = value; });
    fetch('/auth/vk-miniapp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(response => response.json()).then(data => {
      if (data && data.redirect) location.replace(data.redirect);
    }).catch(() => {});
  }

  function initMax() {
    if (!services.max) return;
    const webApp = window.WebApp;
    const initData = webApp && typeof webApp.initData === 'string' ? webApp.initData : '';
    if (!initData || sessionStorage.getItem('vandambash_max_launch') === '1') return;
    sessionStorage.setItem('vandambash_max_launch', '1');
    fetch('/auth/max/complete', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData })
    }).then(response => response.json()).then(data => {
      if (data && data.redirect) location.replace(data.redirect);
    }).catch(() => {});
  }

  function initMetrica() {
    if (!/^\d{5,12}$/.test(services.metricaCounterId || '')) return;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://mc.yandex.ru/metrika/tag.js';
    script.onload = () => {
      if (typeof window.ym === 'function') {
        window.ym(Number(services.metricaCounterId), 'init', { clickmap: true, trackLinks: true, accurateTrackBounce: true, webvisor: false });
      }
    };
    document.head.appendChild(script);
  }

  async function postJson(url, payload) {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Запрос не выполнен');
    return data;
  }

  function attachChatTools(input) {
    if (!input || input.dataset.vandambashTools === '1') return;
    const row = input.closest('.chat-input-row');
    if (!row) return;
    input.dataset.vandambashTools = '1';
    const tools = document.createElement('div');
    tools.className = 'chat-utility-controls';
    if (services.translate) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chat-emote-btn';
      button.textContent = 'Перевести';
      button.addEventListener('click', async () => {
        if (!input.value.trim()) return;
        button.disabled = true;
        try {
          const data = await postJson('/api/chat/translate', { text: input.value, target: 'ru' });
          if (data.text) input.value = data.text;
        } catch (err) {
          input.setAttribute('aria-invalid', 'true');
        } finally {
          button.disabled = false;
        }
      });
      tools.appendChild(button);
    }
    if (services.speech) {
      const label = document.createElement('label');
      label.className = 'chat-emote-btn';
      label.textContent = 'Голос';
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'audio/*';
      file.hidden = true;
      file.addEventListener('change', async () => {
        const clip = file.files && file.files[0];
        file.value = '';
        if (!clip) return;
        const audio = await clip.arrayBuffer();
        let binary = '';
        const bytes = new Uint8Array(audio);
        for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
        try {
          const data = await postJson('/api/speech/transcribe', { audioBase64: btoa(binary) });
          if (data.text) input.value = data.text.slice(0, 300);
        } catch (err) {
          input.setAttribute('aria-invalid', 'true');
        }
      });
      label.appendChild(file);
      tools.appendChild(label);
    }
    if (services.gpt) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chat-emote-btn';
      button.textContent = 'Спросить';
      button.addEventListener('click', async () => {
        const prompt = input.value.trim();
        if (!prompt) return;
        button.disabled = true;
        try {
          const data = await postJson('/api/assistant/message', { prompt });
          if (data.text) input.value = data.text.slice(0, 300);
        } catch (err) {
          input.setAttribute('aria-invalid', 'true');
        } finally {
          button.disabled = false;
        }
      });
      tools.appendChild(button);
    }
    if (tools.childElementCount) row.insertBefore(tools, row.firstChild);
  }

  function addMaxButton() {
    if (!services.max) return;
    const row = document.querySelector('.auth-provider-row');
    if (!row || row.querySelector('[data-max-login]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'steam-login-btn-modal auth-login-btn';
    button.dataset.maxLogin = '1';
    button.textContent = 'MAX';
    button.title = 'Войти через MAX. Откройте сайт внутри мессенджера MAX.';
    button.addEventListener('click', () => {
      const initData = window.WebApp && typeof window.WebApp.initData === 'string' ? window.WebApp.initData : '';
      if (!initData) return;
      fetch('/auth/max/complete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData })
      }).then(response => response.json()).then(data => {
        if (data && data.redirect) location.replace(data.redirect);
      }).catch(() => {});
    });
    row.appendChild(button);
  }

  function watchChat() {
    if (!services.translate && !services.speech && !services.gpt) return;
    const existing = document.getElementById('communityChatInput');
    if (existing) attachChatTools(existing);
    new MutationObserver(() => attachChatTools(document.getElementById('communityChatInput'))).observe(document.body, { childList: true, subtree: true });
  }

  if (services.vkVideo || services.rutube) {
    const music = document.getElementById('musicUrlInput');
    if (music) music.placeholder = 'Ссылка VK Video, Rutube или другая';
  }
  initVkMiniApp();
  initMax();
  initMetrica();
  addMaxButton();
  watchChat();
  if (services.max) new MutationObserver(addMaxButton).observe(document.body, { childList: true, subtree: true });
})();
