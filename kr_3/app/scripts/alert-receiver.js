'use strict';

// Приёмник оповещений Alertmanager: пишет в журнал (попадает в Loki) и, если заданы токен и чат, пересылает в Telegram.
const http = require('node:http');

const { ALERT_TELEGRAM_TOKEN: token, ALERT_TELEGRAM_CHAT: chat } = process.env;
const log = (level, msg, fields) => console.log(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }));

async function forward(text) {
  if (!token || !chat) return;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text }), signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) log('error', 'telegram_failed', { status: res.status });
}

http.createServer((req, res) => {
  if (req.method !== 'POST') return res.end('ok');
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', () => {
    res.end();
    try {
      for (const a of JSON.parse(body).alerts ?? []) {
        const level = a.status === 'resolved' ? 'info' : a.labels.severity === 'critical' ? 'error' : 'warn';
        log(level, 'alert', { status: a.status, alert: a.labels.alertname, severity: a.labels.severity, summary: a.annotations.summary, since: a.startsAt });
        forward(`${a.status === 'resolved' ? '✅' : '🔴'} ${a.labels.alertname}: ${a.annotations.summary}`).catch((e) => log('error', 'telegram_failed', { error: e.message }));
      }
    } catch (e) { log('error', 'bad_payload', { error: e.message }); }
  });
}).listen(9099, () => log('info', 'receiver_started', { telegram: Boolean(token && chat) }));
process.on('SIGTERM', () => process.exit(0));
