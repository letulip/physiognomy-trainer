'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SRS = require('../js/srs.js');
const { SCHEMA_VERSION, defaultStore, migrate } = require('../js/store.js');

const NOW = 1700000000000;

test('grade «forgot»: минус один уровень, ревью немедленно, peak и счётчики не тронуты', () => {
  const form = { lvl: 5, due: NOW + 5 * SRS.DAY, peak: 5, correct: 10, wrong: 1 };
  const r = SRS.applyAnswer(form, { grade: 'forgot', mode: 'cards', now: NOW });
  assert.equal(r.form.lvl, 4);
  assert.equal(r.form.due, NOW);
  assert.equal(r.form.peak, 5);
  assert.equal(r.form.correct, 10);
  assert.equal(r.form.wrong, 1);
  assert.equal(form.lvl, 5); // исходная форма не мутирована
});

test('grade «forgot» на нулевом уровне не уходит в минус', () => {
  const r = SRS.applyAnswer(SRS.newForm(), { grade: 'forgot', mode: 'cards', now: NOW });
  assert.equal(r.form.lvl, 0);
  assert.equal(r.form.due, NOW);
});

test('после «forgot» верный ответ возвращает уровень (форма снова due)', () => {
  const dropped = SRS.applyAnswer(
    { lvl: 5, due: NOW + 3 * SRS.DAY, peak: 5, correct: 0, wrong: 0 },
    { grade: 'forgot', mode: 'cards', now: NOW }
  ).form;
  const r = SRS.applyAnswer(dropped, { grade: 'yes', mode: 'cards', now: NOW });
  assert.equal(r.form.lvl, 5);
  assert.equal(r.form.peak, 5);
});

test('обратная совместимость: ok эквивалентен grade yes/no', () => {
  const viaOk = SRS.applyAnswer(SRS.newForm(), { ok: true, mode: 'cards', now: NOW });
  const viaGrade = SRS.applyAnswer(SRS.newForm(), { grade: 'yes', mode: 'cards', now: NOW });
  assert.deepEqual(viaOk.form, viaGrade.form);

  const failOk = SRS.applyAnswer({ lvl: 4, due: 0, peak: 4, correct: 0, wrong: 0 }, { ok: false, mode: 'cards', now: NOW });
  const failGrade = SRS.applyAnswer({ lvl: 4, due: 0, peak: 4, correct: 0, wrong: 0 }, { grade: 'no', mode: 'cards', now: NOW });
  assert.deepEqual(failOk.form, failGrade.form);
  assert.equal(failOk.form.lvl, 2); // «не знал» по-прежнему срезает два уровня
});

test('миграция v1 -> v2: добавляет forgot, ничего не теряя', () => {
  const v1 = {
    schemaVersion: 1,
    progress: {
      'type-fire': {
        fwd: { lvl: 2, due: 123, peak: 3, correct: 4, wrong: 1 },
        rev: { lvl: 0, due: 0, peak: 0, correct: 0, wrong: 0 },
        lastSeen: 456,
      },
    },
    wrong: { 'type-fire': 2 },
    history: [{ date: '2026-08-10', label: 'Все разделы', score: 3, total: 15 }],
    stats: { totalAnswers: 22, totalCorrect: 10 },
    settings: { theme: 'dark', quizLen: 10, newPerSession: 5 },
  };
  const m = migrate(v1);
  assert.equal(m.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(m.forgot, {});
  assert.equal(m.progress['type-fire'].fwd.lvl, 2);
  assert.equal(m.progress['type-fire'].lastSeen, 456);
  assert.deepEqual(m.wrong, { 'type-fire': 2 });
  assert.equal(m.history.length, 1);
  assert.equal(m.stats.totalAnswers, 22);
  assert.equal(m.settings.theme, 'dark');
});

test('defaultStore схемы v2 содержит пустой forgot', () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.deepEqual(defaultStore().forgot, {});
});
