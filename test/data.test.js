'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DATA } = require('../js/data.js');

const EM_DASH = '\u2014'; // длинное тире (em dash, U+2014) – в датасете и во всём проекте недопустимо

function collectStrings(value, out) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => collectStrings(v, out));
  } else if (value && typeof value === 'object') {
    Object.keys(value).forEach((k) => collectStrings(value[k], out));
  }
  return out;
}

test('во всём датасете уникальные id карточек', () => {
  const ids = [];
  DATA.sections.forEach((s) => s.items.forEach((item) => ids.push(item.id)));
  assert.equal(ids.length, new Set(ids).size, 'найдены повторяющиеся id карточек');
});

test('id секций тоже уникальны', () => {
  const ids = DATA.sections.map((s) => s.id);
  assert.equal(ids.length, new Set(ids).size, 'найдены повторяющиеся id секций');
});

test('в каждой секции не меньше 4 карточек (нужно для 4 вариантов в тесте)', () => {
  DATA.sections.forEach((s) => {
    assert.ok(s.items.length >= 4, `секция "${s.id}" содержит меньше 4 карточек: ${s.items.length}`);
  });
});

test('у каждой карточки непустые строки q и a', () => {
  DATA.sections.forEach((s) => {
    s.items.forEach((item) => {
      assert.equal(typeof item.q, 'string', `q не строка у ${item.id}`);
      assert.ok(item.q.trim().length > 0, `пустой q у ${item.id}`);
      assert.equal(typeof item.a, 'string', `a не строка у ${item.id}`);
      assert.ok(item.a.trim().length > 0, `пустой a у ${item.id}`);
    });
  });
});

test('note, если есть, тоже непустая строка', () => {
  DATA.sections.forEach((s) => {
    s.items.forEach((item) => {
      if ('note' in item) {
        assert.equal(typeof item.note, 'string', `note не строка у ${item.id}`);
        assert.ok(item.note.trim().length > 0, `пустая note у ${item.id}`);
      }
    });
  });
});

test('в текстах данных нет длинного тире (U+2014) – только короткое «–»', () => {
  const strings = collectStrings(DATA, []);
  const offenders = strings.filter((s) => s.includes(EM_DASH));
  assert.equal(offenders.length, 0, `найден длинный дефис в: ${JSON.stringify(offenders)}`);
});

test('DATA.about присутствует и содержит непустые параграфы', () => {
  assert.equal(typeof DATA.about.title, 'string');
  assert.ok(DATA.about.title.trim().length > 0);
  assert.ok(Array.isArray(DATA.about.paragraphs));
  assert.ok(DATA.about.paragraphs.length > 0);
  DATA.about.paragraphs.forEach((p) => {
    assert.equal(typeof p, 'string');
    assert.ok(p.trim().length > 0);
  });
});
