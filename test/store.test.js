'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SCHEMA_VERSION, defaultStore, fillDefaults, migrate, looksLikeStore } = require('../js/store.js');

test('fillDefaults рекурсивно дозаполняет вложенные дыры, не трогая существующее', () => {
  const defaults = { a: 1, nested: { x: 1, y: 2, deeper: { z: 3 } }, arr: [1, 2, 3] };
  const target = { nested: { x: 99 } }; // y и deeper отсутствуют, x задан и должен остаться как есть

  const result = fillDefaults(target, defaults);

  assert.equal(result.a, 1); // дозаполнено на верхнем уровне
  assert.equal(result.nested.x, 99); // существующее значение не тронуто
  assert.equal(result.nested.y, 2); // дозаполнено во вложенном объекте
  assert.deepEqual(result.nested.deeper, { z: 3 }); // дозаполнен целый отсутствовавший вложенный объект
  assert.deepEqual(result.arr, [1, 2, 3]); // дозаполнен отсутствовавший массив
});

test('fillDefaults не удаляет ключи, которых нет в дефолтах', () => {
  const target = { extra: 'сохранить меня', nested: { keepMe: true } };
  const result = fillDefaults(target, { nested: { x: 1 } });
  assert.equal(result.extra, 'сохранить меня');
  assert.equal(result.nested.keepMe, true);
  assert.equal(result.nested.x, 1);
});

test('fillDefaults на форме реального стора: дозаполняет settings/stats, не трогая заданное', () => {
  const target = { settings: { theme: 'dark' }, stats: { totalAnswers: 42 } };
  const result = fillDefaults(target, defaultStore());

  assert.equal(result.settings.theme, 'dark');
  assert.equal(result.settings.quizLen, 15);
  assert.equal(result.settings.newPerSession, 7);
  assert.equal(result.stats.totalAnswers, 42);
  assert.equal(result.stats.totalCorrect, 0);
  assert.deepEqual(result.progress, {});
  assert.deepEqual(result.wrong, {});
  assert.deepEqual(result.history, []);
  assert.equal(result.schemaVersion, SCHEMA_VERSION);
});

test('migrate добавляет schemaVersion и дефолты к пустому объекту', () => {
  const result = migrate({});
  assert.equal(result.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(result.progress, {});
  assert.deepEqual(result.wrong, {});
  assert.deepEqual(result.history, []);
  assert.equal(result.stats.totalAnswers, 0);
  assert.equal(result.stats.totalCorrect, 0);
  assert.equal(result.settings.theme, 'auto');
  assert.equal(result.settings.quizLen, 15);
  assert.equal(result.settings.newPerSession, 7);
});

test('migrate переживает мусор на входе и всё равно возвращает валидный стор', () => {
  [null, undefined, [], 'строка', 42].forEach((junk) => {
    const result = migrate(junk);
    assert.equal(result.schemaVersion, SCHEMA_VERSION);
    assert.ok(looksLikeStore(result), `migrate(${JSON.stringify(junk)}) не вернул валидный стор`);
  });
});

test('migrate сохраняет существующий прогресс при повторном вызове', () => {
  const once = migrate({ progress: { 'type-fire': { fwd: { lvl: 4 } } } });
  const twice = migrate(once);
  assert.deepEqual(twice.progress, { 'type-fire': { fwd: { lvl: 4 } } });
  assert.equal(twice.schemaVersion, SCHEMA_VERSION);
});

test('looksLikeStore принимает валидный стор', () => {
  assert.equal(looksLikeStore(defaultStore()), true);
  assert.equal(looksLikeStore(migrate({})), true);
});

test('looksLikeStore отклоняет мусор', () => {
  assert.equal(looksLikeStore(null), false);
  assert.equal(looksLikeStore(undefined), false);
  assert.equal(looksLikeStore(42), false);
  assert.equal(looksLikeStore('строка'), false);
  assert.equal(looksLikeStore([]), false);
  assert.equal(looksLikeStore({}), false);
  assert.equal(looksLikeStore({ progress: {} }), false); // не хватает остальных обязательных полей
  assert.equal(looksLikeStore({ schemaVersion: 1, progress: [], wrong: {}, history: [] }), false); // progress не объект
  assert.equal(looksLikeStore({ schemaVersion: 'x', progress: {}, wrong: {}, history: [] }), false); // schemaVersion не число
});
