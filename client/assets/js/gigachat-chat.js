(function () {
  'use strict';

  if (window.__GIGACHAT_WIDGET_READY__) return;
  window.__GIGACHAT_WIDGET_READY__ = true;

  function escapeHtml(value) {
    const div = document.createElement('div');
    div.textContent = value || '';
    return div.innerHTML;
  }

  function buildWidget() {
    const root = document.createElement('div');
    root.className = 'giga-widget';
    root.innerHTML = `
      <button class="giga-trigger" type="button" aria-label="Открыть ИИ-помощника">
        <span>ИИ</span>
      </button>
      <section class="giga-panel" aria-label="ИИ-помощник">
        <div class="giga-panel-head">
          <div>
            <strong>ИИ-помощник</strong>
            <small>Поможет подобрать услугу</small>
          </div>
          <button class="giga-close" type="button" aria-label="Закрыть">×</button>
        </div>
        <div class="giga-messages" aria-live="polite">
          <div class="giga-msg giga-msg-bot">Здравствуйте! Опишите автомобиль и желаемый результат — я подскажу, с чего начать.</div>
        </div>
        <div class="giga-suggestions">
          <button type="button">Что выбрать для внешнего тюнинга?</button>
          <button type="button">Как подготовить авто к оклейке?</button>
          <button type="button">Что можно сделать до 100 000 ₽?</button>
        </div>
        <form class="giga-form">
          <textarea rows="2" maxlength="2000" placeholder="Напишите вопрос"></textarea>
          <button type="submit">Отправить</button>
        </form>
      </section>`;
    document.body.appendChild(root);
    return root;
  }

  function addMessage(root, text, type) {
    const box = root.querySelector('.giga-messages');
    const msg = document.createElement('div');
    msg.className = 'giga-msg ' + (type === 'user' ? 'giga-msg-user' : 'giga-msg-bot');
    msg.innerHTML = escapeHtml(text);
    box.appendChild(msg);
    box.scrollTop = box.scrollHeight;
    return msg;
  }

  async function ask(message) {
    const response = await fetch('/api/gigachat/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message })
    });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || data.success === false) {
      throw new Error(data.error || 'Помощник сейчас недоступен');
    }
    return data.answer || 'Не удалось получить ответ.';
  }

  function init() {
    const root = buildWidget();
    const trigger = root.querySelector('.giga-trigger');
    const close = root.querySelector('.giga-close');
    const form = root.querySelector('.giga-form');
    const input = root.querySelector('textarea');

    trigger.addEventListener('click', () => root.classList.toggle('is-open'));
    close.addEventListener('click', () => root.classList.remove('is-open'));

    root.querySelectorAll('.giga-suggestions button').forEach((button) => {
      button.addEventListener('click', () => {
        input.value = button.textContent.trim();
        input.focus();
      });
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      addMessage(root, text, 'user');
      const pending = addMessage(root, 'Печатаю ответ...', 'bot');
      form.querySelector('button').disabled = true;
      try {
        pending.innerHTML = escapeHtml(await ask(text));
      } catch (error) {
        pending.innerHTML = escapeHtml(error.message || 'Помощник сейчас недоступен.');
      } finally {
        form.querySelector('button').disabled = false;
        input.focus();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
