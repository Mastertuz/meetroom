// Проверка полей с сообщениями на русском. Стандартные подсказки браузера отключены (novalidate):
// их текст зависит от языка системы и часто оказывается английским.
import { el } from './dom.js';

const plural = (n, one, few, many) => {
  const m10 = n % 10; const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};
const chars = (n) => `${n} ${plural(n, 'символ', 'символа', 'символов')}`;

const MISSING = { radio: 'Выберите один из вариантов', email: 'Введите email', password: 'Введите пароль' };

/** Правила по порядку проверки: [признак ошибки, текст]. */
const RULES = [
  ['valueMissing', (i) => (i.tagName === 'SELECT' ? 'Выберите значение из списка' : MISSING[i.type] || 'Заполните это поле')],
  ['typeMismatch', (i) => (i.type === 'email' ? 'Введите email в виде name@example.ru' : 'Неверный формат')],
  ['tooShort', (i) => `Не меньше ${chars(i.minLength)} (сейчас ${i.value.length})`],
  ['tooLong', (i) => `Не больше ${chars(i.maxLength)}`],
  ['patternMismatch', (i) => i.dataset.patternMsg || i.title || 'Неверный формат'],
  ['badInput', () => 'Введите число'],
  ['rangeUnderflow', (i) => `Не меньше ${i.min}`],
  ['rangeOverflow', (i) => `Не больше ${i.max}`],
  ['stepMismatch', () => 'Недопустимое значение'],
];

/** Текст ошибки для поля или '' если всё в порядке. */
export function messageFor(input) {
  if (input.validity.valid) return '';
  const rule = RULES.find(([flag]) => input.validity[flag]);
  return rule ? rule[1](input) : 'Проверьте значение';
}

function errorBox(input) {
  const host = input.closest('label, fieldset, .field') || input.parentElement;
  let box = host.querySelector(':scope > .field-error');
  if (!box) {
    box = el('span', { class: 'field-error', id: `${input.name || input.id || 'f'}-err-${Math.random().toString(36).slice(2, 7)}`, role: 'alert' });
    host.append(box);
  }
  return box;
}

function clear(input) {
  input.removeAttribute('aria-invalid');
  if (input.getAttribute('aria-describedby')?.includes('-err-')) input.removeAttribute('aria-describedby');
  const host = input.closest('label, fieldset, .field') || input.parentElement;
  host?.querySelector(':scope > .field-error')?.remove();
}

/** Проверяет форму, показывает подписи под неверными полями; возвращает true, если всё верно. */
export function validateForm(form) {
  let first = null;
  const seen = new Set();
  for (const input of form.querySelectorAll('input, select, textarea')) {
    if (input.disabled || input.type === 'hidden' || input.closest('.hidden') || seen.has(input.name)) continue;
    if (input.type === 'radio') seen.add(input.name);
    const msg = messageFor(input);
    if (!msg) { clear(input); continue; }
    input.setAttribute('aria-invalid', 'true');
    const box = errorBox(input);
    box.textContent = msg;
    input.setAttribute('aria-describedby', box.id);
    first ??= input;
  }
  first?.focus();
  return !first;
}

/**
 * Включает русскую проверку для всех форм страницы. Срабатывает раньше обработчиков формы:
 * если поле заполнено неверно, отправка останавливается. Кнопки «Закрыть» (value=cancel) не проверяются.
 */
export function installValidation(root = document) {
  for (const f of root.querySelectorAll('form')) f.noValidate = true;
  root.addEventListener('submit', (e) => {
    if (e.submitter?.value === 'cancel') return;
    if (!validateForm(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // подпись исчезает, как только человек исправил поле
  root.addEventListener('input', (e) => { if (e.target.matches?.('[aria-invalid="true"]') && !messageFor(e.target)) clear(e.target); });
  root.addEventListener('change', (e) => {
    if (e.target.type === 'radio') e.target.form?.querySelectorAll(`[name="${e.target.name}"]`).forEach(clear);
  });
}
