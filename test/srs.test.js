'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SRS = require('../js/srs.js');

const { DAY, applyAnswer, newForm, decayForm } = SRS;
// Реалистичная метка времени: не 0, т.к. decayForm использует f.due как truthy-флаг.
const BASE = 1_700_000_000_000;

test('cards: верные ответы растят уровень 1,2,3 подряд', () => {
  let f = newForm();

  let r = applyAnswer(f, { ok: true, mode: 'cards', now: BASE });
  assert.equal(r.form.lvl, 1);
  f = r.form;

  r = applyAnswer(f, { ok: true, mode: 'cards', now: BASE });
  assert.equal(r.form.lvl, 2);
  f = r.form;

  r = applyAnswer(f, { ok: true, mode: 'cards', now: BASE });
  assert.equal(r.form.lvl, 3);
  assert.ok(r.form.due > BASE, 'на гейте расписания должен появиться срок в будущем');
  f = r.form;

  // сейчас lvl>=SCHEDULE_GATE(3), now всё ещё меньше due – дальше расти не должно
  r = applyAnswer(f, { ok: true, mode: 'cards', now: BASE });
  assert.equal(r.form.lvl, 3, 'до наступления due уровень не должен расти дальше');
  assert.equal(r.hint, 'Засчитано – вернётся в повторение позже');
});

test('ошибка снимает 2 уровня и переносит due на now, peak не падает', () => {
  const f = { lvl: 5, due: BASE + 10 * DAY, peak: 5, correct: 5, wrong: 0 };
  const now = BASE + 3 * DAY;
  const r = applyAnswer(f, { ok: false, mode: 'cards', now });
  assert.equal(r.form.lvl, 3);
  assert.equal(r.form.due, now);
  assert.equal(r.form.wrong, 1);
  assert.equal(r.form.peak, 5, 'peak не должен падать при ошибке');
});

test('ошибка не уходит ниже нуля', () => {
  const f = { lvl: 1, due: BASE, peak: 1, correct: 0, wrong: 0 };
  const r = applyAnswer(f, { ok: false, mode: 'cards', now: BASE });
  assert.equal(r.form.lvl, 0);
});

test('режим quiz не поднимает форму выше QUIZ_FORM_CAP (3)', () => {
  let f = newForm();
  for (let i = 0; i < 3; i++) {
    f = applyAnswer(f, { ok: true, mode: 'quiz', now: BASE }).form;
  }
  assert.equal(f.lvl, 3);

  const r = applyAnswer(f, { ok: true, mode: 'quiz', now: BASE });
  assert.equal(r.form.lvl, 3, 'quiz не должен поднимать уровень выше 3');
  assert.equal(r.hint, 'Дальше – только в режиме карточек');

  // форма, уже прокачанная карточками выше кепа quiz – quiz её не роняет и не растит дальше
  const strong = { lvl: 7, due: BASE, peak: 7, correct: 0, wrong: 0 };
  const r2 = applyAnswer(strong, { ok: true, mode: 'quiz', now: BASE });
  assert.equal(r2.form.lvl, 7);
});

test('trouble: верный ответ по слабой форме сразу подтягивает её до SCHEDULE_GATE', () => {
  const f = { lvl: 1, due: 0, peak: 1, correct: 0, wrong: 2 };
  const r = applyAnswer(f, { ok: true, mode: 'trouble', now: BASE });
  assert.equal(r.form.lvl, 3);
  assert.equal(r.form.peak, 3);
  assert.equal(r.hint, 'Закреплено');
});

test('decayForm снижает уровень после просрочки grace-окна, peak сохраняется', () => {
  const f = { lvl: 5, due: BASE, peak: 5, correct: 10, wrong: 0 };
  // grace для lvl=5: max(2, 2*INTERVAL_DAYS[5]) = max(2, 2*3) = 6 дней
  const now = BASE + 6 * DAY + DAY; // на день дальше окна прощения – ровно один шаг распада
  decayForm(f, now);
  assert.equal(f.lvl, 4);
  assert.equal(f.peak, 5, 'peak должен сохраняться при распаде');
});

test('decayForm ничего не делает, пока просрочка внутри grace-окна', () => {
  const f = { lvl: 5, due: BASE, peak: 5, correct: 0, wrong: 0 };
  const now = BASE + 3 * DAY; // меньше grace-окна (6 дней)
  decayForm(f, now);
  assert.equal(f.lvl, 5);
});

test('decayForm может пройти несколько шагов подряд при долгом отсутствии', () => {
  const f = { lvl: 5, due: BASE, peak: 5, correct: 0, wrong: 0 };
  const now = BASE + 400 * DAY;
  decayForm(f, now);
  assert.equal(f.lvl, 0);
  assert.equal(f.peak, 5, 'peak сохраняется даже после полного распада');
});

test('peak сохраняется и интервал переучивания вдвое короче обычного', () => {
  // форма когда-то доросла до peak=5, затем ошиблись – lvl упал до 3
  const afterMistake = { lvl: 3, due: BASE, peak: 5, correct: 5, wrong: 1 };
  const relearn = applyAnswer(afterMistake, { ok: true, mode: 'cards', now: BASE });
  // переход 3 -> 4 при peak=5: обычный интервал INTERVAL_DAYS[4]=2 дня, при переучивании ceil(2/2)=1
  assert.equal(relearn.form.lvl, 4);
  assert.equal(relearn.form.peak, 5);
  assert.equal(relearn.form.due - BASE, 1 * DAY, 'при переучивании интервал должен быть вдвое короче');

  // для сравнения: свежий рост до того же уровня 4 без более высокого peak – интервал полный
  const fresh = { lvl: 3, due: BASE, peak: 3, correct: 3, wrong: 0 };
  const freshGrow = applyAnswer(fresh, { ok: true, mode: 'cards', now: BASE });
  assert.equal(freshGrow.form.lvl, 4);
  assert.equal(freshGrow.form.due - BASE, 2 * DAY, 'без переучивания интервал полный');
});

test('minLvl, stageOf и chooseDirection согласованы между собой', () => {
  const p = {
    fwd: { lvl: 2, due: 0, peak: 2, correct: 0, wrong: 0 }, // ниже гейта – всегда "due"
    rev: { lvl: 7, due: BASE + 1000 * DAY, peak: 7, correct: 0, wrong: 0 }, // высокий уровень, срок далеко впереди
    lastSeen: 0,
  };
  assert.equal(SRS.minLvl(p), 2);
  assert.equal(SRS.stageOf(p), 'learning'); // минимум определяет стадию карточки

  assert.equal(SRS.stageOf({ fwd: newForm(), rev: newForm() }), 'new');
  assert.equal(SRS.stageOf({ fwd: { ...newForm(), lvl: 10 }, rev: { ...newForm(), lvl: 10 } }), 'gold');

  // chooseDirection: fwd просрочена (formDue=true) и слабее – должна перевешивать rev, у которой срок ещё не наступил
  const dir = SRS.chooseDirection(p, BASE);
  assert.equal(dir, 'fwd');
});

test('formDue и isReviewDue: ниже гейта расписания форма всегда доступна', () => {
  const f = { lvl: 2, due: BASE + 1000 * DAY, peak: 2, correct: 0, wrong: 0 };
  assert.equal(SRS.formDue(f, BASE), true, 'ниже SCHEDULE_GATE due не важен');
  assert.equal(SRS.isReviewDue(f, BASE), false, 'isReviewDue требует lvl>=SCHEDULE_GATE');
});
