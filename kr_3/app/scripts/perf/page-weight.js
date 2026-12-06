'use strict';

// Объём загрузки главной страницы в браузере: первое открытие (пустой кэш) и повторное (тот же браузер).
// Нужен Chromium и пакет playwright-core (в зависимости проекта не входит — ставится отдельно):
//   CHROMIUM=<путь к браузеру> node scripts/perf/page-weight.js http://localhost:3000 [ещё адреса…]
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  for (const url of process.argv.slice(2)) {
    const ctx = await browser.newContext();
    for (const visit of ['первое открытие', 'повторное', 'повторное']) {
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      let bytes = 0; let requests = 0;
      cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; requests++; });
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      console.log(`${url} ${visit}: ${(bytes / 1024).toFixed(1)} КБ, запросов ${requests}`);
      await page.close();
    }
    await ctx.close();
  }
  await browser.close();
})();
