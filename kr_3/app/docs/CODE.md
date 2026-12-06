# Документация по коду — «Переговорка» (MeetRoom 3.0)

Документ объясняет, как устроен код: из чего состоит приложение, как проходит запрос, где что лежит и как это проверить. Как пользоваться системой — в [FEATURES.md](FEATURES.md), как запустить — в [README](../../README.md).

## 1. Технологии

| Что | Чем сделано | Почему |
|---|---|---|
| Сервер | Node.js 24, Express 5 | одна внешняя зависимость в работе — Express |
| База данных | SQLite через встроенный модуль `node:sqlite` | один файл, без отдельного сервера; для одного сервера быстрее и экономнее (замер — отчёт ПР17) |
| Пароли, токены | встроенный `node:crypto`: scrypt, HMAC-SHA256 | без сторонних библиотек криптографии |
| Интерфейс | HTML, CSS, JavaScript-модули без фреймворков | 36,6 КБ при первом открытии |
| Запуск | Docker, Docker Compose, nginx | одинаково на любом компьютере |
| Проверка | встроенный `node:test`, ESLint, k6 | 220 автотестов, линтер, нагрузка |

## 2. Структура каталогов

```
app/
├── src/                      сервер
│   ├── server.js             точка входа: открыть БД, запустить HTTP, таймеры, корректная остановка
│   ├── app.js                сборка приложения: все части создаются и связываются здесь
│   ├── config.js             настройки из переменных окружения
│   ├── routes/               HTTP: разбор запроса и формат ответа (без SQL и без правил)
│   ├── services/             бизнес-логика и правила (без HTTP и без SQL)
│   ├── repositories/         единственное место, где пишется SQL
│   ├── db/                   подключение к SQLite, миграции 001–009, копии, очистка
│   ├── security/             JWT, пароли, разрешения ролей, определение устройства
│   ├── middleware.js         общие обработчики: заголовки защиты, лимиты, вход, ошибки, журнал
│   ├── events.js             шина событий
│   ├── subscribers.js        реакции на события: сброс кэша, журнал действий, метрики, статистика
│   ├── cache.js              кэш в памяти со сроком жизни
│   ├── static.js             отдача файлов интерфейса: отпечатки, сжатие, кэш браузера
│   ├── metrics.js            метрики для Prometheus
│   ├── logger.js             журнал в формате JSON со скрытием секретов
│   ├── http.js               постраничный вывод, сортировка, cookie, повтор запросов
│   ├── validation.js         проверка входных данных
│   └── errors.js             класс ошибки с HTTP-кодом
├── public/                   интерфейс
│   ├── index.html, style.css
│   ├── js/api.js             клиент API: тайм-аут, повтор, продление входа
│   ├── js/store.js           хранилище состояния с подпиской
│   ├── js/session.js         общий клиент и учёт действий
│   ├── js/app.js             экраны: комнаты, брони, приглашения, администрирование
│   ├── js/profile.js         экран «Профиль»: устройства, пароль, данные, отзывы
│   ├── js/insights.js        активность, отзывы и пользователи для администратора
│   ├── js/timeline.js        шкала занятости дня
│   └── docs/                 страница документации API (создаётся автоматически)
├── tests/unit/               модульные тесты (87)
├── tests/integration/        интеграционные тесты через HTTP (133)
├── tests/load/               нагрузка: k6 и собственный генератор
├── docs/                     openapi.yaml, API.md, Postman, схема БД, CRUD-скрипты, эти документы
├── scripts/                  служебные скрипты: демо-данные, копии, документация, замеры, CI
├── deploy/                   nginx, мониторинг, скрипты выкладки и отката
├── Dockerfile, docker-compose.yml, docker-compose.demo.yml
└── package.json, eslint.config.js
```

## 3. Как проходит запрос

