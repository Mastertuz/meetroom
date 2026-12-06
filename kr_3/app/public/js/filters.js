// Фильтры поиска комнат: применяются сразу после изменения, без нажатия «Найти».
import { $, $$, show, guarded, nextWorkday, toMin, fromMin, autoLabelTables } from './dom.js';
import { datePicker, setValue, timeSelects, durationChips } from './pickers.js';

const DAY_START = 8 * 60;
const DAY_END = 21 * 60;

/**
 * @param {object} deps form() — форма поиска; onSearch() — выполнить поиск; equipmentCount() — выбрано оборудования;
 *   onReset() — сбросить выбор оборудования
 */
export function createSearchFilters({ form, onSearch, equipmentCount, onReset }) {
  let timer = null;
  let duration = 60;

  /** Запрос уходит через короткую паузу: несколько быстрых изменений — один запрос. */
  const schedule = (delay = 300) => {
    clearTimeout(timer);
    timer = setTimeout(guarded(onSearch), delay);
  };

  /** Сколько дополнительных фильтров включено — число на свёрнутом блоке «Дополнительные фильтры». */
  function updateCount() {
    const f = form();
    const n = (Number(f.minCapacity.value) > 1) + Boolean(f.q.value.trim()) + (f.sort.value !== 'capacity') + equipmentCount();
    const badge = $('#filterCount');
    badge.textContent = String(n);
    show(badge, n > 0);
  }

  function reset() {
    const f = form();
    f.reset();
    onReset();
    setValue(f.date, nextWorkday());
    duration = 60;
    $('#searchDur').sync?.();
    updateCount();
  }

  function stepCapacity(step) {
    const input = form().minCapacity;
    input.value = String(Math.min(500, Math.max(1, (Number(input.value) || 1) + step)));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function onChange(e) {
    const f = form();
    // при сдвиге начала длительность сохраняется; «до» раньше «с» быть не может
    if (e.target === f.from) f.to.value = fromMin(Math.min(DAY_END, toMin(f.from.value) + duration));
    if (e.target === f.to && f.to.value <= f.from.value) f.from.value = fromMin(Math.max(DAY_START, toMin(f.to.value) - 15));
    duration = toMin(f.to.value) - toMin(f.from.value);
    $('#searchDur').sync();
    schedule();
  }

  function bind() {
    const f = form();
    f.addEventListener('submit', guarded(() => { clearTimeout(timer); return onSearch(); }));
    f.addEventListener('change', onChange);
    f.q.addEventListener('input', () => schedule(450));
    $$('.stepper [data-step]', f).forEach((b) => b.addEventListener('click', () => stepCapacity(Number(b.dataset.step))));
    $('#resetFilters').addEventListener('click', () => { reset(); schedule(0); });
  }

  /** Выбор даты и времени в поиске и в окне брони; на узком экране дополнительные фильтры свёрнуты. */
  function setup() {
    for (const [f, dur, label] of [[form(), '#searchDur', 'Дата поиска'], [$('#bookForm'), '#bookDur', 'Дата встречи']]) {
      timeSelects(f.from, f.to);
      datePicker(f.date, label);
      durationChips($(dur), f.from, f.to);
    }
    $('#moreFilters').open = window.matchMedia('(min-width: 901px)').matches;
    autoLabelTables();
  }

  return { bind, setup, reset, updateCount };
}
