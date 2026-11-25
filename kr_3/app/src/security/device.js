'use strict';

/** Класс устройства и браузер по User-Agent. Сам User-Agent не хранится: он позволяет «узнать» устройство пользователя. */
function describeDevice(ua = '') {
  let device = 'unknown';
  if (/bot|crawl|spider|curl|wget/i.test(ua)) device = 'bot';
  else if (/ipad|tablet|android(?!.*mobile)/i.test(ua)) device = 'tablet';
  else if (/mobile|iphone|android/i.test(ua)) device = 'mobile';
  else if (/windows|macintosh|linux|cros/i.test(ua)) device = 'desktop';
  const browser = [['Edg/', 'Edge'], ['YaBrowser', 'Яндекс Браузер'], ['OPR/', 'Opera'], ['Firefox', 'Firefox'], ['Chrome', 'Chrome'], ['Safari', 'Safari']]
    .find(([mark]) => ua.includes(mark))?.[1] ?? '';
  return { device, browser };
}

module.exports = { describeDevice };
