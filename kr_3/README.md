# «Переговорка» 3.0 (MeetRoom) — практики 16–32

| Что | Где |
|---|---|
| Презентация (19 слайдов, заметки докладчиков) | `Переговорка 3.0 — доклад по практикам 16–32.pptx` |
| Отчёты ПР17–ПР32 (.md и .docx) | `reports/` (практика 16 — `../kr_2/reports/ПР16_UI_UX.md`) |
| Приложение | `app/` |
| Протоколы замеров, сканирований, учений, снимки | `evidence/` |
| Сборка отчётов и презентации | `reports/src/build.py`, `tools/build_deck.py` |

## Документация

[Код](app/docs/CODE.md) · [Функционал](app/docs/FEATURES.md) · [Тестовые примеры](app/docs/EXAMPLES.md) · [Справка по слайдам](app/docs/SLIDES_FACTS.md) · [API](app/docs/API.md)

## Запуск

Быстро, с демо-данными: `cd app && docker compose -f docker-compose.demo.yml up --build` → http://localhost:3000 (учётные записи — в [корневом README](../README.md)).


```bash
cd app && npm ci && npm start            # http://localhost:3000, документация API — /docs/
npm test                                 # 220 тестов
npm run coverage                         # тесты и пороги покрытия
scripts/ci-local.sh                      # весь конвейер (нужен Docker)
```

## Стенд

Как на сервере (nginx с HTTPS, копии, мониторинг), из каталога `app`: `deploy/init-env.sh`, `deploy/gen-selfsigned.sh localhost`, `deploy/deploy.sh 3.0.0`; мониторинг — `docker compose --profile monitoring up -d` (перед этим `export GRAFANA_PASSWORD=…` из `.env`).

## Что нового против 2.0

Слои «маршрут → сервис → репозиторий» и шина событий; сессии с одноразовым refresh-токеном, отзывом и обнаружением кражи; управление пользователями; еженедельные серии; активность без персональных данных и отзывы; документация API из одного файла; кэш файлов на год и на границе nginx; Grafana, Loki, Alertmanager; порог скорости, SBOM и наблюдение после выкладки.

## Чего ещё нет

Опроса реальных пользователей (снимок активности — проверочный прогон скриптом), второго фактора входа, выкладки 3.0 на виртуальную машину (проверена на стенде Docker).