```
браузер → nginx (TLS, лимиты) → Express
  → общие обработчики: номер запроса, защитные заголовки, журнал, разбор JSON
  → /api/v1: лимит запросов → проверка типа содержимого → определение устройства → вход по токену
  → маршрут (routes/*.js): проверяет поля, вызывает сервис
  → сервис (services/*.js): применяет правила, открывает транзакцию
  → репозиторий (repositories/*.js): выполняет SQL
  → сервис публикует событие → подписчики: кэш, журнал действий, метрики, статистика
  → ответ JSON; при ошибке — единый формат { error: { code, message, requestId } }
```

Пример — создание брони (`POST /api/v1/bookings`):

1. `routes/bookings.js` проверяет поля (`roomId`, `title`, `start`, `end`, участники).
2. `services/bookingService.js → create()` проверяет правила времени (`bookingRules.validateInterval`), затем в одной транзакции: комната существует и вмещает всех, у человека меньше 5 будущих броней, время не занято.
3. `repositories/bookings.js` вставляет бронь, участников и уведомления.
4. После фиксации — событие `booking.created`: сбрасывается кэш расписания, пишется журнал действий, растёт метрика.
5. Если две брони всё же пришли одновременно, триггер базы данных не даст записать вторую.

## 4. Слои и правила зависимостей

| Слой | Может обращаться к | Не может | Чем проверено |
|---|---|---|---|
| routes | services, validation, http, middleware | SQL, другие маршруты | тест архитектуры |
| services | errors, time, bookingRules, security | Express, SQL, БД | тест архитектуры |
| repositories | только переданную функцию запросов | services, Express, errors | тест архитектуры |
| db | node:sqlite, файлы миграций | верхние слои | тест архитектуры |

Тесты архитектуры (`tests/unit/architecture.test.js`, 10 штук) запускаются вместе с остальными: SQL вне репозиториев, цикл между модулями или вторая внешняя зависимость остановят сборку.

Все части создаются в одном месте — `createContext()` в `src/app.js`: репозитории получают функцию запросов, сервисы — репозитории, часы, настройки и шину событий. Поэтому в тестах легко подставить базу в памяти и «замороженное» время.

## 5. Основные модули

| Модуль | Отвечает за | Главные функции |
|---|---|---|
| `services/authService.js` | вход и сессии | `register`, `login`, `refresh`, `principal`, `logout`, `logoutAll`, `changePassword`, `exportData`, `deleteAccount` |
| `services/bookingService.js` | брони и серии | `create`, `createSeries`, `update`, `cancel`, `cancelSeries`, `mine`, `invitations` |
| `services/bookingRules.js` | правила времени | `validateInterval`, `canCancel`, `canModify`, `validateCapacity` |
| `services/roomService.js` | комнаты и оборудование | `search`, `get`, `schedule`, `create`, `update`, `setEquipment` |
| `services/activityService.js` | статистика без персональных данных | `record`, `trackClient`, `report`, `flush` |
| `services/feedbackService.js` | отзывы | `submit`, `handle`, `list`, `mine` |
| `services/userAdminService.js` | управление пользователями | `list`, `update` (роль, блокировка) |
| `security/permissions.js` | права ролей | `ROLES`, `can(user, permission)` |
| `security/jwt.js` | токены доступа | `sign`, `verify` (алгоритм зафиксирован) |
| `security/password.js` | хэш паролей | `hashPassword`, `verifyPassword` (scrypt, сравнение за постоянное время) |

## 6. База данных

17 таблиц, 16 индексов, 11 триггеров, 1 представление; полный текст — [docs/sql/schema.sql](sql/schema.sql) (создаётся командой `npm run schema:dump`), примеры запросов — [docs/sql/crud.sql](sql/crud.sql).

| Группа | Таблицы |
|---|---|
| Учётные записи | `users`, `sessions`, `refresh_tokens`, `login_throttle` |
| Комнаты | `rooms`, `equipment`, `room_equipment` |
| Брони | `bookings`, `booking_series`, `booking_participants`, `room_load` |
| Сообщения | `notifications`, `feedback` |
| Служебные | `audit_log`, `activity_events`, `idempotency_keys`, `schema_migrations` |

