'use strict';

/* Чат: сообщения, реакции, редактирование, фото, лайтбокс, «печатает» */

const Chat = (() => {
  const REACTIONS = [
    '❤️', '🔥', '😭', '👻', '👍', '👎',
    '🤬', '🤯', '🎉', '💩', '🤮', '🐳',
    '🍌', '💅', '😌', '😈', '❤️‍🔥',
  ];
  const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;

  const list = () => $('#chatList');
  const scrollBox = () => $('#chatScroll');

  /* ---------- Эмодзи как «стикеры» (как в Telegram) ----------
     Если сообщение состоит ТОЛЬКО из эмодзи (до 8 штук) — показываем их
     крупно и без пузыря. Больше 8 — обычным текстом. */
  function emojiCount(text) {
    const t = (text || '').trim();
    if (!t) return 0;
    if (/[\p{L}\p{N}]/u.test(t)) return 0; // есть буквы/цифры — не «стикер»
    let units;
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        units = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t), (s) => s.segment);
      } else {
        units = Array.from(t);
      }
    } catch { units = Array.from(t); }
    const tokens = units.map((u) => u.trim()).filter(Boolean);
    if (!tokens.length) return 0;
    let pic = false;
    for (const tok of tokens) {
      if (/\p{Extended_Pictographic}/u.test(tok)) pic = true;
      else if (!/[️‍⃣#*0-9]/u.test(tok)) return 0; // посторонний символ
    }
    return pic ? tokens.length : 0;
  }
  // 1 — самый крупный; 2–3 — поменьше (одинаковые); 4–8 — ещё меньше;
  // 0 (не эмодзи) и >8 — обычный текст
  function emojiSizeClass(n) {
    if (n < 1 || n > 8) return null;
    if (n === 1) return 'em1';
    if (n <= 3) return 'em2';
    return 'em3';
  }

  /* короткий blob-URL вместо гигантского data:URL в href —
     иначе при наведении на файл браузер тормозит, показывая URL в статусе */
  function fileUrl(msg) {
    if (msg._blobUrl) return msg._blobUrl;
    const dataUrl = msg.file && msg.file.data;
    if (!dataUrl) return '#';
    try {
      const comma = dataUrl.indexOf(',');
      const meta = dataUrl.slice(0, comma);
      const b64 = dataUrl.slice(comma + 1);
      const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      msg._blobUrl = URL.createObjectURL(new Blob([arr], { type: mime }));
      return msg._blobUrl;
    } catch { return dataUrl; }
  }

  /* поле ввода растёт по мере набора (как в Telegram), до предела —
     потом появляется прокрутка */
  function autoGrow() {
    const input = $('#chatInput');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
  }

  function nearBottom() {
    const sc = scrollBox();
    return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
  }

  function scrollDown() {
    const sc = scrollBox();
    sc.scrollTop = sc.scrollHeight;
  }

  function authorAvatar(msg) {
    const m = memberByUid(msg.authorUid);
    return m ? m.avatar : 'g:' + hashStr(msg.authorName || '?') % GRADIENTS.length;
  }

  /* ---------- ИИ-помощник в чате ----------
     Триггеры (регистр не важен): ИИ, ЫЫ, нейронка — в начале сообщения. */
  const AI_TRIGGER_RE = /^(\s*)(ии|ыы|нейронка)(?=\s|$)/i;
  let aiModel = 'fast'; // 'fast' — молния (быстро), 'smart' — мозг (умно, с фото/файлами)

  function aiTriggerInfo(text) {
    const m = AI_TRIGGER_RE.exec(text || '');
    if (!m) return null;
    const start = m[1].length;
    return { start, end: start + m[2].length };
  }
  function isAiInput(text) { return !!aiTriggerInfo(text); }

  // космический аватар «ЫЫ»
  function aiAvatar() {
    const node = el('div', 'avatar ai-avatar');
    node.textContent = 'Ы';
    return node;
  }

  // подсветка слова-триггера в зеркале поверх textarea
  function renderAiMirror(text) {
    const mirror = $('#aiMirror');
    if (!mirror) return;
    const info = aiTriggerInfo(text);
    if (!info) { mirror.textContent = ''; return; }
    mirror.textContent = '';
    mirror.appendChild(document.createTextNode(text.slice(0, info.start)));
    mirror.appendChild(el('span', 'ai-trig', text.slice(info.start, info.end)));
    // zero-width space в конце — чтобы высота зеркала совпадала с textarea
    // когда текст заканчивается переводом строки
    mirror.appendChild(document.createTextNode(text.slice(info.end) + String.fromCharCode(0x200B)));
  }

  function updateAiUi() {
    const input = $('#chatInput');
    const form = $('#chatForm');
    // во время редактирования сообщения режим ИИ не включаем
    const active = !state.editingId && isAiInput(input.value);
    form.classList.toggle('ai-mode', active);
    form.classList.toggle('ai-fast', active && aiModel === 'fast');
    form.classList.toggle('ai-smart', active && aiModel === 'smart');
    $('#aiModelToggle').classList.toggle('hidden', !active);
    renderAiMirror(active ? input.value : '');
    const mirror = $('#aiMirror');
    if (mirror) mirror.scrollTop = input.scrollTop;
  }

  function setAiModel(m) {
    aiModel = m;
    $('#aiModeFast').classList.toggle('active', m === 'fast');
    $('#aiModeSmart').classList.toggle('active', m === 'smart');
    // молния не умеет файлы/фото — снимаем вложение
    if (m === 'fast' && pending) clearPending();
    updateAiUi();
  }

  /* ---------- Построение сообщения ---------- */

  function prevMsgOf(msgId) {
    const i = state.msgOrder.indexOf(msgId);
    return i > 0 ? state.msgs.get(state.msgOrder[i - 1]) : null;
  }

  function buildMsg(msg) {
    const own = msg.authorUid === state.uid;
    const prev = prevMsgOf(msg.id);
    const cont = !!prev && prev.authorUid === msg.authorUid && msg.time - prev.time < 5 * 60 * 1000;

    const root = el('div', 'msg' + (own ? ' own' : '') + (cont ? ' cont' : '') + (msg.ai ? ' ai' : ''));
    root.dataset.id = msg.id;

    if (!own) {
      const slot = el('div', 'av-slot');
      if (msg.ai) {
        slot.appendChild(aiAvatar());
      } else {
        const av = avatarNode(authorAvatar(msg), msg.authorName);
        av.title = msg.authorName;
        if (App.makeAvatarClickable) App.makeAvatarClickable(av, authorAvatar(msg), msg.authorName);
        slot.appendChild(av);
      }
      root.appendChild(slot);
    }

    const bubble = el('div', 'bubble');
    // у ИИ имя «ЫЫ» показываем всегда (космическим стилем)
    if (!own && (!cont || msg.ai)) bubble.appendChild(el('div', 'msg-author', msg.authorName));

    if (msg.reply) {
      const q = el('div', 'msg-reply');
      q.appendChild(el('span', 'mr-author', msg.reply.author));
      q.appendChild(el('span', 'mr-text', msg.reply.text || ''));
      q.addEventListener('click', (e) => { e.stopPropagation(); jumpToMessage(msg.reply.id); });
      bubble.appendChild(q);
    }

    if (msg.image) {
      const img = new Image();
      img.className = 'msg-img';
      img.src = msg.image;
      img.alt = 'Фото';
      if (!msg.pending) img.addEventListener('click', () => openLightbox(msg.id));
      // фото в истории дорисовываются позже — держим прокрутку у низа
      img.addEventListener('load', () => { if (nearBottom()) scrollDown(); });
      bubble.appendChild(img);
    }
    if (msg.file) {
      const box = el('a', 'msg-file');
      box.href = fileUrl(msg);
      box.setAttribute('download', msg.file.name);
      box.title = 'Скачать ' + msg.file.name;
      const ic = el('span', 'mf-icon');
      ic.appendChild(icon('file'));
      box.appendChild(ic);
      const col = el('span', 'mf-meta');
      col.appendChild(el('span', 'mf-name', msg.file.name));
      col.appendChild(el('span', 'mf-size', fmtSize(msg.file.size)));
      box.appendChild(col);
      const dl = el('span', 'mf-dl');
      dl.appendChild(icon('download', true));
      box.appendChild(dl);
      bubble.appendChild(box);
    }
    if (msg.text) {
      const info = msg.aiQuery ? aiTriggerInfo(msg.text) : null;
      if (info) {
        // подсветить слово-триггер ИИ в сообщении участника
        const t = el('div', 'msg-text');
        t.appendChild(document.createTextNode(msg.text.slice(0, info.start)));
        t.appendChild(el('span', 'ai-trig', msg.text.slice(info.start, info.end)));
        t.appendChild(document.createTextNode(msg.text.slice(info.end)));
        bubble.appendChild(t);
      } else {
        bubble.appendChild(el('div', 'msg-text', msg.text));
      }
    }

    // одни эмодзи (до 8) — крупно, как стикер, без пузыря
    if (msg.text && !msg.image && !msg.file) {
      const sz = emojiSizeClass(emojiCount(msg.text));
      if (sz) bubble.classList.add('emoji-only', sz);
    }

    bubble.appendChild(el('div', 'reacts'));
    const meta = el('div', 'msg-meta');
    bubble.appendChild(meta);
    if (msg.pending) bubble.appendChild(el('span', 'msg-spinner'));
    root.appendChild(bubble);

    if (msg.pending) {
      refreshMeta(root, msg);
      return root; // у отправляющегося сообщения нет меню и реакций
    }

    root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMsgMenu(msg.id, e.clientX, e.clientY);
    });
    attachLongPress(root, (x, y) => openMsgMenu(msg.id, x, y));

    /* сенсорные жесты: двойной тап — сердечко; свайп влево — ответить (как в Telegram) */
    if (IS_TOUCH) {
      let lastTap = 0, lastX = 0, lastY = 0;
      let sx = 0, sy = 0, swiping = false;
      root.addEventListener('touchstart', (e) => {
        const t = e.touches[0]; sx = t.clientX; sy = t.clientY; swiping = false;
        bubble.style.transition = '';
      }, { passive: true });
      root.addEventListener('touchmove', (e) => {
        const t = e.touches[0]; const dx = t.clientX - sx, dy = t.clientY - sy;
        if (!swiping && dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.4) swiping = true;
        if (swiping) bubble.style.transform = 'translateX(' + Math.max(dx, -72) + 'px)';
      }, { passive: true });
      root.addEventListener('touchend', (e) => {
        if (swiping) {
          const cur = parseFloat((bubble.style.transform.match(/-?\d+\.?\d*/) || [0])[0]) || 0;
          bubble.style.transition = 'transform .2s';
          bubble.style.transform = '';
          setTimeout(() => { bubble.style.transition = ''; }, 220);
          if (cur <= -48) startReply(msg);
          return;
        }
        const t = e.changedTouches[0]; const now = Date.now();
        const close = Math.abs(t.clientX - lastX) < 35 && Math.abs(t.clientY - lastY) < 35;
        if (now - lastTap < 320 && close) { e.preventDefault(); react(msg.id, '❤️'); lastTap = 0; }
        else { lastTap = now; lastX = t.clientX; lastY = t.clientY; }
      });
    }

    refreshMeta(root, msg);
    refreshReacts(root, msg);
    return root;
  }

  function refreshMeta(node, msg) {
    $('.msg-meta', node).textContent = fmtTime(msg.time) + (msg.edited ? ' · изменено' : '');
  }

  function refreshReacts(node, msg) {
    const box = $('.reacts', node);
    box.textContent = '';
    const entries = Object.entries(msg.reactions || {});
    for (const [emoji, users] of entries) {
      if (!users.length) continue;
      const chip = el('button', 'react-chip');
      chip.type = 'button';
      if (users.some((u) => u.uid === state.uid)) chip.classList.add('mine');
      chip.appendChild(el('span', '', emoji));
      const avs = el('span', 'rc-avs');
      for (const u of users.slice(0, 3)) {
        const m = memberByUid(u.uid);
        avs.appendChild(avatarNode(m ? m.avatar : 'g:' + hashStr(u.name) % GRADIENTS.length, u.name));
      }
      chip.appendChild(avs);
      if (users.length > 3) chip.appendChild(el('span', '', String(users.length)));
      chip.title = users.map((u) => u.name).join(', ');
      chip.addEventListener('click', (e) => { e.stopPropagation(); react(msg.id, emoji); });
      box.appendChild(chip);
    }
  }

  function react(id, emoji) {
    App.socket.emit('chat:react', { id, emoji });
  }

  /* ---------- Меню сообщения ---------- */

  function openMsgMenu(id, x, y) {
    const msg = state.msgs.get(id);
    if (!msg) return;
    const own = msg.authorUid === state.uid;
    const items = [];

    // эфемерный P2P-файл: на сервере его нет, поэтому только локальные
    // действия (реакции/закреп/удаление через сервер тут не сработают)
    if (msg.local) {
      if (msg.text) {
        items.push({
          label: 'Копировать текст', icon: 'copy',
          onClick: async () => { await copyText(msg.text); toast('Текст скопирован'); },
        });
      }
      items.push({
        label: 'Убрать у себя', icon: 'trash', danger: true,
        onClick: () => removeLocalMsg(id),
      });
      showMenu(items, x, y);
      return;
    }

    const reactRow = el('div', 'menu-reacts');
    for (const e of REACTIONS) {
      const b = el('button', 'qr', e);
      b.type = 'button';
      b.addEventListener('click', () => { hideMenu(); react(id, e); });
      reactRow.appendChild(b);
    }
    items.push({ custom: reactRow });
    items.push({ sep: true });

    items.push({ label: 'Ответить', icon: 'reply', onClick: () => startReply(msg) });

    if (msg.text) {
      items.push({
        label: 'Копировать текст', icon: 'copy',
        onClick: async () => { await copyText(msg.text); toast('Текст скопирован'); },
      });
    }
    items.push({
      label: state.pinnedId === id ? 'Открепить' : 'Закрепить', icon: 'pin',
      onClick: () => App.socket.emit('chat:pin', { id: state.pinnedId === id ? null : id }),
    });
    if (own && msg.text) {
      items.push({ label: 'Изменить', icon: 'edit', onClick: () => startEdit(msg) });
    }
    if (own || isSelfHost()) {
      items.push({
        label: 'Удалить', icon: 'trash', danger: true,
        onClick: async () => {
          if (await confirmDlg('Удалить сообщение?', 'Удалить')) {
            App.socket.emit('chat:delete', { id });
          }
        },
      });
    }
    showMenu(items, x, y);
  }

  /* ---------- Редактирование ---------- */

  function startEdit(msg) {
    cancelReply();
    state.editingId = msg.id;
    $('#editBar').classList.remove('hidden');
    const input = $('#chatInput');
    input.value = msg.text;
    input.focus();
    autoGrow();
  }

  function cancelEdit() {
    state.editingId = null;
    $('#editBar').classList.add('hidden');
    $('#chatInput').value = '';
    autoGrow();
  }

  /* ---------- Индикатор «печатает» ---------- */

  const typingMap = new Map(); // memberId -> timeout
  let sentTyping = false;
  let typingIdleTimer = null;

  function emitTyping(on) {
    if (!state.joined || sentTyping === on) return;
    sentTyping = on;
    App.socket.emit('typing', { on });
  }

  function pingTyping() {
    emitTyping(true);
    clearTimeout(typingIdleTimer);
    typingIdleTimer = setTimeout(() => emitTyping(false), 2500);
  }

  function setTyping(memberId, on) {
    clearTimeout(typingMap.get(memberId));
    if (on) {
      // страховка: если событие «закончил» потерялось, убираем сами
      typingMap.set(memberId, setTimeout(() => setTyping(memberId, false), 6000));
    } else {
      typingMap.delete(memberId);
    }
    renderTyping();
  }

  // «ЫЫ печатает» — космический индикатор генерации ответа ИИ
  let aiTyping = false;
  let aiTypingTimer = null;
  function setAiTyping(on) {
    aiTyping = on;
    clearTimeout(aiTypingTimer);
    // страховка от потерянного «выключить»
    if (on) aiTypingTimer = setTimeout(() => { aiTyping = false; renderTyping(); }, 60000);
    renderTyping();
    if (on && App.notifyChat) App.notifyChat();
  }

  function renderTyping() {
    const row = $('#typingRow');
    const keep = nearBottom();
    row.textContent = '';
    for (const id of typingMap.keys()) {
      const m = state.members.get(id);
      if (!m || id === state.selfId) continue;
      const item = el('div', 'typing-item');
      item.appendChild(avatarNode(m.avatar, m.name));
      const bubble = el('div', 'typing-bubble');
      bubble.appendChild(el('span', 'dot'));
      bubble.appendChild(el('span', 'dot'));
      bubble.appendChild(el('span', 'dot'));
      item.appendChild(bubble);
      item.title = m.name + ' печатает…';
      row.appendChild(item);
    }
    if (aiTyping) {
      const item = el('div', 'typing-item ai');
      item.appendChild(aiAvatar());
      const bubble = el('div', 'typing-bubble');
      bubble.appendChild(el('span', 'dot'));
      bubble.appendChild(el('span', 'dot'));
      bubble.appendChild(el('span', 'dot'));
      item.appendChild(bubble);
      item.title = 'ЫЫ печатает…';
      row.appendChild(item);
    }
    if (keep && row.children.length) scrollDown();
  }

  /* ---------- Закреплённое сообщение ---------- */

  function setPinned(id) {
    state.pinnedId = id;
    renderPinned();
  }

  function renderPinned() {
    const bar = $('#pinnedBar');
    const msg = state.pinnedId ? state.msgs.get(state.pinnedId) : null;
    if (!msg) {
      bar.classList.add('hidden');
      return;
    }
    $('#pinAuthor').textContent = msg.authorName;
    $('#pinText').textContent = msg.text || (msg.image ? '📷 Фото' : (msg.file ? '📎 ' + msg.file.name : ''));
    bar.classList.remove('hidden');
  }

  function jumpToMessage(id) {
    const node = $(`.msg[data-id="${id}"]`);
    if (!node) { toast('Сообщение недоступно'); return; }
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }
  function jumpToPinned() { if (state.pinnedId) jumpToMessage(state.pinnedId); }

  /* ---------- Ответ на сообщение ---------- */

  let replyingTo = null; // { id, author, text }

  function msgPreview(msg) {
    return msg.text || (msg.image ? '📷 Фото' : (msg.file ? '📎 ' + msg.file.name : ''));
  }

  function startReply(msg) {
    if (state.editingId) cancelEdit();
    replyingTo = { id: msg.id, author: msg.authorName, text: msgPreview(msg) };
    $('#replyAuthor').textContent = replyingTo.author;
    $('#replyText').textContent = replyingTo.text;
    $('#replyBar').classList.remove('hidden');
    $('#chatInput').focus();
  }

  function cancelReply() {
    replyingTo = null;
    $('#replyBar').classList.add('hidden');
  }

  /* ---------- Прикрепление файла (как в Telegram) ---------- */

  let pending = null; // { image } или { file: {name, mime, size, data} }

  async function setPendingFromFile(f) {
    if (!f) return;
    if (state.editingId) cancelEdit();
    try {
      if (f.type.startsWith('image/')) {
        // 1280px / 0.8 — быстрее загрузка при почти неотличимом качестве
        pending = { image: await compressImage(f, 1280, 0.8) };
      } else if (f.size > 5 * 1024 * 1024) {
        // Большой файл (>5 МБ) идёт НАПРЯМУЮ между людьми по WebRTC Data
        // Channel, минуя сервер: лимит выше, быстрее, не грузит историю.
        // Доступен, пока отправитель в сети (P2P, не хранится на сервере).
        if (f.size > 100 * 1024 * 1024) {
          toast('Файл больше 100 МБ — слишком большой даже для прямой передачи', true);
          return;
        }
        pending = { bigFile: f };
      } else {
        // мелкий файл — через сервер: попадает в историю, виден зашедшим позже
        pending = {
          file: {
            name: f.name || 'файл',
            mime: f.type || 'application/octet-stream',
            size: f.size,
            data: await readAsDataURL(f),
          },
        };
      }
    } catch {
      toast('Не удалось обработать файл', true);
      return;
    }
    renderAttachBar();
    $('#chatInput').focus();
  }

  function clearPending() {
    pending = null;
    renderAttachBar();
  }

  function renderAttachBar() {
    const bar = $('#attachBar');
    const input = $('#chatInput');
    bar.textContent = '';
    if (!pending) {
      bar.classList.add('hidden');
      input.placeholder = 'Сообщение…';
      return;
    }
    if (pending.image) {
      const img = new Image();
      img.className = 'attach-thumb';
      img.src = pending.image;
      bar.appendChild(img);
      const meta = el('div', 'attach-meta');
      meta.appendChild(el('div', 'attach-name', 'Фото'));
      meta.appendChild(el('div', 'attach-size', 'будет отправлено с подписью'));
      bar.appendChild(meta);
    } else {
      const f = pending.bigFile || pending.file;
      const ic = el('span', 'attach-file-ic');
      ic.appendChild(icon('file'));
      bar.appendChild(ic);
      const meta = el('div', 'attach-meta');
      meta.appendChild(el('div', 'attach-name', f.name));
      // у большого файла подсказываем, что он уйдёт напрямую (P2P)
      meta.appendChild(el('div', 'attach-size',
        fmtSize(f.size) + (pending.bigFile ? ' · напрямую (P2P)' : '')));
      bar.appendChild(meta);
    }
    const x = el('button', 'icon-btn-mini');
    x.type = 'button';
    x.title = 'Убрать';
    x.appendChild(icon('close', true));
    x.addEventListener('click', clearPending);
    bar.appendChild(x);
    bar.classList.remove('hidden');
    input.placeholder = 'Подпись…';
  }

  /* ---------- Отправка ---------- */

  /* сообщение с фото или файлом сразу появляется в чате со спиннером,
     пока грузится на сервер — как в Telegram, ничего не «пропадает» */
  const pendingSendIds = [];

  function addPendingMsg(payload, reply) {
    const temp = {
      id: 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      authorUid: state.uid,
      authorName: state.name,
      text: payload.text || '',
      image: payload.image || null,
      file: payload.file || null,
      reply: reply || null,
      time: Date.now(),
      edited: false,
      reactions: {},
      pending: true,
    };
    state.msgs.set(temp.id, temp);
    state.msgOrder.push(temp.id);
    const node = buildMsg(temp);
    node.classList.add('pending');
    list().appendChild(node);
    scrollDown();
    pendingSendIds.push(temp.id);
    return temp.id;
  }

  function removePending(tempId) {
    const id = tempId || pendingSendIds[0];
    if (!id) return;
    const i = pendingSendIds.indexOf(id);
    if (i !== -1) pendingSendIds.splice(i, 1);
    state.msgs.delete(id);
    const oi = state.msgOrder.indexOf(id);
    if (oi !== -1) state.msgOrder.splice(oi, 1);
    const node = $(`.msg[data-id="${id}"]`);
    if (node) node.remove();
  }

  function sendMedia(payload, reply) {
    const tempId = addPendingMsg(payload, reply);
    let done = false;
    const fail = (text) => {
      if (done) return;
      done = true;
      removePending(tempId);
      toast(text, true);
    };
    const guard = setTimeout(() => fail('Не удалось отправить — проверьте связь'), 20000);
    App.socket.emit('chat:send', payload, (res) => {
      clearTimeout(guard);
      if (res && res.error) fail(res.error);
      else done = true; // настоящий пузырь придёт событием chat:new
    });
  }

  /* ---------- Большие файлы напрямую между людьми (P2P, Data Channel) ----------
     Файл не идёт через сервер: лимит выше (100 МБ), быстрее, не засоряет
     историю. Цена — он эфемерный: доступен, пока отправитель в сети, и не
     виден тем, кто зайдёт позже. У отправителя сразу появляется свой пузырь
     с прогрессом, у получателей — по мере приёма. */
  function setFileProgress(node, frac) {
    if (!node) return;
    const sz = node.querySelector('.mf-size');
    if (sz) sz.textContent = frac >= 1 ? 'отправлено' : 'отправка ' + Math.round(frac * 100) + '%';
    const box = node.querySelector('.msg-file');
    if (box) box.classList.toggle('sending', frac < 1);
  }

  function sendBigFile(file, caption, reply) {
    if (!RTC.peerCount) {
      toast('Большой файл можно отправить, только когда в комнате есть кто-то ещё', true);
      return;
    }
    const id = 'p2p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const msg = {
      id, authorUid: state.uid, authorName: state.name,
      text: caption || '',
      file: { name: file.name || 'файл', mime: file.type || 'application/octet-stream', size: file.size },
      reply: reply || null,
      _blobUrl: URL.createObjectURL(file), // у отправителя сразу доступен сам файл
      local: true, time: Date.now(), edited: false, reactions: {},
    };
    state.msgs.set(id, msg);
    state.msgOrder.push(id);
    const node = buildMsg(msg);
    list().appendChild(node);
    scrollDown();
    setFileProgress(node, 0);
    RTC.sendFile(file, (frac) => setFileProgress(node, frac))
      .then(() => setFileProgress(node, 1))
      .catch(() => { setFileProgress(node, 1); toast('Не удалось передать файл части участников', true); });
  }

  // убрать локальное (эфемерное P2P) сообщение только у себя
  function removeLocalMsg(id) {
    const msg = state.msgs.get(id);
    if (msg && msg._blobUrl) { try { URL.revokeObjectURL(msg._blobUrl); } catch {} }
    state.msgs.delete(id);
    const i = state.msgOrder.indexOf(id);
    if (i !== -1) state.msgOrder.splice(i, 1);
    const node = $(`.msg[data-id="${id}"]`);
    if (node) node.remove();
  }

  // принят файл по P2P от участника — показываем как обычное сообщение
  function addP2PFile(peerId, f) {
    const m = state.members.get(peerId);
    const msg = {
      id: 'p2p-' + f.id, authorUid: m ? m.uid : 'p2p:' + peerId, authorName: m ? m.name : 'Участник',
      text: '',
      file: { name: f.name, mime: f.mime, size: f.size },
      reply: null,
      _blobUrl: URL.createObjectURL(f.blob),
      local: true, time: Date.now(), edited: false, reactions: {},
    };
    add(msg);
  }

  function submit() {
    const input = $('#chatInput');
    const text = input.value.trim();
    emitTyping(false);
    if (state.editingId) {
      const id = state.editingId;
      if (text) App.socket.emit('chat:edit', { id, text });
      cancelEdit();
      return;
    }
    const replyTo = replyingTo ? replyingTo.id : null;
    const replySnippet = replyingTo ? { id: replyingTo.id, author: replyingTo.author, text: replyingTo.text } : null;

    // запрос к ИИ (сообщение начинается с триггера ИИ/ЫЫ/нейронка)
    if (isAiInput(text)) {
      const payload = { text, model: aiModel };
      if (aiModel === 'smart' && pending) {
        if (pending.image) payload.image = pending.image;
        else if (pending.file) payload.file = pending.file;
      }
      if (replyTo) payload.replyTo = replyTo;
      App.socket.emit('ai:ask', payload);
      clearPending();
      cancelReply();
      input.value = '';
      autoGrow();
      updateAiUi();
      return;
    }

    if (pending) {
      // большой файл — прямая P2P-передача (Data Channel), не через сервер
      if (pending.bigFile) {
        const f = pending.bigFile;
        clearPending();
        cancelReply();
        input.value = '';
        autoGrow();
        sendBigFile(f, text, replySnippet);
        return;
      }
      const payload = { text };
      if (pending.image) payload.image = pending.image;
      else payload.file = pending.file;
      if (replyTo) payload.replyTo = replyTo;
      clearPending();
      cancelReply();
      input.value = '';
      autoGrow();
      sendMedia(payload, replySnippet);
      return;
    }
    if (!text) return;
    input.value = '';
    autoGrow();
    const payload = { text };
    if (replyTo) payload.replyTo = replyTo;
    cancelReply();
    App.socket.emit('chat:send', payload, (res) => {
      if (res && res.error) toast(res.error, true);
    });
  }

  /* ---------- Применение событий ---------- */

  function add(msg, opts) {
    // пришло наше сообщение с сервера — убираем временный пузырь-спиннер
    if (msg.authorUid === state.uid && pendingSendIds.length && (msg.image || msg.file)) {
      removePending();
    }
    state.msgs.set(msg.id, msg);
    state.msgOrder.push(msg.id);
    const keep = nearBottom() || msg.authorUid === state.uid;
    list().appendChild(buildMsg(msg));
    if (keep || (opts && opts.force)) scrollDown();
    // уведомление в полноэкранном режиме
    if (msg.authorUid !== state.uid && App.isStageFullscreen && App.isStageFullscreen()) {
      fsToast(msg);
    }
    // точка на мобильной вкладке «Чат», если она не открыта
    if (msg.authorUid !== state.uid && App.notifyChat) App.notifyChat();
  }

  /* системная «надпись-уведомление» по центру чата (вошёл/вышел,
     трансляция, смена кода, исключение, назначение админа) */
  function addSystem(text) {
    if (!text) return;
    const keep = nearBottom();
    const node = el('div', 'msg-system');
    node.appendChild(el('span', 'msg-system-text', text));
    list().appendChild(node);
    if (keep) scrollDown();
    if (App.notifyChat) App.notifyChat();
  }

  function applyEdit(data) {
    const msg = state.msgs.get(data.id);
    if (!msg) return;
    msg.text = data.text;
    msg.edited = true;
    const node = $(`.msg[data-id="${data.id}"]`);
    if (node) {
      const textNode = $('.msg-text', node);
      if (textNode) textNode.textContent = msg.text;
      refreshMeta(node, msg);
    }
  }

  function applyDelete(data) {
    state.msgs.delete(data.id);
    const i = state.msgOrder.indexOf(data.id);
    if (i !== -1) state.msgOrder.splice(i, 1);
    const node = $(`.msg[data-id="${data.id}"]`);
    if (node) node.remove();
    if (state.editingId === data.id) cancelEdit();
  }

  function applyReacts(data) {
    const msg = state.msgs.get(data.id);
    if (!msg) return;
    msg.reactions = data.reactions;
    const node = $(`.msg[data-id="${data.id}"]`);
    if (node) refreshReacts(node, msg);
  }

  function reset(messages) {
    state.msgs.clear();
    state.msgOrder = [];
    list().textContent = '';
    for (const t of typingMap.values()) clearTimeout(t);
    typingMap.clear();
    renderTyping();
    sentTyping = false;
    for (const m of messages) {
      state.msgs.set(m.id, m);
      state.msgOrder.push(m.id);
      list().appendChild(buildMsg(m));
    }
    clearPending();
    cancelReply();
    pendingSendIds.length = 0;
    renderPinned();
    scrollDown();
  }

  /* ---------- Уведомления на полном экране ---------- */

  function fsToast(msg) {
    const wrap = $('#fsToasts');
    const t = el('div', 'fs-toast');
    t.appendChild(avatarNode(authorAvatar(msg), msg.authorName));
    const col = el('div');
    col.appendChild(el('div', 'ft-name', msg.authorName));
    col.appendChild(el('div', 'ft-text', msg.text || (msg.image ? '📷 Фото' : (msg.file ? '📎 ' + msg.file.name : ''))));
    t.appendChild(col);
    wrap.appendChild(t);
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 320);
    }, 4000);
    while (wrap.children.length > 4) wrap.firstChild.remove();
  }

  /* ---------- Лайтбокс ---------- */

  let lbIds = [];
  let lbIdx = 0;

  function imageIds() {
    return state.msgOrder.filter((id) => {
      const m = state.msgs.get(id);
      return m && m.image && !m.pending; // отправляющиеся фото не листаем
    });
  }

  function openLightbox(msgId) {
    lbIds = imageIds();
    lbIdx = Math.max(0, lbIds.indexOf(msgId));
    if (!lbIds.length) return;
    renderLb();
    $('#lightbox').classList.remove('hidden');
  }

  function renderLb() {
    const msg = state.msgs.get(lbIds[lbIdx]);
    if (!msg) return closeLightbox();
    $('#lbImg').src = msg.image;
    $('#lbCounter').textContent = (lbIdx + 1) + ' / ' + lbIds.length;
    $('#lbDownload').href = msg.image;
    $('#lbDownload').setAttribute('download', 'photo_' + fmtTime(msg.time).replace(':', '-') + '.jpg');
    $('#lbPrev').classList.toggle('hidden', lbIds.length < 2);
    $('#lbNext').classList.toggle('hidden', lbIds.length < 2);
  }

  function lbStep(d) {
    lbIdx = (lbIdx + d + lbIds.length) % lbIds.length;
    renderLb();
  }

  function closeLightbox() {
    $('#lightbox').classList.add('hidden');
    $('#lbImg').src = '';
  }

  function lightboxOpen() {
    return !$('#lightbox').classList.contains('hidden');
  }

  /* ---------- Инициализация ---------- */

  function init() {
    const input = $('#chatInput');

    $('#chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      submit();
    });
    $('#btnCancelEdit').addEventListener('click', cancelEdit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.editingId) { cancelEdit(); return; }
      // Enter — отправить, Shift+Enter — перенос строки (как в Telegram)
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });

    /* «печатает»: на сенсорных — пока открыта клавиатура (фокус),
       на ПК — пока реально печатает */
    input.addEventListener('input', () => {
      autoGrow();
      updateAiUi();
      if (input.value) pingTyping();
      else emitTyping(false);
    });
    input.addEventListener('scroll', () => {
      const mirror = $('#aiMirror');
      if (mirror) mirror.scrollTop = input.scrollTop;
    });
    if (IS_TOUCH) {
      input.addEventListener('focus', () => emitTyping(true));
    }
    input.addEventListener('blur', () => {
      clearTimeout(typingIdleTimer);
      emitTyping(false);
    });

    /* выбор модели ИИ: молния (быстро) / мозг (умно, с фото и файлами) */
    $('#aiModeFast').addEventListener('click', () => setAiModel('fast'));
    $('#aiModeSmart').addEventListener('click', () => setAiModel('smart'));
    setAiModel('fast'); // по умолчанию — молния

    /* лайтбокс */
    $('#lbClose').addEventListener('click', closeLightbox);
    $('#lbPrev').addEventListener('click', () => lbStep(-1));
    $('#lbNext').addEventListener('click', () => lbStep(1));
    $('#lightbox').addEventListener('click', (e) => {
      if (e.target === $('#lightbox')) closeLightbox();
    });
    document.addEventListener('keydown', (e) => {
      if (!lightboxOpen()) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') lbStep(-1);
      else if (e.key === 'ArrowRight') lbStep(1);
    });

    /* кнопка прикрепления файла (и на ПК, и на мобильных) */
    $('#btnAttach').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      setPendingFromFile(f);
    });

    /* закреплённое сообщение */
    $('#pinnedBar').addEventListener('click', (e) => {
      if (e.target.closest('.icon-btn-mini')) return;
      jumpToPinned();
    });
    $('#btnUnpin').addEventListener('click', () => {
      App.socket.emit('chat:pin', { id: null });
    });

    /* отмена ответа */
    $('#btnCancelReply').addEventListener('click', cancelReply);
    $('#chatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && replyingTo) cancelReply();
    });

    /* перетаскивание файлов */
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!state.joined) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        dragDepth++;
        $('#dropOverlay').classList.remove('hidden');
      }
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('#dropOverlay').classList.add('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      $('#dropOverlay').classList.add('hidden');
      if (!state.joined) return;
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) setPendingFromFile(file);
    });

    /* вставка из буфера обмена */
    input.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          e.preventDefault();
          setPendingFromFile(it.getAsFile());
          return;
        }
      }
    });
  }

  return { init, add, addSystem, addP2PFile, applyEdit, applyDelete, applyReacts, reset, cancelEdit, setTyping, setPinned, setAiTyping };
})();
