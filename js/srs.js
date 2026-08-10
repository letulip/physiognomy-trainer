'use strict';
/*
 * SRS-движок тренажёра «Физиогномика».
 * Чистый модуль без DOM: работает только с объектами формы и текущим временем (now),
 * ничего не читает и не пишет напрямую (localStorage – забота store.js).
 *
 * Единица знания – карточка с ДВУМЯ независимыми формами:
 *   fwd (признак -> трактовка) и rev (трактовка -> признак).
 * Прогресс карточки хранится как { fwd: {...}, rev: {...}, lastSeen }.
 * Форма – { lvl, due, peak, correct, wrong }:
 *   lvl   – текущий уровень освоения (0..FORM_MAX);
 *   due   – метка времени (ms), раньше которой повторение не считается просроченным;
 *   peak  – максимальный когда-либо достигнутый уровень (не падает при ошибках);
 *   correct/wrong – счётчики ответов по этой форме.
 */

const DAY = 86400000;
const FORM_MAX = 10; // потолок уровня формы
const QUIZ_FORM_CAP = 3; // узнавание (тест, выбор из 4) качает форму максимум до 3
const SCHEDULE_GATE = 3; // с этого уровня форма растёт только когда наступил due
const INTERVAL_DAYS = [0, 0, 0, 1, 2, 3, 3, 4, 5, 6, 21]; // дни ожидания после ДОСТИЖЕНИЯ уровня (индекс = уровень)
const STAGE_MIN = { learning: 1, working: 3, known: 7, gold: 10 };

// Новая пустая форма.
function newForm() {
  return { lvl: 0, due: 0, peak: 0, correct: 0, wrong: 0 };
}

// Минимальный уровень из двух форм карточки – определяет стадию карточки в целом.
function minLvl(p) {
  return Math.min(p.fwd.lvl, p.rev.lvl);
}

// Форма «доступна для ответа прямо сейчас» – ниже гейта расписания либо срок уже наступил.
function formDue(f, now) {
  return f.lvl < SCHEDULE_GATE || now >= (f.due || 0);
}

// Форма именно ЖДЁТ повторения (для отбора карточек в режим «Карточки»): уже начата,
// прошла гейт расписания и срок наступил.
function isReviewDue(f, now) {
  return f.lvl > 0 && f.lvl >= SCHEDULE_GATE && now >= (f.due || 0);
}

// Окно прощения перед распадом уровня – не короче двух дней.
function graceDays(lvl) {
  return Math.max(2, 2 * (INTERVAL_DAYS[lvl] || 0));
}

// Забывание при долгом отсутствии повторения: пока просрочка больше окна прощения –
// шаг за шагом снижаем уровень, сдвигая due вперёд на величину окна (peak при этом не трогаем –
// переучивание после распада идёт быстрее благодаря сохранённому peak).
function decayForm(f, now) {
  let guard = 0;
  while (f.lvl > 0 && f.due && now > f.due + graceDays(f.lvl) * DAY && guard++ < 30) {
    f.due += graceDays(f.lvl) * DAY;
    f.lvl -= 1; // peak сохраняется – переучивание быстрее
  }
}

// Применить ответ к форме. ЧИСТАЯ функция: не мутирует переданный form, возвращает
// { form: новыйОбъектФормы, hint: строка-подсказка для интерфейса (может быть пустой) }.
//   grade: 'yes'    – вспомнил (эквивалент ok: true);
//          'no'     – не знал: минус два уровня, ревью немедленно;
//          'forgot' – знал, но забыл: мягкий откат на один уровень, ревью немедленно
//                     (очередь «Забытое» ведёт app.js, движок про неё не знает);
//   ok – прежняя булева форма, поддерживается для обратной совместимости.
//   mode: 'cards'   – припоминание с самооценкой, потолок FORM_MAX;
//         'trouble' – работа над ошибками, потолок FORM_MAX, слабые формы подтягиваются сразу до гейта;
//         'quiz'    – узнавание (выбор из 4), потолок QUIZ_FORM_CAP.
function applyAnswer(form, { ok, grade, mode, now }) {
  const g = grade || (ok ? 'yes' : 'no');
  const f = {
    lvl: form.lvl,
    due: form.due || 0,
    peak: form.peak || 0,
    correct: form.correct || 0,
    wrong: form.wrong || 0,
  };
  let hint = '';

  if (g === 'forgot') {
    f.lvl = Math.max(0, f.lvl - 1);
    f.due = now;
    return { form: f, hint };
  }

  if (g === 'yes') {
    f.correct += 1;
    const modeCap = mode === 'quiz' ? QUIZ_FORM_CAP : FORM_MAX;

    if (mode === 'trouble' && f.lvl < SCHEDULE_GATE) {
      // Работа над ошибками: верный ответ по слабой форме сразу закрепляет её на гейте расписания.
      f.lvl = SCHEDULE_GATE;
      f.peak = Math.max(f.peak, f.lvl);
      f.due = now + INTERVAL_DAYS[f.lvl] * DAY;
      hint = 'Закреплено';
    } else if (f.lvl >= modeCap) {
      // Упёрлись в потолок текущего режима – прогресс не растёт, но срок отодвигаем,
      // чтобы не спрашивать этот же вопрос немедленно повторно.
      f.due = now + INTERVAL_DAYS[f.lvl] * DAY;
      hint = mode === 'quiz' ? 'Дальше – только в режиме карточек' : 'Максимальный уровень';
    } else if (f.lvl >= SCHEDULE_GATE && now < f.due) {
      // Досрочный верный ответ по уже расписанной форме: засчитан, но расписание не двигаем.
      hint = 'Засчитано – вернётся в повторение позже';
    } else {
      f.lvl += 1;
      f.peak = Math.max(f.peak, f.lvl);
      let wait = INTERVAL_DAYS[f.lvl];
      if (f.lvl < f.peak) wait = Math.ceil(wait / 2); // переучивание после распада – вдвое быстрее
      f.due = now + wait * DAY;
    }
  } else {
    f.wrong += 1;
    f.lvl = Math.max(0, f.lvl - 2);
    f.due = now;
  }

  return { form: f, hint };
}

// Какую форму карточки спрашивать следующей: приоритет – просроченной форме,
// при прочих равных – менее прокачанной. Точное равенство решается случайно.
function chooseDirection(p, now) {
  const need = (f) => (formDue(f, now) ? 100 : 0) + (FORM_MAX - f.lvl);
  const needFwd = need(p.fwd);
  const needRev = need(p.rev);
  if (needFwd > needRev) return 'fwd';
  if (needRev > needFwd) return 'rev';
  return Math.random() < 0.5 ? 'fwd' : 'rev';
}

// Стадия карточки для прогресс-бара по минимальному уровню из двух форм.
function stageOf(p) {
  const lvl = minLvl(p);
  if (lvl >= STAGE_MIN.gold) return 'gold';
  if (lvl >= STAGE_MIN.known) return 'known';
  if (lvl >= STAGE_MIN.working) return 'working';
  if (lvl >= STAGE_MIN.learning) return 'learning';
  return 'new';
}

const SRS = {
  DAY,
  FORM_MAX,
  QUIZ_FORM_CAP,
  SCHEDULE_GATE,
  INTERVAL_DAYS,
  STAGE_MIN,
  newForm,
  minLvl,
  formDue,
  isReviewDue,
  graceDays,
  decayForm,
  applyAnswer,
  chooseDirection,
  stageOf,
};

if (typeof module !== 'undefined') module.exports = SRS;
if (typeof window !== 'undefined') window.SRS = SRS;