Схема меняется только миграциями `src/db/migrations/NNN_*.sql`. Каждая выполняется в своей транзакции; номер применённой записывается в `schema_migrations`; при ошибке база остаётся на прежней версии.

## 7. Вход и права

- Пароль хранится как хэш scrypt со случайной солью.
- После входа клиент получает токен доступа (JWT, 15 минут) и одноразовый ключ продления в cookie `HttpOnly; SameSite=Strict`. В базе хранится только SHA-256 ключа.
- При каждом запросе проверяется, что сессия не закрыта и пользователь не заблокирован. Роль берётся из базы, а не из токена.
- Повторное предъявление уже использованного ключа (позже 10 секунд) закрывает сессию и отправляет оповещение.
- Права — набор разрешений роли (`permissions.js`). Маршрут проверяет разрешение, сервис — что объект принадлежит пользователю.

## 8. Настройки (переменные окружения)

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `PORT` | 3000 | порт сервера |
| `DB_FILE` | `data/meetroom.db` | файл базы |
| `JWT_SECRET` | — (в production обязателен, ≥ 32 символов) | ключ подписи токенов |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | `admin@meetroom.local` / в production обязателен | администратор при первом запуске |
| `JWT_TTL_SECONDS` | 900 | срок токена доступа |
| `SESSION_TTL_SECONDS` | 1 209 600 (14 дней) | срок сессии |
| `COOKIE_SECURE` | 1 в production | cookie только по HTTPS |
| `LOCK_THRESHOLD`, `LOCK_SECONDS` | 8, 900 | блокировка входа после неудач |
| `LOGIN_MAX_ATTEMPTS`, `API_RATE_LIMIT` | 10, 300 | лимиты запросов с одного адреса |
| `CACHE_TTL_MS` | 30 000 | срок кэша приложения |
| `ACTIVITY`, `ACTIVITY_RETENTION_DAYS` | 1, 90 | сбор статистики и срок её хранения |
| `LOG_LEVEL`, `SLOW_QUERY_MS` | info, 100 | журнал и порог медленного запроса |
| `METRICS_TOKEN` | — | доступ Prometheus к `/metrics` |

Полный список — `src/config.js` и `.env.example`.

## 9. Тесты и проверки

| Команда | Что делает |
|---|---|
| `npm test` | все 220 тестов |
| `npm run coverage` | тесты с порогами покрытия (строки ≥ 97 %, ветви ≥ 90 %) |
| `npm run lint` | ESLint: стиль и сложность функций (≤ 15) |
| `npm run docs:check` | документация API и схема БД соответствуют коду |
| `npm run perf:gate` | короткий замер скорости с порогами |
| `scripts/examples.sh` | тестовые примеры запросов к запущенному приложению |
| `scripts/ci-local.sh` | весь конвейер из 10 шагов (нужен Docker) |

| Файл тестов | Что проверяет |
|---|---|
| `unit/bookingRules.test.js` | правила времени брони |
| `unit/schema.test.js` | ограничения БД, CRUD-скрипты, планы запросов |
| `unit/architecture.test.js` | границы слоёв |
| `unit/frontend.test.js` | клиент API и хранилище состояния |
| `unit/infrastructure.test.js` | события, журнал, метрики, статика |
| `integration/auth.test.js` | вход, сессии, блокировка, роли, персональные данные |
| `integration/business.test.js` | серии, статистика, отзывы |
| `integration/security.test.js` | проверки по списку OWASP Top 10 |
| `integration/api-v1.test.js`, `api.test.js` | все возможности API |
| `integration/contract.test.js` | код и `openapi.yaml` совпадают |

## 10. Как добавить возможность

1. Описать операцию в `docs/openapi.yaml`.
2. Если нужны новые данные — миграция `src/db/migrations/010_*.sql` и методы в репозитории.
3. Правила — в сервисе; если действие должно попасть в журнал или сбросить кэш — опубликовать событие и добавить строку в `subscribers.js`.
4. Маршрут: проверка полей и вызов сервиса.
5. Тесты, затем `npm run docs:build`, `npm test`, `npm run lint`.
