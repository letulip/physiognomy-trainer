'use strict';
/*
 * Локальное хранилище прогресса тренажёра «Физиогномика».
 * Ключ в localStorage: 'physiognomy.store'.
 * При битом JSON сырьё уходит в 'physiognomy.store.broken', перед миграцией схемы –
 * снимок сырья в 'physiognomy.store.bak'. Модуль не знает о DOM-экранах, только о данных.
 */

const SCHEMA_VERSION = 2;
const STORE_KEY = 'physiognomy.store';

function defaultStore() {
  return {
    schemaVersion: SCHEMA_VERSION,
    progress: {}, // cardId -> { fwd:{lvl,due,peak,correct,wrong}, rev:{...}, lastSeen }
    wrong: {}, // cardId -> счётчик ошибок в тестах
    forgot: {}, // cardId -> timestamp последней отметки «забыл» (очередь «Забытое»)
    history: [], // [{date:'2026-08-10', label:'Все разделы', score, total}]
    stats: { totalAnswers: 0, totalCorrect: 0 },
    settings: { theme: 'auto', quizLen: 15, newPerSession: 7 },
  };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

// Рекурсивно дозаполняет в target только отсутствующие ключи из defaults.
// Существующие значения (в т.ч. массивы и примитивы) не трогает и ничего не удаляет.
function fillDefaults(target, defaults) {
  const out = isPlainObject(target) ? target : {};
  Object.keys(defaults).forEach((key) => {
    const defVal = defaults[key];
    const curVal = out[key];
    if (curVal === undefined) {
      out[key] = deepClone(defVal);
    } else if (isPlainObject(defVal) && isPlainObject(curVal)) {
      fillDefaults(curVal, defVal);
    }
    // иначе – существующее значение (примитив/массив/объект другой формы) остаётся как есть
  });
  return out;
}

// Проверка «похоже на наш стор» – используется при импорте, чтобы отсечь произвольный мусор.
function looksLikeStore(obj) {
  if (!isPlainObject(obj)) return false;
  if (typeof obj.schemaVersion !== 'number') return false;
  if (!isPlainObject(obj.progress)) return false;
  if (!isPlainObject(obj.wrong)) return false;
  if (!Array.isArray(obj.history)) return false;
  return true;
}

// Последовательные шаги миграции схемы + дозаполнение дефолтами в конце.
// Пока существует только schemaVersion 1, будущие шаги добавляются как
// `if (store.schemaVersion < N) { ...; store.schemaVersion = N; }`.
function migrate(s) {
  let store = isPlainObject(s) ? s : {};
  if (typeof store.schemaVersion !== 'number') store.schemaVersion = 0;

  // v2 (10.08.2026): очередь «Забытое» – store.forgot: cardId -> timestamp отметки.
  if (store.schemaVersion < 2) {
    if (!isPlainObject(store.forgot)) store.forgot = {};
    store.schemaVersion = 2;
  }

  // будущие шаги миграции добавлять здесь по возрастанию версии

  store = fillDefaults(store, defaultStore());
  store.schemaVersion = SCHEMA_VERSION;
  return store;
}

function safeGetItem(key) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    // приватный режим/квота – молча игнорируем, это не критично для работы тренажёра
  }
}

function loadStore() {
  const raw = safeGetItem(STORE_KEY);
  if (!raw) return defaultStore();

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    safeSetItem(STORE_KEY + '.broken', raw);
    return defaultStore();
  }

  const version = isPlainObject(parsed) ? parsed.schemaVersion : undefined;
  if (typeof version !== 'number' || version < SCHEMA_VERSION) {
    safeSetItem(STORE_KEY + '.bak', raw);
  }
  return migrate(parsed);
}

let saveTimer = null;
function saveStore(store) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    safeSetItem(STORE_KEY, JSON.stringify(store));
  }, 60);
}

// Немедленная запись без дебаунса – вызывается при уходе со страницы (pagehide),
// чтобы отложенное сохранение не потерялось вместе с вкладкой.
function flushStore(store) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  safeSetItem(STORE_KEY, JSON.stringify(store));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// Скачивание прогресса файлом. Формат: {v:1, app:'physiognomy-trainer', exported: ISO, store}.
function exportStore(store) {
  const payload = {
    v: 1,
    app: 'physiognomy-trainer',
    exported: new Date().toISOString(),
    store: store,
  };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const name = `physiognomy-progress-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}.json`;
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Импорт прогресса из текста файла. Валидирует формат, спрашивает подтверждение,
// сохраняет .bak текущего стора, затем мигрирует импортированный.
// Возвращает { ok:true, store } либо { ok:false, error }.
function importStore(jsonText, currentRaw) {
  let payload;
  try {
    payload = JSON.parse(jsonText);
  } catch (e) {
    return { ok: false, error: 'Файл повреждён: не удалось разобрать JSON' };
  }
  if (!isPlainObject(payload) || payload.app !== 'physiognomy-trainer' || !looksLikeStore(payload.store)) {
    return { ok: false, error: 'Файл не похож на экспорт прогресса тренажёра' };
  }
  const warning = 'Импорт заменит текущий прогресс сохранённым в файле. Текущие данные будут перезаписаны. Продолжить?';
  if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(warning)) {
    return { ok: false, error: 'Импорт отменён' };
  }
  const raw = typeof currentRaw === 'string' ? currentRaw : safeGetItem(STORE_KEY);
  if (raw) safeSetItem(STORE_KEY + '.bak', raw);
  return { ok: true, store: migrate(payload.store) };
}

const StoreCore = {
  SCHEMA_VERSION,
  STORE_KEY,
  defaultStore,
  fillDefaults,
  migrate,
  looksLikeStore,
  loadStore,
  saveStore,
  flushStore,
  exportStore,
  importStore,
};

if (typeof module !== 'undefined') {
  module.exports = { SCHEMA_VERSION, defaultStore, fillDefaults, migrate, looksLikeStore };
}
if (typeof window !== 'undefined') window.StoreCore = StoreCore;
