'use strict';

// Проверка контраста пар «текст/фон» из public/style.css по WCAG 2.1 (AA: 4.5:1 для текста, 3:1 для элементов интерфейса).
// Запуск: npm run check:contrast — завершается кодом 1, если какая-либо пара не проходит.
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');

function tokens(block) {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}
const light = tokens(css.slice(css.indexOf(':root'), css.indexOf('@media')));
const darkBlock = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
const dark = { ...light, ...tokens(darkBlock.slice(0, darkBlock.indexOf('}\n}') + 1)) };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [передний план, фон, минимум, описание]
const PAIRS = [
  ['text', 'bg', 4.5, 'основной текст на фоне страницы'],
  ['text', 'card', 4.5, 'основной текст на карточке'],
  ['muted', 'card', 4.5, 'вторичный текст на карточке'],
  ['muted', 'bg', 4.5, 'вторичный текст на фоне'],
  ['accent-text', 'accent', 4.5, 'текст на основной кнопке'],
  ['accent', 'card', 4.5, 'ссылки и активные вкладки на карточке'],
  ['danger', 'card', 4.5, 'опасное действие на карточке'],
  ['danger', 'danger-bg', 4.5, 'сообщение об ошибке'],
  ['card', 'danger', 4.5, 'текст на красном значке и тосте ошибки'],
  ['ok', 'card', 4.5, 'признак «успешно»'],
  ['busy-text', 'busy', 4.5, 'подпись на занятом интервале'],
  ['toast-text', 'toast-bg', 4.5, 'уведомление-тост'],
  ['muted', 'bg', 3, 'граница полей ввода (элемент интерфейса)'],
  ['focus', 'card', 3, 'контур фокуса на карточке'],
  ['focus', 'bg', 3, 'контур фокуса на фоне'],
  ['sel', 'free', 3, 'рамка выбранного времени на свободной шкале'],
  ['busy', 'free', 3, 'занятое время отличается от свободного на шкале'],
  ['sel-text', 'sel', 4.5, 'подпись выбранного времени на шкале'],
  ['accent', 'accent-soft', 4.5, 'активная вкладка и кнопка при наведении'],
  ['accent-text', 'accent-hover', 4.5, 'основная кнопка при наведении'],
  ['danger', 'danger-bg', 4.5, 'опасная кнопка при наведении'],
  ['ok', 'ok-bg', 4.5, 'зелёная подсказка'],
];

let failed = 0;
for (const [name, theme] of [['светлая', light], ['тёмная', dark]]) {
  console.log(`\nТема: ${name}`);
  for (const [fg, bg, min, desc] of PAIRS) {
    if (!theme[fg] || !theme[bg]) { console.log(`  ?? нет токена ${fg}/${bg}`); failed++; continue; }
    const r = ratio(theme[fg], theme[bg]);
    const ok = r >= min;
    if (!ok) failed++;
    console.log(`  ${ok ? 'OK ' : 'FAIL'} ${r.toFixed(2).padStart(5)} (мин ${min})  ${desc}  [${fg} ${theme[fg]} / ${bg} ${theme[bg]}]`);
  }
}
console.log(failed ? `\nНе проходят: ${failed}` : '\nВсе пары проходят WCAG AA');
process.exit(failed ? 1 : 0);
