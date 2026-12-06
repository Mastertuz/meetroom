// Мелкие помощники для DOM. Весь пользовательский текст выводится через textContent/Text — защита от XSS.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const isEmpty = (v) => v === undefined || v === null || v === false;

function setProp(node, k, v) {
  if (k === 'class') node.className = v;
  else if (k === 'dataset') Object.assign(node.dataset, v);
  else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
  else if (k.startsWith('aria-') || k === 'role') node.setAttribute(k, v);
  else node[k] = v;
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (!isEmpty(v)) setProp(node, k, v);
  for (const c of children.flat()) {
    if (isEmpty(c)) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const show = (node, visible = true) => node.classList.toggle('hidden', !visible);

let toastTimer;
export function toast(message, isError = false) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.toggle('error', isError);
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), isError ? 7000 : 4000);
}

/** Обёртка обработчиков: блокирует кнопку на время запроса, показывает ошибку тостом (или в onError). */
export function guarded(fn, onError) {
  return async (event) => {
    event?.preventDefault?.();
    const btn = event?.submitter || (event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null);
    if (btn) btn.disabled = true;
    try { await fn(event); } catch (err) { (onError || ((e) => toast(e.message, true)))(err); } finally { if (btn) btn.disabled = false; }
  };
}

/** Подтверждение через <dialog>: Promise<boolean>. */
export function confirmDialog(text, yesLabel = 'Да') {
  const dlg = $('#confirmDialog');
  $('#confirmText').textContent = text;
  $('#confirmYes').textContent = yesLabel;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.returnValue = 'cancel';
    dlg.showModal();
    $('#confirmNo').focus();
  });
}

export const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (s) => s.slice(0, 10).split('-').reverse().join('.');
export const todayStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const nowStr = () => { const d = new Date(); return `${todayStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export function nextWorkday() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return todayStr(d);
}
export const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const plural = (n, one, few, many) => {
  const m10 = n % 10; const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};

/**
 * На телефоне таблицы показываются карточками: у каждой ячейки слева подпись столбца.
 * Подписи берутся из заголовка таблицы и проставляются автоматически при любом обновлении строк.
 */
export function autoLabelTables(root = document) {
  const label = (table) => {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    for (const tr of table.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((td, i) => { if (heads[i] && !td.dataset.label) td.dataset.label = heads[i]; });
    }
  };
  root.querySelectorAll('table.table').forEach(label);
  new MutationObserver((records) => {
    const tables = new Set(records.map((r) => r.target.closest?.('table.table')).filter(Boolean));
    tables.forEach(label);
  }).observe(root.body ?? root, { childList: true, subtree: true });
}
