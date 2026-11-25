'use strict';

// Измеряет простой сервиса: опрашивает URL каждые 100 мс (таймаут запроса 1 с: зависший запрос считается сбоем) до сигнала SIGINT/SIGTERM и печатает итог в JSON.
// Использование: NODE_TLS_REJECT_UNAUTHORIZED=0 node deploy/test/poll.js https://localhost:8443/api/ready
const url = process.argv[2];
const samples = [];
let running = true;

async function loop() {
  while (running) {
    const t = Date.now();
    let code;
    try { code = (await fetch(url, { signal: AbortSignal.timeout(1000) })).status; } catch { code = 'ERR'; }
    samples.push({ t, code });
    await new Promise((r) => setTimeout(r, 100));
  }
}

function summary() {
  let longest = 0; let start = null; let failed = 0; const codes = {};
  for (const s of samples) {
    const ok = s.code === 200;
    if (!ok) { failed++; codes[s.code] = (codes[s.code] || 0) + 1; if (start === null) start = s.t; }
    else if (start !== null) { longest = Math.max(longest, s.t - start); start = null; }
  }
  if (start !== null) longest = Math.max(longest, samples.at(-1).t - start);
  return { requests: samples.length, failed, errorCodes: codes, longestOutageSeconds: Number((longest / 1000).toFixed(1)) };
}

const stop = () => { running = false; };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
loop().then(() => { console.log(JSON.stringify(summary())); });
