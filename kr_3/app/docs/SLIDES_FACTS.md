# Справка по слайдам: откуда каждая цифра

Для подготовки к вопросам «за каждую букву». Слева — что написано на слайде, справа — где это проверить. Пути указаны от каталога `kr_3/app`, если не сказано иное. Номера слайдов — по полной версии доклада «Переговорка 3.0 — доклад по практикам 16–32»; в простой версии те же цифры.

## Числа о системе

| На слайде | Откуда | Как проверить |
|---|---|---|
| 47 операций API | `docs/openapi.yaml` | `npm run docs:check` → «операций 47»; страница `/docs/` |
| 220 автотестов (87 модульных + 133 интеграционных) | `tests/unit`, `tests/integration` | `npm test` → «tests 220, pass 220» |
| 99,6 % строк кода проверено | отчёт покрытия | `npm run coverage` → строка «all files» |
| 17 таблиц, 16 индексов, 11 триггеров | `docs/sql/schema.sql`, вторая строка | `npm run schema:dump` |
| 9 миграций | `src/db/migrations/001…009` | список файлов |
| Конвейер 10 шагов, 65 секунд | `scripts/ci-local.sh` | `../evidence/pr27_ci_local.txt` |
| 103 компонента в образе (SBOM) | Trivy, формат CycloneDX | `../evidence/pr27_ci_local.txt` |

## Слайды по практикам

