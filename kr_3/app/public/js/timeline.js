// Шкала занятости комнаты на день: наглядный способ увидеть свободные окна и выбрать время.
// Визуальная часть скрыта от скринридеров (aria-hidden); те же данные доступны текстом и кнопками «Свободные окна».
import { el, toMin, fromMin, plural } from './dom.js';

export const WORK_START = 8 * 60;
export const WORK_END = 21 * 60;
const SPAN = WORK_END - WORK_START;
const pct = (min) => `${(((min - WORK_START) / SPAN) * 100).toFixed(3)}%`;
const width = (s, e) => ((e - s) / SPAN) * 100;

/** Свободные окна внутри рабочего дня между занятыми интервалами (минуты от полуночи). */
export function freeWindows(busy, minLen = 15) {
  const sorted = busy.map((b) => [toMin(b.start.slice(11)), toMin(b.end.slice(11))]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let cursor = WORK_START;
  for (const [s, e] of sorted) {
    if (s - cursor >= minLen) out.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (WORK_END - cursor >= minLen) out.push([cursor, WORK_END]);
  return out;
}

/** Короткая запись времени для узких блоков: «9–10» вместо «09:00–10:00». */
const short = (hhmm) => (hhmm.endsWith(':00') ? String(Number(hhmm.slice(0, 2))) : hhmm.replace(/^0/, ''));

/** Блок занятого времени: внутри время (полное или короткое — по ширине) и тема встречи, если места много. */
function busyBlock(b) {
  const from = b.start.slice(11); const to = b.end.slice(11);
  const s = toMin(from); const e = toMin(to);
  const w = width(s, e);
  const full = `${from}–${to}`; const brief = `${short(from)}–${short(to)}`;
  let label = null;
  if (w >= 14) label = full;
  else if (w >= 5 && brief.length <= 5) label = brief;
  return el('div', { class: `tl-busy${w < 14 ? ' tl-narrow' : ''}`, style: `left:${pct(s)};width:${w.toFixed(3)}%`, title: `${full} ${b.title}` },
    label ? el('span', { class: 'tl-busy-time' }, label) : null,
    w >= 16 ? el('span', { class: 'tl-busy-title' }, b.title) : null);
}

/** Выбранное время: рамка на шкале; пересекается ли оно с занятым. */
function selection(busy, selected) {
  const s = Math.max(WORK_START, toMin(selected.from)); const e = Math.min(WORK_END, toMin(selected.to));
  if (e <= s) return null;
  const clash = busy.some((b) => toMin(b.start.slice(11)) < e && toMin(b.end.slice(11)) > s);
  const box = el('div', { class: `tl-sel${clash ? ' clash' : ''}`, style: `left:${pct(s)};width:${width(s, e).toFixed(3)}%` });
  // подпись над шкалой, а не внутри: так она не закрывает занятые блоки
  const status = el('p', { class: `tl-status ${clash ? 'clash' : 'ok'}`, 'aria-hidden': 'true' },
    el('b', {}, `${selected.from}–${selected.to}`), clash ? ' — это время занято' : ' — свободно');
  return { box, status };
}

/**
 * @param {{start:string,end:string,title:string,userName:string}[]} busy занятые интервалы
 * @param {{from:string,to:string}|null} selected выбранное время (HH:MM)
 * @param {(hhmm:string)=>void} onPick клик по шкале: начало выбранного интервала
 */
export function renderTimeline(busy, selected, onPick) {
  const track = el('div', { class: 'tl-track', 'aria-hidden': 'true' });
  for (let m = WORK_START + 30; m < WORK_END; m += 30) {
    track.append(el('div', { class: `tl-tick${m % 60 ? ' half' : ''}`, style: `left:${pct(m)}` }));
  }
  track.append(...busy.map(busyBlock));
  const sel = selected?.from && selected?.to ? selection(busy, selected) : null;
  if (sel) track.append(sel.box);
  track.addEventListener('click', (ev) => {
    const rect = track.getBoundingClientRect();
    const raw = WORK_START + ((ev.clientX - rect.left) / rect.width) * SPAN;
    onPick(fromMin(Math.max(WORK_START, Math.min(WORK_END - 15, Math.floor(raw / 15) * 15))));
  });

  const labels = el('div', { class: 'tl-labels', 'aria-hidden': 'true' });
  // подписи через два часа: на узком окне часовые подписи наезжали бы друг на друга
  for (let h = 8; h <= 20; h += 2) labels.append(el('span', { class: h % 4 ? 'odd' : '', style: `left:${pct(h * 60)}` }, `${h}:00`));

  const legend = el('div', { class: 'tl-legend', 'aria-hidden': 'true' },
    el('span', {}, el('i', { class: 'sw free' }), 'свободно'),
    el('span', {}, el('i', { class: 'sw busy' }), 'занято'),
    el('span', {}, el('i', { class: 'sw sel' }), 'ваше время'),
    el('span', { class: 'muted' }, 'нажмите на шкалу, чтобы выбрать начало'));

  const text = busy.length
    ? `Занято: ${busy.map((b) => `${b.start.slice(11)}–${b.end.slice(11)} ${b.title}`).join('; ')}.`
    : 'В этот день комната свободна.';
  return el('div', { class: 'timeline' }, sel ? sel.status : null, track, labels, legend,
    el('p', { class: 'tl-text' }, text),
    el('p', { class: 'visually-hidden', role: 'status' }, `${busy.length} ${plural(busy.length, 'бронь', 'брони', 'броней')} в выбранный день`));
}
