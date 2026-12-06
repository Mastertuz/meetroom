// Выбор даты и времени без стандартных элементов браузера: их вид и язык зависят от системы
// (12-часовой формат, английские подписи). Значения хранятся в обычных полях формы, поэтому остальной код
// читает f.date.value, f.from.value, f.to.value как раньше.
import { el, pad, fromMin, toMin } from './dom.js';

const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MON_FULL = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const DOW_FULL = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const WORK_START = 8 * 60;
const WORK_END = 21 * 60;
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/** «понедельник, 8 декабря» */
export function longDate(value) {
  if (!value) return '';
  const d = parse(value);
  return `${DOW_FULL[d.getDay()]}, ${d.getDate()} ${MON_FULL[d.getMonth()]}`;
}

/** Рабочие дни на ближайшие 30 дней (бронировать дальше нельзя — правило системы). */
function workdays() {
  const out = [];
  const d = new Date();
  for (let i = 0; i <= 30; i++, d.setDate(d.getDate() + 1)) {
    if (d.getDay() !== 0 && d.getDay() !== 6) out.push(new Date(d));
  }
  return out;
}

/**
 * Лента дат вместо календаря браузера: крупные кнопки «пн 8 дек», прокрутка стрелками и пальцем.
 * @param {HTMLInputElement} input скрытое поле с датой YYYY-MM-DD
 */
export function datePicker(input, label) {
  const strip = el('div', { class: 'date-strip', role: 'group', 'aria-label': label });
  const caption = el('div', { class: 'picked-date', 'aria-live': 'polite' });
  const today = iso(new Date());
  const scroll = (dir) => strip.scrollBy({ left: dir * strip.clientWidth * 0.8 });
  const chips = workdays().map((d) => {
    const value = iso(d);
    return el('button', {
      type: 'button', class: `date-chip${value === today ? ' today' : ''}`, dataset: { value }, 'aria-pressed': 'false',
      'aria-label': longDate(value), onclick: () => setValue(input, value, true),
    }, el('span', { class: 'dow' }, DOW[d.getDay()]), el('span', { class: 'day' }, String(d.getDate())), el('span', { class: 'mon' }, MON[d.getMonth()]));
  });
  strip.append(...chips);
  input.picker = {
    sync() {
      for (const c of chips) c.setAttribute('aria-pressed', String(c.dataset.value === input.value));
      caption.textContent = longDate(input.value);
      chips.find((c) => c.dataset.value === input.value)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    },
  };
  input.after(el('div', { class: 'date-picker' },
    el('button', { type: 'button', class: 'strip-arrow', 'aria-label': 'Раньше', onclick: () => scroll(-1) }, '‹'),
    strip,
    el('button', { type: 'button', class: 'strip-arrow', 'aria-label': 'Позже', onclick: () => scroll(1) }, '›')), caption);
  input.picker.sync();
}

/** Записывает значение и обновляет выбор; с notify — сообщает об изменении, как если бы выбрал человек. */
export function setValue(input, value, notify = false) {
  input.value = value;
  input.picker?.sync();
  if (notify) input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Списки времени с шагом 15 минут: начало 08:00–20:45, конец 08:15–21:00. */
export function timeSelects(fromSel, toSel, defaults = ['10:00', '11:00']) {
  const options = (start, end, def) => {
    const list = [];
    for (let m = start; m <= end; m += 15) {
      const t = fromMin(m);
      list.push(el('option', { value: t, defaultSelected: t === def, selected: t === def }, t));
    }
    return list;
  };
  fromSel.replaceChildren(...options(WORK_START, WORK_END - 15, defaults[0]));
  toSel.replaceChildren(...options(WORK_START + 15, WORK_END, defaults[1]));
}

const DURATIONS = [[30, '30 мин'], [60, '1 час'], [90, '1,5 часа'], [120, '2 часа'], [180, '3 часа']];

/** Кнопки длительности: ставят «до» = «с» + длительность; выбранная подсвечивается. */
export function durationChips(box, fromSel, toSel) {
  const buttons = DURATIONS.map(([min, text]) => el('button', {
    type: 'button', class: 'pill', 'aria-pressed': 'false', dataset: { min: String(min) },
    onclick: () => {
      toSel.value = fromMin(Math.min(WORK_END, toMin(fromSel.value) + min));
      toSel.dispatchEvent(new Event('change', { bubbles: true }));
      sync();
    },
  }, text));
  function sync() {
    const dur = toMin(toSel.value) - toMin(fromSel.value);
    for (const b of buttons) b.setAttribute('aria-pressed', String(Number(b.dataset.min) === dur));
  }
  box.replaceChildren(el('span', { class: 'lbl' }, 'Длительность:'), ...buttons);
  fromSel.addEventListener('change', sync);
  toSel.addEventListener('change', sync);
  box.sync = sync;
  sync();
}
