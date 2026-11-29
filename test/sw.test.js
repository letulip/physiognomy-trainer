'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// sw.js делит CacheStorage с другими PWA владельца на origin letulip.github.io.
// Кеши соседей, которые лежат там рядом с нашими:
const NEIGHBOURS = ['ait-v0.1.0', 'tensetitans-v1.8.26', 'lexicon-legion-v0.4.0'];

// Выполняет sw.js с поддельным CacheStorage, в котором лежат кеши names(CACHE),
// запускает 'activate' и возвращает имя текущего кеша и оставшиеся кеши.
async function activateWith(names) {
  let stored = new Set();
  const listeners = {};
  const context = vm.createContext({
    self: {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      clients: { claim: async () => {} },
    },
    caches: {
      keys: async () => [...stored],
      delete: async (name) => stored.delete(name),
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), context);
  const cache = vm.runInContext('CACHE', context);
  stored = new Set(names(cache));
  let activated;
  listeners.activate({ waitUntil: (promise) => { activated = promise; } });
  await activated;
  return { cache, left: [...stored].sort() };
}

test('sw activate: удаляет свои старые кеши, кеши соседних приложений на origin не трогает', async () => {
  const { cache, left } = await activateWith((current) => [current, 'physiognomy-v1.0.0', ...NEIGHBOURS]);
  assert.deepEqual(left, [cache, ...NEIGHBOURS].sort());
});

test('sw: имя кеша несёт префикс приложения – по нему активация находит свои старые кеши', async () => {
  const { cache } = await activateWith(() => []);
  assert.match(cache, /^physiognomy-v\d+\.\d+\.\d+$/);
});
