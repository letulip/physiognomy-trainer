'use strict';
/*
 * Физиогномика – тренажёр. Вся логика интерфейса: рендер экранов, сборка SRS-сессий,
 * клавиатура. Модуль опирается на глобалы DATA (data.js), SRS (srs.js), StoreCore (store.js),
 * которые подключены в index.html скриптами до этого файла.
 */
(function () {
  const APP_VERSION = '1.1.0';

  // ---------- индекс данных (строится один раз при загрузке) ----------
  const byId = {};
  const flatCards = []; // [{ id, q, a, note, section:{id,title} }]
  DATA.sections.forEach((section) => {
    section.items.forEach((item) => {
      const card = {
        id: item.id,
        q: item.q,
        a: item.a,
        note: item.note,
        section: { id: section.id, title: section.title },
      };
      byId[item.id] = card;
      flatCards.push(card);
    });
  });

  // ---------- состояние ----------
  let store = null;
  let activeScreen = 'screen-home';
  let cardsSession = null; // { queue:[{id,dir}], index, total, phase:'question'|'answered'|'graded', hint }
  let troubleSession = null; // та же форма
  let forgotSession = null; // та же форма (повторение очереди «Забытое»)
  let quizSession = null; // { queue:[{id,dir,options}], index, total, selected, answered, score, mistakes, sectionId, sectionLabel, lastHint }
  let lastResults = null; // { score, total, mistakes, sectionId }

  // ---------- мелкие утилиты ----------

  function escapeHtml(value) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => map[ch]);
  }

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatDateShort(iso) {
    const parts = String(iso).split('-');
    if (parts.length !== 3) return iso;
    return parts[2] + '.' + parts[1];
  }

  // Русское склонение: plural(3, 'ответ', 'ответа', 'ответов') -> 'ответа'.
  function plural(n, one, few, many) {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 15) return many;
    if (last === 1) return one;
    if (last >= 2 && last <= 4) return few;
    return many;
  }

  // ---------- прогресс карточек ----------

  function getProgress(cardId) {
    let p = store.progress[cardId];
    if (!p) {
      p = { fwd: SRS.newForm(), rev: SRS.newForm(), lastSeen: 0 };
      store.progress[cardId] = p;
    } else {
      if (!p.fwd) p.fwd = SRS.newForm();
      if (!p.rev) p.rev = SRS.newForm();
    }
    return p;
  }

  // Чтение прогресса без записи в стор: для рендера и подсчётов. Запись прогресса
  // (getProgress) происходит только при реальном ответе на карточку.
  function peekProgress(cardId) {
    const p = store.progress[cardId];
    if (!p) return { fwd: SRS.newForm(), rev: SRS.newForm(), lastSeen: 0 };
    return {
      fwd: p.fwd || SRS.newForm(),
      rev: p.rev || SRS.newForm(),
      lastSeen: p.lastSeen || 0,
    };
  }

  function saveNow() {
    StoreCore.saveStore(store);
  }

  // Настоящие «ошибки»: карточка с зафиксированной ошибкой либо форма, которая уже
  // была стабильной (peak прошёл гейт), но распалась ниже гейта. Свежие карточки в
  // процессе обычного изучения сюда не попадают.
  function inTroublePool(cardId) {
    const p = peekProgress(cardId);
    const wrongCount = store.wrong[cardId] || 0;
    const weakFwd = p.fwd.lvl < SRS.SCHEDULE_GATE && p.fwd.peak >= SRS.SCHEDULE_GATE;
    const weakRev = p.rev.lvl < SRS.SCHEDULE_GATE && p.rev.peak >= SRS.SCHEDULE_GATE;
    return wrongCount > 0 || weakFwd || weakRev;
  }

  function troublePool() {
    return flatCards.filter((c) => inTroublePool(c.id));
  }

  // Очередь «Забытое»: карточки, отмеченные оценкой «Забыл». Выход из очереди –
  // уверенное «Знал» в этом режиме, когда обе формы на стабильном уровне.
  function forgotPool() {
    return flatCards.filter((c) => store.forgot[c.id]);
  }

  // ---------- навигация между экранами ----------

  function show(name) {
    // Сбрасываем фокус: иначе он остаётся на скрытой кнопке прежнего экрана
    // и клавиатурные шорткаты уходят «в никуда».
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    document.querySelectorAll('.screen').forEach((el) => el.classList.add('hidden'));
    const target = document.getElementById(name);
    if (target) target.classList.remove('hidden');
    activeScreen = name;
    window.scrollTo(0, 0);
    renderScreen(name);
    wireNav();
  }

  function wireNav() {
    document.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => show(b.dataset.go);
    });
  }

  function renderScreen(name) {
    if (name === 'screen-home') renderHome();
    else if (name === 'screen-learn') renderLearn();
    else if (name === 'screen-cards') startOrRenderCards();
    else if (name === 'screen-quiz') { if (quizSession) renderQuizRun(); else renderQuizSetup(); }
    else if (name === 'screen-results') renderResults();
    else if (name === 'screen-trouble') startOrRenderTrouble();
    else if (name === 'screen-forgot') startOrRenderForgot();
    else if (name === 'screen-progress') renderProgress();
  }

  function exitToHome() {
    cardsSession = null;
    troubleSession = null;
    forgotSession = null;
    quizSession = null;
    show('screen-home');
  }

  // ---------- домашний экран ----------

  // Повторения считаем в ФОРМАХ (вопросах): у карточки их две, обе могут ждать
  // повторения одновременно – тогда в сессию попадут оба вопроса.
  function countDueForms(now) {
    let due = 0;
    flatCards.forEach((c) => {
      const p = peekProgress(c.id);
      if (SRS.isReviewDue(p.fwd, now)) due += 1;
      if (SRS.isReviewDue(p.rev, now)) due += 1;
    });
    return due;
  }

  function renderHome() {
    const now = Date.now();
    let mastered = 0;
    let newCount = 0;
    flatCards.forEach((c) => {
      const stage = SRS.stageOf(peekProgress(c.id));
      if (stage === 'known' || stage === 'gold') mastered += 1;
      if (stage === 'new') newCount += 1;
    });
    const dueForms = countDueForms(now);

    const summaryEl = document.getElementById('home-summary');
    if (summaryEl) {
      summaryEl.innerHTML =
        '<span class="num">' + flatCards.length + '</span> ' + plural(flatCards.length, 'карточка', 'карточки', 'карточек') + ' всего · ' +
        '<span class="num">' + mastered + '</span> освоено · ' +
        '<span class="num">' + dueForms + '</span> к повторению сегодня';
    }

    const badgeCards = document.getElementById('badge-cards');
    if (badgeCards) {
      const newPart = Math.min(newCount, store.settings.newPerSession);
      let badgeText = 'нечего повторять';
      if (dueForms > 0 && newPart > 0) badgeText = dueForms + ' к повторению + ' + newPart + ' новых';
      else if (dueForms > 0) badgeText = dueForms + ' к повторению';
      else if (newPart > 0) badgeText = newPart + ' новых';
      badgeCards.textContent = badgeText;
    }

    const troubleCount = troublePool().length;
    const badgeTrouble = document.getElementById('badge-trouble');
    if (badgeTrouble) badgeTrouble.textContent = String(troubleCount);
    const navTrouble = document.getElementById('nav-trouble');
    if (navTrouble) navTrouble.disabled = troubleCount === 0;

    const forgotCount = forgotPool().length;
    const badgeForgot = document.getElementById('badge-forgot');
    if (badgeForgot) badgeForgot.textContent = String(forgotCount);
    const navForgot = document.getElementById('nav-forgot');
    if (navForgot) navForgot.disabled = forgotCount === 0;

    wireNav();
  }

  // ---------- справочник ----------

  function renderLearn() {
    const listEl = document.getElementById('learn-sections');
    const aboutEl = document.getElementById('learn-about');
    const searchInput = document.getElementById('learn-search');
    if (!listEl) return;

    const query = ((searchInput && searchInput.value) || '').trim().toLowerCase();

    let html = '';
    DATA.sections.forEach((section) => {
      const items = section.items.filter((item) => {
        if (!query) return true;
        const hay = (item.q + ' ' + item.a + ' ' + (item.note || '')).toLowerCase();
        return hay.includes(query);
      });
      if (items.length === 0) return;
      html += '<section class="learn-section">';
      html += '<h2>' + escapeHtml(section.title) + '</h2>';
      if (section.intro) html += '<p class="section-intro">' + escapeHtml(section.intro) + '</p>';
      html += '<ul class="learn-list">';
      items.forEach((item) => {
        html += '<li class="learn-item">';
        html += '<div class="learn-q">' + escapeHtml(item.q) + '</div>';
        html += '<div class="learn-a">' + escapeHtml(item.a) + '</div>';
        if (item.note) html += '<div class="learn-note">' + escapeHtml(item.note) + '</div>';
        html += '</li>';
      });
      html += '</ul></section>';
    });
    if (!html) html = '<p class="empty-note">Ничего не найдено.</p>';
    listEl.innerHTML = html;

    if (aboutEl) {
      if (query) {
        aboutEl.innerHTML = '';
      } else {
        let aboutHtml = '<section class="learn-about"><h2>' + escapeHtml(DATA.about.title) + '</h2>';
        DATA.about.paragraphs.forEach((p) => {
          aboutHtml += '<p>' + escapeHtml(p) + '</p>';
        });
        aboutHtml += '</section>';
        aboutEl.innerHTML = aboutHtml;
      }
    }
    wireNav();
  }

  // ---------- общий рендер «перевёрнутой карточки» (карточки и работа над ошибками) ----------

  function flipCardHtml(card, dir, phase, hint) {
    const dirLabel = dir === 'fwd' ? 'Признак → трактовка' : 'Трактовка → признак';
    const question = dir === 'fwd' ? card.q : card.a;
    const answer = dir === 'fwd' ? card.a : card.q;
    const revealed = phase !== 'question';

    let html = '<div class="flip-card" id="flip-card" role="button" tabindex="0" aria-pressed="' + (revealed ? 'true' : 'false') + '">';
    html += '<span class="eyebrow">' + escapeHtml(card.section.title) + ' · ' + escapeHtml(dirLabel) + '</span>';
    html += '<div class="card-question">' + escapeHtml(question) + '</div>';
    if (revealed) {
      html += '<div class="card-answer">' + escapeHtml(answer) + '</div>';
      if (card.note) html += '<div class="card-note">' + escapeHtml(card.note) + '</div>';
    } else {
      html += '<div class="card-hint-line">Нажмите, Space или Enter, чтобы перевернуть</div>';
    }
    html += '</div>';

    if (phase === 'answered') {
      html += '<div class="grade-buttons">';
      html += '<button type="button" class="btn-grade badx" id="grade-no">Не знал <span class="key-hint">1</span></button>';
      html += '<button type="button" class="btn-grade forgotx" id="grade-forgot">Забыл <span class="key-hint">2</span></button>';
      html += '<button type="button" class="btn-grade good" id="grade-yes">Знал <span class="key-hint">3</span></button>';
      html += '</div>';
    } else if (phase === 'graded') {
      html += '<div class="hint-line" aria-live="polite">' + escapeHtml(hint || '') + '</div>';
      html += '<div class="advance-line">Нажмите, Space или Enter для следующей карточки</div>';
    }
    return html;
  }

  function wireFlipCard(session, onFlip, onGrade, onAdvance) {
    const el = document.getElementById('flip-card');
    if (el) {
      el.onclick = () => {
        if (session.phase === 'question') onFlip();
        else if (session.phase === 'graded') onAdvance();
      };
    }
    const noBtn = document.getElementById('grade-no');
    const forgotBtn = document.getElementById('grade-forgot');
    const yesBtn = document.getElementById('grade-yes');
    if (noBtn) noBtn.onclick = () => onGrade('no');
    if (forgotBtn) forgotBtn.onclick = () => onGrade('forgot');
    if (yesBtn) yesBtn.onclick = () => onGrade('yes');
  }

  function emptyStateHtml(message, btnId, btnLabel, useDataGo) {
    let html = '<div class="empty-state"><p>' + escapeHtml(message) + '</p>';
    if (useDataGo) {
      html += '<button type="button" class="btn-primary" data-go="' + escapeHtml(btnId) + '">' + escapeHtml(btnLabel) + '</button>';
    } else {
      html += '<button type="button" class="btn-primary" id="' + escapeHtml(btnId) + '">' + escapeHtml(btnLabel) + '</button>';
    }
    html += '</div>';
    return html;
  }

  function handleFlipKey(e, session, onFlip, onGrade, onAdvance) {
    if (!session || session.index >= session.total) return;
    if (session.phase === 'question' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      onFlip();
    } else if (session.phase === 'answered' && (e.key === '1' || e.key === '2' || e.key === '3')) {
      e.preventDefault();
      onGrade(e.key === '1' ? 'no' : (e.key === '2' ? 'forgot' : 'yes'));
    } else if (session.phase === 'graded' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      onAdvance();
    }
  }

  // ---------- карточки ----------

  function buildCardsQueue(now) {
    const due = [];
    flatCards.forEach((c) => {
      const p = peekProgress(c.id);
      if (SRS.isReviewDue(p.fwd, now)) due.push({ id: c.id, dir: 'fwd' });
      if (SRS.isReviewDue(p.rev, now)) due.push({ id: c.id, dir: 'rev' });
    });
    const newOnes = flatCards.filter((c) => SRS.stageOf(peekProgress(c.id)) === 'new');
    shuffleInPlace(newOnes);
    const newPicked = newOnes.slice(0, store.settings.newPerSession).map((c) => (
      { id: c.id, dir: SRS.chooseDirection(peekProgress(c.id), now) }
    ));
    const queue = due.concat(newPicked);
    shuffleInPlace(queue);
    return queue;
  }

  function weakestQueue(now, limit) {
    const sorted = flatCards.slice().sort((a, b) => SRS.minLvl(peekProgress(a.id)) - SRS.minLvl(peekProgress(b.id)));
    const picked = sorted.slice(0, limit || 10);
    const queue = picked.map((c) => ({ id: c.id, dir: SRS.chooseDirection(peekProgress(c.id), now) }));
    return shuffleInPlace(queue);
  }

  function startOrRenderCards() {
    if (!cardsSession) {
      const queue = buildCardsQueue(Date.now());
      cardsSession = { queue, index: 0, total: queue.length, phase: 'question', hint: '' };
    }
    renderCards();
  }

  function cardsOnFlip() {
    if (!cardsSession) return;
    cardsSession.phase = 'answered';
    renderCards();
  }

  function cardsOnAdvance() {
    if (!cardsSession) return;
    cardsSession.index += 1;
    cardsSession.phase = 'question';
    cardsSession.hint = '';
    renderCards();
  }

  function answerCard(grade) {
    if (!cardsSession || cardsSession.index >= cardsSession.total) return;
    const entry = cardsSession.queue[cardsSession.index];
    const p = getProgress(entry.id);
    const now = Date.now();
    const result = SRS.applyAnswer(p[entry.dir], { grade, mode: 'cards', now });
    p[entry.dir] = result.form;
    p.lastSeen = now;
    store.stats.totalAnswers += 1;
    let hint = result.hint;
    if (grade === 'yes') {
      store.stats.totalCorrect += 1;
    } else if (grade === 'forgot') {
      store.forgot[entry.id] = now;
      hint = hint || 'В очереди «Забытое»';
    } else {
      store.wrong[entry.id] = (store.wrong[entry.id] || 0) + 1;
    }
    saveNow();
    cardsSession.hint = hint;
    cardsSession.phase = 'graded';
    renderCards();
  }

  function startMoreCardsSession() {
    const queue = weakestQueue(Date.now(), 10);
    cardsSession = { queue, index: 0, total: queue.length, phase: 'question', hint: '' };
    renderCards();
  }

  function renderCards() {
    const label = document.getElementById('cards-session-label');
    const area = document.getElementById('cards-area');
    if (!area) return;

    const done = !cardsSession || cardsSession.index >= cardsSession.total;
    if (done) {
      if (label) label.textContent = cardsSession ? (cardsSession.total + ' из ' + cardsSession.total) : '0 из 0';
      const msg = cardsSession && cardsSession.total > 0
        ? 'Сессия завершена.'
        : 'На сегодня всё повторено – загляните позже.';
      area.innerHTML = emptyStateHtml(msg, 'cards-more-btn', 'Позаниматься ещё', false);
      const moreBtn = document.getElementById('cards-more-btn');
      if (moreBtn) moreBtn.onclick = startMoreCardsSession;
      wireNav();
      return;
    }

    if (label) label.textContent = (cardsSession.index + 1) + ' из ' + cardsSession.total;
    const entry = cardsSession.queue[cardsSession.index];
    const card = byId[entry.id];
    area.innerHTML = flipCardHtml(card, entry.dir, cardsSession.phase, cardsSession.hint);
    wireFlipCard(cardsSession, cardsOnFlip, answerCard, cardsOnAdvance);
    wireNav();
  }

  // ---------- работа над ошибками ----------

  function startOrRenderTrouble() {
    if (!troubleSession) {
      const now = Date.now();
      const pool = troublePool();
      shuffleInPlace(pool);
      const queue = pool.map((c) => ({ id: c.id, dir: SRS.chooseDirection(peekProgress(c.id), now) }));
      troubleSession = { queue, index: 0, total: queue.length, phase: 'question', hint: '' };
    }
    renderTrouble();
  }

  function troubleOnFlip() {
    if (!troubleSession) return;
    troubleSession.phase = 'answered';
    renderTrouble();
  }

  function troubleOnAdvance() {
    if (!troubleSession) return;
    troubleSession.index += 1;
    troubleSession.phase = 'question';
    troubleSession.hint = '';
    renderTrouble();
  }

  function answerTrouble(grade) {
    if (!troubleSession || troubleSession.index >= troubleSession.total) return;
    const entry = troubleSession.queue[troubleSession.index];
    const p = getProgress(entry.id);
    const now = Date.now();
    const result = SRS.applyAnswer(p[entry.dir], { grade, mode: 'trouble', now });
    p[entry.dir] = result.form;
    p.lastSeen = now;
    store.stats.totalAnswers += 1;
    let hint = result.hint;
    if (grade === 'yes') {
      store.stats.totalCorrect += 1;
      if (p.fwd.lvl >= SRS.SCHEDULE_GATE && p.rev.lvl >= SRS.SCHEDULE_GATE) delete store.wrong[entry.id];
    } else if (grade === 'forgot') {
      store.forgot[entry.id] = now;
      hint = hint || 'В очереди «Забытое»';
    } else {
      store.wrong[entry.id] = (store.wrong[entry.id] || 0) + 1;
    }
    saveNow();
    troubleSession.hint = hint;
    troubleSession.phase = 'graded';
    renderTrouble();
  }

  function renderTrouble() {
    const label = document.getElementById('trouble-session-label');
    const area = document.getElementById('trouble-area');
    if (!area) return;

    const done = !troubleSession || troubleSession.index >= troubleSession.total;
    if (done) {
      if (label) label.textContent = troubleSession ? (troubleSession.total + ' из ' + troubleSession.total) : '0 из 0';
      const msg = troubleSession && troubleSession.total > 0
        ? 'Ошибки разобраны.'
        : 'Ошибок нет – работать не над чем.';
      area.innerHTML = emptyStateHtml(msg, 'screen-home', 'Домой', true);
      wireNav();
      return;
    }

    if (label) label.textContent = (troubleSession.index + 1) + ' из ' + troubleSession.total;
    const entry = troubleSession.queue[troubleSession.index];
    const card = byId[entry.id];
    area.innerHTML = flipCardHtml(card, entry.dir, troubleSession.phase, troubleSession.hint);
    wireFlipCard(troubleSession, troubleOnFlip, answerTrouble, troubleOnAdvance);
    wireNav();
  }

  // ---------- забытое ----------

  function startOrRenderForgot() {
    if (!forgotSession) {
      const now = Date.now();
      const pool = forgotPool();
      shuffleInPlace(pool);
      const queue = pool.map((c) => ({ id: c.id, dir: SRS.chooseDirection(peekProgress(c.id), now) }));
      forgotSession = { queue, index: 0, total: queue.length, phase: 'question', hint: '' };
    }
    renderForgot();
  }

  function forgotOnFlip() {
    if (!forgotSession) return;
    forgotSession.phase = 'answered';
    renderForgot();
  }

  function forgotOnAdvance() {
    if (!forgotSession) return;
    forgotSession.index += 1;
    forgotSession.phase = 'question';
    forgotSession.hint = '';
    renderForgot();
  }

  function answerForgot(grade) {
    if (!forgotSession || forgotSession.index >= forgotSession.total) return;
    const entry = forgotSession.queue[forgotSession.index];
    const p = getProgress(entry.id);
    const now = Date.now();
    // Механика как в работе над ошибками: верный ответ закрепляет форму сразу на гейте.
    const result = SRS.applyAnswer(p[entry.dir], { grade, mode: 'trouble', now });
    p[entry.dir] = result.form;
    p.lastSeen = now;
    store.stats.totalAnswers += 1;
    let hint = result.hint;
    if (grade === 'yes') {
      store.stats.totalCorrect += 1;
      if (p.fwd.lvl >= SRS.SCHEDULE_GATE && p.rev.lvl >= SRS.SCHEDULE_GATE) {
        delete store.forgot[entry.id];
        hint = 'Из «Забытого» убрано';
      }
    } else if (grade === 'forgot') {
      store.forgot[entry.id] = now;
      hint = hint || 'Остаётся в «Забытом»';
    } else {
      store.wrong[entry.id] = (store.wrong[entry.id] || 0) + 1;
    }
    saveNow();
    forgotSession.hint = hint;
    forgotSession.phase = 'graded';
    renderForgot();
  }

  function renderForgot() {
    const label = document.getElementById('forgot-session-label');
    const area = document.getElementById('forgot-area');
    if (!area) return;

    const done = !forgotSession || forgotSession.index >= forgotSession.total;
    if (done) {
      if (label) label.textContent = forgotSession ? (forgotSession.total + ' из ' + forgotSession.total) : '0 из 0';
      const left = forgotPool().length;
      const msg = forgotSession && forgotSession.total > 0
        ? (left > 0 ? 'Круг пройден. В очереди осталось: ' + left + '.' : 'Забытое повторено и закреплено.')
        : 'Очередь «Забытое» пуста.';
      area.innerHTML = emptyStateHtml(msg, 'screen-home', 'Домой', true);
      wireNav();
      return;
    }

    if (label) label.textContent = (forgotSession.index + 1) + ' из ' + forgotSession.total;
    const entry = forgotSession.queue[forgotSession.index];
    const card = byId[entry.id];
    area.innerHTML = flipCardHtml(card, entry.dir, forgotSession.phase, forgotSession.hint);
    wireFlipCard(forgotSession, forgotOnFlip, answerForgot, forgotOnAdvance);
    wireNav();
  }

  // ---------- тест ----------

  function buildQuizOptions(card, direction) {
    const correctText = (direction === 'fwd' ? card.a : card.q).trim();
    const usedIds = new Set([card.id]);
    const usedTexts = new Set([correctText]);
    const options = [{ text: correctText, correct: true }];

    function tryAdd(c) {
      if (options.length >= 4 || usedIds.has(c.id)) return;
      const t = (direction === 'fwd' ? c.a : c.q).trim();
      if (usedTexts.has(t)) return;
      usedIds.add(c.id);
      usedTexts.add(t);
      options.push({ text: t, correct: false });
    }

    const sameSection = shuffleInPlace(flatCards.filter((c) => c.section.id === card.section.id && c.id !== card.id));
    sameSection.forEach(tryAdd);

    if (options.length < 4) {
      const others = shuffleInPlace(flatCards.filter((c) => !usedIds.has(c.id)));
      others.forEach(tryAdd);
    }

    return shuffleInPlace(options);
  }

  function buildQuizSession(sectionId) {
    const now = Date.now();
    const pool = sectionId === 'all' ? flatCards.slice() : flatCards.filter((c) => c.section.id === sectionId);
    shuffleInPlace(pool);
    const len = Math.min(store.settings.quizLen, pool.length);
    const picked = pool.slice(0, len);
    const queue = picked.map((c) => {
      const p = peekProgress(c.id);
      const dir = SRS.chooseDirection(p, now);
      return { id: c.id, dir, options: buildQuizOptions(c, dir) };
    });
    const sectionObj = DATA.sections.find((s) => s.id === sectionId);
    const sectionLabel = sectionId === 'all' ? 'Все разделы' : (sectionObj ? sectionObj.title : sectionId);
    return {
      queue,
      index: 0,
      total: queue.length,
      selected: null,
      answered: false,
      score: 0,
      mistakes: [],
      sectionId,
      sectionLabel,
      lastHint: '',
    };
  }

  function renderQuizSetup() {
    const setupEl = document.getElementById('quiz-setup');
    const runEl = document.getElementById('quiz-run');
    if (runEl) runEl.classList.add('hidden');
    if (setupEl) setupEl.classList.remove('hidden');

    const sel = document.getElementById('quiz-section-select');
    if (sel && sel.options.length === 0) {
      let optHtml = '<option value="all">Все разделы</option>';
      DATA.sections.forEach((s) => {
        optHtml += '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.title) + '</option>';
      });
      sel.innerHTML = optHtml;
    }

    const lenNote = document.getElementById('quiz-length-note');
    if (lenNote) lenNote.textContent = 'Вопросов в тесте: ' + store.settings.quizLen + ' (длина меняется в разделе «Прогресс и настройки»).';

    const startBtn = document.getElementById('quiz-start-btn');
    if (startBtn) {
      startBtn.onclick = () => {
        const sectionId = sel ? sel.value : 'all';
        quizSession = buildQuizSession(sectionId);
        renderQuizRun();
      };
    }
    wireNav();
  }

  function selectQuizOption(idx) {
    if (!quizSession || quizSession.answered) return;
    const q = quizSession.queue[quizSession.index];
    if (idx < 0 || idx >= q.options.length) return;
    const opt = q.options[idx];
    quizSession.selected = idx;
    quizSession.answered = true;

    const p = getProgress(q.id);
    const now = Date.now();
    const result = SRS.applyAnswer(p[q.dir], { ok: opt.correct, mode: 'quiz', now });
    p[q.dir] = result.form;
    p.lastSeen = now;
    store.stats.totalAnswers += 1;
    if (opt.correct) {
      store.stats.totalCorrect += 1;
      quizSession.score += 1;
    } else {
      store.wrong[q.id] = (store.wrong[q.id] || 0) + 1;
      const correctOpt = q.options.find((o) => o.correct);
      quizSession.mistakes.push({ id: q.id, dir: q.dir, correctText: correctOpt.text, chosenText: opt.text });
    }
    quizSession.lastHint = result.hint;
    saveNow();
    renderQuizRun();
  }

  function advanceQuiz() {
    if (!quizSession || quizSession.index >= quizSession.total) return;
    quizSession.index += 1;
    quizSession.selected = null;
    quizSession.answered = false;
    if (quizSession.index >= quizSession.total) {
      finishQuiz();
    } else {
      renderQuizRun();
    }
  }

  function finishQuiz() {
    const entry = { date: todayStr(), label: quizSession.sectionLabel, score: quizSession.score, total: quizSession.total };
    store.history.push(entry);
    if (store.history.length > 200) store.history.splice(0, store.history.length - 200);
    saveNow();
    lastResults = {
      score: quizSession.score,
      total: quizSession.total,
      mistakes: quizSession.mistakes,
      sectionId: quizSession.sectionId,
    };
    quizSession = null;
    show('screen-results');
  }

  function renderQuizRun() {
    const setupEl = document.getElementById('quiz-setup');
    const runEl = document.getElementById('quiz-run');
    if (setupEl) setupEl.classList.add('hidden');
    if (runEl) runEl.classList.remove('hidden');
    if (!quizSession) return;

    const label = document.getElementById('quiz-progress-label');
    if (label) label.textContent = (quizSession.index + 1) + ' из ' + quizSession.total;

    const q = quizSession.queue[quizSession.index];
    const card = byId[q.id];
    const promptText = q.dir === 'fwd' ? 'Что означает признак?' : 'Какой признак означает это описание?';
    const stimulus = q.dir === 'fwd' ? card.q : card.a;

    const areaEl = document.getElementById('quiz-question-area');
    if (!areaEl) return;

    let html = '<span class="eyebrow">' + escapeHtml(card.section.title) + '</span>';
    html += '<div class="quiz-prompt">' + escapeHtml(promptText) + '</div>';
    html += '<div class="quiz-stimulus">' + escapeHtml(stimulus) + '</div>';
    html += '<div class="quiz-options">';
    q.options.forEach((opt, idx) => {
      let cls = 'option-btn';
      if (quizSession.answered) {
        if (opt.correct) cls += ' good';
        else if (idx === quizSession.selected) cls += ' badx';
      }
      const pressed = idx === quizSession.selected ? 'true' : 'false';
      html += '<div class="' + cls + '" role="button" tabindex="0" aria-pressed="' + pressed + '" data-idx="' + idx + '">';
      html += '<span class="key-hint">' + (idx + 1) + '</span> ' + escapeHtml(opt.text);
      html += '</div>';
    });
    html += '</div>';
    if (quizSession.answered) {
      html += '<div class="hint-line" aria-live="polite">' + escapeHtml(quizSession.lastHint || '') + '</div>';
      html += '<button type="button" class="btn-primary" id="quiz-next-btn">Дальше <span class="key-hint">Enter</span></button>';
    }
    areaEl.innerHTML = html;

    areaEl.querySelectorAll('.option-btn').forEach((el) => {
      const idx = Number(el.dataset.idx);
      el.onclick = () => selectQuizOption(idx);
      el.onkeydown = (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && quizSession && !quizSession.answered) {
          e.preventDefault();
          selectQuizOption(idx);
        }
      };
    });
    const nextBtn = document.getElementById('quiz-next-btn');
    if (nextBtn) nextBtn.onclick = advanceQuiz;
    wireNav();
  }

  function handleQuizKey(e) {
    if (!quizSession || quizSession.index >= quizSession.total) return;
    if (!quizSession.answered && ['1', '2', '3', '4'].indexOf(e.key) !== -1) {
      const idx = Number(e.key) - 1;
      const q = quizSession.queue[quizSession.index];
      if (idx < q.options.length) {
        e.preventDefault();
        selectQuizOption(idx);
      }
    } else if (quizSession.answered && e.key === 'Enter') {
      e.preventDefault();
      advanceQuiz();
    }
  }

  // ---------- результаты ----------

  function renderResults() {
    const area = document.getElementById('results-area');
    if (!area || !lastResults) return;
    const { score, total, mistakes } = lastResults;

    let html = '<div class="results-score num">' + score + ' / ' + total + '</div>';
    if (mistakes.length === 0) {
      html += '<p class="empty-note">Ошибок нет.</p>';
    } else {
      html += '<ul class="mistakes-list">';
      mistakes.forEach((m) => {
        const card = byId[m.id];
        const stimulus = m.dir === 'fwd' ? card.q : card.a;
        html += '<li class="mistake-item">';
        html += '<div class="mistake-q">' + escapeHtml(stimulus) + '</div>';
        html += '<div class="mistake-correct">Правильно: ' + escapeHtml(m.correctText) + '</div>';
        html += '</li>';
      });
      html += '</ul>';
    }
    html += '<div class="results-actions">';
    html += '<button type="button" class="btn-primary" id="results-again-btn">Ещё раз</button>';
    html += '<button type="button" class="btn-secondary" data-go="screen-home">Домой</button>';
    html += '</div>';
    area.innerHTML = html;

    const againBtn = document.getElementById('results-again-btn');
    if (againBtn) {
      againBtn.onclick = () => {
        quizSession = buildQuizSession(lastResults.sectionId);
        show('screen-quiz');
      };
    }
    wireNav();
  }

  // ---------- прогресс и настройки ----------

  function renderProgress() {
    const sectionsEl = document.getElementById('progress-sections');
    const summaryEl = document.getElementById('progress-summary');
    const historyEl = document.getElementById('progress-history');
    const settingsEl = document.getElementById('progress-settings');
    const versionEl = document.getElementById('app-version');
    if (versionEl) versionEl.textContent = APP_VERSION;

    const now = Date.now();

    if (sectionsEl) {
      let html = '';
      DATA.sections.forEach((section) => {
        const total = section.items.length;
        let mastered = 0;
        section.items.forEach((item) => {
          const stage = SRS.stageOf(peekProgress(item.id));
          if (stage === 'known' || stage === 'gold') mastered += 1;
        });
        const pct = total > 0 ? Math.round((mastered / total) * 100) : 0;
        html += '<div class="progress-row">';
        html += '<div class="progress-row-title">' + escapeHtml(section.title) + '</div>';
        html += '<div class="progress-row-stat num">освоено ' + mastered + ' / ' + total + '</div>';
        html += '<div class="progress-bar"><div class="progress-bar-fill" style="width:' + pct + '%"></div></div>';
        html += '</div>';
      });
      sectionsEl.innerHTML = html;
    }

    if (summaryEl) {
      const dueForms = countDueForms(now);
      const acc = store.stats.totalAnswers > 0 ? Math.round((store.stats.totalCorrect / store.stats.totalAnswers) * 100) : 0;
      summaryEl.innerHTML =
        '<div class="summary-row"><span class="num">' + store.stats.totalAnswers + '</span> ' + plural(store.stats.totalAnswers, 'ответ', 'ответа', 'ответов') + ' всего</div>' +
        '<div class="summary-row"><span class="num">' + acc + '%</span> точность</div>' +
        '<div class="summary-row"><span class="num">' + dueForms + '</span> к повторению сегодня</div>' +
        '<div class="summary-row"><span class="num">' + forgotPool().length + '</span> в очереди «Забытое»</div>';
    }

    if (historyEl) {
      const last = store.history.slice(-10).reverse();
      if (last.length === 0) {
        historyEl.innerHTML = '<p class="empty-note">Тестов пока не было.</p>';
      } else {
        let html = '<div class="history-chips">';
        last.forEach((h) => {
          html += '<span class="history-chip num">' + h.score + '/' + h.total + ' · ' + escapeHtml(formatDateShort(h.date)) + '</span>';
        });
        html += '</div>';
        historyEl.innerHTML = html;
      }
    }

    if (settingsEl) {
      settingsEl.innerHTML =
        '<label class="settings-row" for="setting-theme">Тема' +
        '<select id="setting-theme"><option value="auto">Авто</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select>' +
        '</label>' +
        '<label class="settings-row" for="setting-quizlen">Длина теста' +
        '<select id="setting-quizlen"><option value="10">10</option><option value="15">15</option><option value="20">20</option></select>' +
        '</label>' +
        '<label class="settings-row" for="setting-newper">Новых карточек за сессию' +
        '<select id="setting-newper"><option value="5">5</option><option value="7">7</option><option value="10">10</option></select>' +
        '</label>' +
        '<div class="settings-actions">' +
        '<button type="button" class="btn-secondary" id="export-btn">Экспорт прогресса</button>' +
        '<button type="button" class="btn-secondary" id="import-btn">Импорт</button>' +
        '<input type="file" id="import-file" accept="application/json" class="hidden-file-input">' +
        '<button type="button" class="btn-danger" id="reset-btn">Сбросить прогресс</button>' +
        '</div>' +
        '<div class="settings-status" id="settings-status" aria-live="polite"></div>';

      const themeSel = document.getElementById('setting-theme');
      if (themeSel) {
        themeSel.value = store.settings.theme;
        themeSel.onchange = () => {
          store.settings.theme = themeSel.value;
          applyTheme();
          saveNow();
        };
      }
      const quizLenSel = document.getElementById('setting-quizlen');
      if (quizLenSel) {
        quizLenSel.value = String(store.settings.quizLen);
        quizLenSel.onchange = () => {
          store.settings.quizLen = Number(quizLenSel.value);
          saveNow();
        };
      }
      const newPerSel = document.getElementById('setting-newper');
      if (newPerSel) {
        newPerSel.value = String(store.settings.newPerSession);
        newPerSel.onchange = () => {
          store.settings.newPerSession = Number(newPerSel.value);
          saveNow();
        };
      }

      const exportBtn = document.getElementById('export-btn');
      if (exportBtn) exportBtn.onclick = () => StoreCore.exportStore(store);

      const importBtn = document.getElementById('import-btn');
      const importFile = document.getElementById('import-file');
      if (importBtn && importFile) {
        importBtn.onclick = () => importFile.click();
        importFile.onchange = () => {
          const file = importFile.files && importFile.files[0];
          importFile.value = '';
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            const res = StoreCore.importStore(String(reader.result));
            const statusEl = document.getElementById('settings-status');
            if (res.ok) {
              store = res.store;
              saveNow();
              applyTheme();
              renderProgress();
              renderHome();
              if (statusEl) statusEl.textContent = 'Прогресс импортирован.';
            } else if (statusEl) {
              statusEl.textContent = res.error;
            }
          };
          reader.readAsText(file);
        };
      }

      const resetBtn = document.getElementById('reset-btn');
      if (resetBtn) {
        resetBtn.onclick = () => {
          if (!window.confirm('Сбросить весь прогресс? Действие необратимо.')) return;
          if (!window.confirm('Точно сбросить? Уровни карточек, история тестов и статистика будут удалены безвозвратно.')) return;
          store = StoreCore.defaultStore();
          saveNow();
          renderProgress();
          renderHome();
        };
      }
    }
    wireNav();
  }

  // ---------- тема ----------

  function applyTheme() {
    const t = store.settings.theme;
    if (t === 'light' || t === 'dark') {
      document.documentElement.setAttribute('data-theme', t);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  // ---------- клавиатура ----------

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      if (activeScreen !== 'screen-home') {
        e.preventDefault();
        exitToHome();
      }
      return;
    }
    // Space/Enter на сфокусированном ВИДИМОМ элементе управления – это его активация,
    // глобальные шорткаты не должны её перехватывать (иначе Enter на «Выйти» перевернёт карточку).
    // Скрытые элементы (offsetParent === null) фокус держать не должны и клавиши не глотают.
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.closest) {
      const control = e.target.closest('button, select, input, textarea, a');
      if (control && control.offsetParent !== null) return;
    }
    if (activeScreen === 'screen-cards') {
      handleFlipKey(e, cardsSession, cardsOnFlip, answerCard, cardsOnAdvance);
    } else if (activeScreen === 'screen-trouble') {
      handleFlipKey(e, troubleSession, troubleOnFlip, answerTrouble, troubleOnAdvance);
    } else if (activeScreen === 'screen-forgot') {
      handleFlipKey(e, forgotSession, forgotOnFlip, answerForgot, forgotOnAdvance);
    } else if (activeScreen === 'screen-quiz') {
      handleQuizKey(e);
    }
  }

  // ---------- статичные элементы управления (привязываются один раз) ----------

  function wireStaticControls() {
    const cardsExit = document.getElementById('cards-exit-btn');
    if (cardsExit) cardsExit.onclick = exitToHome;
    const troubleExit = document.getElementById('trouble-exit-btn');
    if (troubleExit) troubleExit.onclick = exitToHome;
    const forgotExit = document.getElementById('forgot-exit-btn');
    if (forgotExit) forgotExit.onclick = exitToHome;
    const quizExit = document.getElementById('quiz-exit-btn');
    if (quizExit) quizExit.onclick = exitToHome;

    const searchInput = document.getElementById('learn-search');
    if (searchInput) searchInput.oninput = renderLearn;

    document.addEventListener('keydown', onKeyDown);

    // Дебаунс сохранения – 60мс; при уходе со страницы дописываем стор синхронно,
    // чтобы не потерять последний ответ.
    window.addEventListener('pagehide', () => {
      if (store) StoreCore.flushStore(store);
    });
  }

  // ---------- загрузка ----------

  function boot() {
    store = StoreCore.loadStore();

    const now = Date.now();
    Object.keys(store.progress).forEach((id) => {
      const p = store.progress[id];
      if (p.fwd) SRS.decayForm(p.fwd, now);
      if (p.rev) SRS.decayForm(p.rev, now);
    });

    applyTheme();
    wireStaticControls();
    show('screen-home');
    saveNow();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