| Слайд | На слайде | Откуда |
|---|---|---|
| 3 (ПР16) | шкала дня, длительность сохраняется, повтор, счётчик мест | `public/js/app.js`, `public/js/timeline.js`; ручные сценарии 2–7 в `docs/EXAMPLES.md` |
| 4 (ПР17) | 17 таблиц в 5 группах | `docs/sql/schema.sql`; `docs/CODE.md`, раздел 6 |
| 5 (ПР17) | SQLite 0,033 / 0,011 мс, PostgreSQL 0,100 / 0,128 мс | `../evidence/pr17_sqlite_vs_postgres.txt`, запуск `scripts/dbcompare/run.sh` |
| 5 | процессор на 1000 операций: SQLite 12–34 мс, PostgreSQL 190–260 мс | там же: `nodeCpuMsPer1000` и `pgServerCpuMsTotal` ÷ число операций |
| 5 | проверка пароля 21 мс, поиск 0,034 мс, шифрование строки 0,004 мс | там же, блок `crypto` |
| 6 (ПР18) | правила: 8–21, 15 мин – 4 ч, 30 дней, 5 броней, места, серия | `src/services/bookingRules.js`, `RULES`; тесты `tests/unit/bookingRules.test.js` |
| 7 (ПР19) | одно описание → три документа | `scripts/docs-build.js`; `docs/API.md`, `docs/postman_collection.json`, `public/docs/index.html` |
| 8 (ПР20) | пропуск 15 минут | `src/config.js`, `jwtTtlSeconds` = 900 |
| 8 | 5 попыток в минуту — nginx | `deploy/nginx/default.conf.template`, зона `login` `rate=5r/m` |
| 8 | 10 за 15 минут — приложение | `src/config.js`, `loginMaxAttempts` и `loginWindowMs` |
| 8 | 8 неудач — вход закрыт на 15 минут | `src/config.js`, `lockThreshold`, `lockSeconds`; тест «Блокировка входа» в `tests/integration/auth.test.js` |
| 8 | повтор старого ключа = кража | `src/services/authService.js`, `refresh()`; `../evidence/pr28_alerts.txt` |
| 9 (ПР21) | 10 секунд, повтор через 0,3 и 0,9 с, один обмен на все запросы | `public/js/api.js`: `timeoutMs`, `RETRY_DELAYS`, `refreshing`; `tests/unit/frontend.test.js` |
| 10 (ПР22) | 12 тестов OWASP | `tests/integration/security.test.js` |
| 10 | npm audit: 2 уязвимости → 0 | `../evidence/pr22_npm_audit_before.txt`, `..._after.txt` |
| 10 | Semgrep: 135 файлов, 4 замечания | `../evidence/pr22_semgrep.txt` (локальный тестовый ключ и предупреждения про имя хоста в nginx, разбор — отчёт ПР22) |
| 10 | Trivy: 0 высоких и критических | `../evidence/pr27_ci_local.txt` |
| 10 | Nuclei: 3308 шаблонов, высоких и средних нет | `../evidence/pr22_nuclei.txt` |
| 11 (ПР23) | 60,3 → 49,0 КБ (−19 %); 3,9 → 1,7 КБ | `../evidence/pr23_client_cache_redesign.txt`, команда `scripts/perf/page-weight.js` (замер после нового дизайна; до него было 36,6 КБ) |
| 11 | ×24, 592 → 3,1 мс | отчёт `../../kr_2/reports/ПР17_Оптимизация_производительности.md` (1 млн броней) |
| 11 | минус 3 % (14 318 → 13 849 запросов/с) | `../evidence/pr23_perf_v2_vs_v3.txt`, строка «Смешанная нагрузка» |
| 12 (ПР24) | 64 → 0 мест с SQL вне слоя данных | подсчёт строк с SELECT/INSERT/UPDATE/DELETE в `routes`, `services`, `app.js`, `http.js`, `middleware.js` версий 2.0 и 3.0; тест «SQL есть только в репозиториях» |
| 12 | 222 → 78 строк | `wc -l ../../kr_2/app/src/routes/bookings.js src/routes/bookings.js` |
| 12 | 22 → 0 замечаний линтера, предел сложности 15 | `eslint.config.js`; `npm run lint` |
| 12 | 10 тестов архитектуры | `tests/unit/architecture.test.js` |
| 13 (ПР25) | рост: 572 запроса/с; всплеск: 1019 запросов/с, p95 18,8 мс; 10 минут: 308 запросов/с | `../evidence/pr25_k6.txt`; сценарий `tests/load/k6.js` |
| 13 | 334 128 запросов без ошибок | 63 155 + 76 952 + 194 021 из того же файла |
| 13 | память 89,6 → 92,2 МБ | там же, строка «RSS, МБ, каждую минуту» |
| 13 | 10 дефектов | журнал дефектов, отчёт ПР25 |
| 14 (ПР26) | 14 проверок; наблюдение 20 с; 45 с / 2 с / 13 с / 44 с | `deploy/smoke.sh`, `deploy/deploy.sh`; `../evidence/pr26_deploy_drill.txt` |
| 15 (ПР27) | 10 шагов, 65 секунд | `scripts/ci-local.sh`; `../evidence/pr27_ci_local.txt` |
| 16 (ПР28) | 15 панелей | `deploy/grafana/dashboards/meetroom.json` |
| 16 | 12 правил, 8 проверены тестами | `deploy/prometheus/alerts.yml`, `alerts.test.yml` |
| 16 | журналы 14 дней | `deploy/loki/loki.yml`, `retention_period: 336h` |
| 16 | 81 с от остановки до оповещения | `../evidence/pr28_alerts.txt`: остановка 22:18:44, оповещение 19:20:05 UTC = 22:20:05 МСК |
| 17 (ПР29–30) | без имени, почты, адреса; 90 дней; отказ настройкой | `src/services/activityService.js`; миграция 009; `src/config.js` `activityRetentionDays` |
| 17 | снимок — проверочный прогон | сценарии выполнял браузер под управлением скрипта; выводов о людях не делаем |
| 18 (итоги) | 2.0 → 3.0: 126 → 220 тестов, 29 → 47 операций, 6 → 12 правил, 64 → 0, 8 ч → 15 мин | отчёты `../../kr_2/ОТЧЕТ_О_ВЫПОЛНЕНИИ.md` и этого этапа |

## Что честно говорить, если спросят об ограничениях

- Опроса реальных пользователей не было; статистика на слайде — проверочный прогон.
- Версия 3.0 проверена на стенде в Docker; на виртуальную машину выкладывалась версия 2.0.
- Второго фактора входа нет — это следующий шаг.
- Сравнение скорости записи SQLite и PostgreSQL не полностью равное: в нашем режиме SQLite не ждёт диск при каждой записи.
