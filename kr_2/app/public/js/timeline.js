// Шкала занятости комнаты на день: наглядный способ увидеть свободные окна и выбрать время.
// Визуальная часть скрыта от скринридеров (aria-hidden); те же данные доступны текстом и кнопками «Свободные окна».
import { el, toMin, fromMin, plural } from './dom.js';

export const WORK_START = 8 * 60;
export const WORK_END = 21 * 60;
const SPAN = WORK_END - WORK_START;
const pct = (min) => `${(((min - WORK_START) / SPAN) * 100).toFixed(3)}%`;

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

/**
 * @param {{start:string,end:string,title:string,userName:string}[]} busy занятые интервалы
 * @param {{from:string,to:string}|null} selected выбранное время (HH:MM)
 * @param {(hhmm:string)=>void} onPick клик по шкале: начало выбранного интервала
 */
export function renderTimeline(busy, selected, onPick) {
  const track = el('div', { class: 'tl-track', 'aria-hidden': 'true' });
  for (let h = 8; h <= 21; h += 1) {
    track.append(el('div', { class: 'tl-tick', style: `left:${pct(h * 60)}` }));
  }
  for (const b of busy) {
    const s = toMin(b.start.slice(11)); const e = toMin(b.end.slice(11));
    track.append(el('div', { class: 'tl-busy', style: `left:${pct(s)};width:${((e - s) / SPAN * 100).toFixed(3)}%`, title: `${b.start.slice(11)}–${b.end.slice(11)} ${b.title}` }));
  }
  if (selected?.from && selected?.to && selected.to > selected.from) {
    const s = Math.max(WORK_START, toMin(selected.from)); const e = Math.min(WORK_END, toMin(selected.to));
    if (e > s) track.append(el('div', { class: 'tl-sel', style: `left:${pct(s)};width:${((e - s) / SPAN * 100).toFixed(3)}%` }));
  }
  track.addEventListener('click', (ev) => {
    const rect = track.getBoundingClientRect();
    const raw = WORK_START + ((ev.clientX - rect.left) / rect.width) * SPAN;
    onPick(fromMin(Math.max(WORK_START, Math.min(WORK_END - 15, Math.floor(raw / 15) * 15))));
  });

  const labels = el('div', { class: 'tl-labels', 'aria-hidden': 'true' });
  for (const h of [8, 10, 12, 14, 16, 18, 20]) labels.append(el('span', { style: `left:${pct(h * 60)}` }, String(h)));

  const text = busy.length
    ? `Занято: ${busy.map((b) => `${b.start.slice(11)}–${b.end.slice(11)} ${b.title}`).join('; ')}.`
    : 'В этот день комната свободна.';
  return el('div', { class: 'timeline' }, track, labels,
    el('p', { class: 'tl-text muted' }, text),
    el('p', { class: 'visually-hidden', role: 'status' }, `${busy.length} ${plural(busy.length, 'бронь', 'брони', 'броней')} в выбранный день`));
}
