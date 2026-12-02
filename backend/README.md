# Backend

FastAPI API для сайта Chronum/Sandalis. Производственные расчёты и поиск находятся в `app/domain/`, HTTP-контракты — в `app/schemas/`, запросы и интеграции — в `app/services/`, SQLAlchemy-модели — в `app/models/`.

## Локальный запуск

Нужны Python 3.12 и PostgreSQL. Из каталога `backend/`:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Создайте `backend/.env` с локальными `DATABASE_URL`, `JWT_SECRET` (не менее 32 случайных байт для HS256) и `ENV=local`. Остальные параметры и их значения по умолчанию описаны в `app/core/config.py`.

```powershell
python -m alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

API-документация: `http://localhost:8000/api/docs`. Запуск полного сайта в Docker описан в корневом [`README.md`](../README.md).

## Структура и контракты

- `app/api/v1/` принимает HTTP-запросы, выбирает зависимости и применяет разрешения доступа.
- `app/schemas/` — публичные модели запросов и ответов. Изменения API-контрактов согласуются с `frontend/`, `desktop/` и `desktop-light/`.
- `app/domain/` — расчёты и правила, которые не должны зависеть от FastAPI, SQLAlchemy или внешней сети.
- `app/services/` — операции над данными и вызовы Discord/других сервисов.
- `app/models/` и `migrations/versions/` — состояние PostgreSQL. Каждое изменение схемы оформляется следующей Alembic-миграцией.
- `app/core/rate_limit.py` хранит общие фиксированные счётчики в PostgreSQL. Ключи HMAC не содержат исходный IP; просроченные корзины регулярно удаляются.
- `app/services/singleton_jobs.py` координирует фоновые проходы через advisory locks, чтобы несколько экземпляров не дублировали уведомления.

Сканер обрабатывает `MapData.sav` в памяти и синхронизирует подготовленные данные складов. Исходный файл не сохраняется и не отправляется.

Курсы клана принимают изображения через `POST /api/v1/clan/courses/media`: тип определяется по сигнатуре файла, размер ограничен 8 MiB, изображения доступны только авторизованным участникам соответствующего клана. В production API использует приватный Supabase Storage bucket. Задайте `SUPABASE_URL` и серверный `SUPABASE_SECRET_KEY` в окружении Render; `COURSE_MEDIA_BUCKET` по умолчанию равен `clan-course-media`. Ключ нельзя помещать во frontend или делать bucket публичным. Без настроенного хранилища загрузка изображений завершится ошибкой, чтение остальных разделов сайта продолжит работать.

## Production

В текущем Render Blueprint работает один сервис на основе корневого `Dockerfile`: Next.js принимает внешний трафик, FastAPI доступен только на loopback, а Next переписывает `/api/v1/*` на API. Внешняя PostgreSQL задаётся через `DATABASE_URL`.

`deploy/start.sh` выполняет `alembic upgrade head`, загружает справочные данные и запускает оба процесса. Production-переменные хранятся в Render Environment; актуальная схема описана в `infra/render.yaml` и корневом README. Содержимое панели Render нельзя проверить из репозитория.

`/auth/dev-token` и `/auth/discord/dev-setup` всегда запрещены при `ENV=prod`, даже если установлен `DEV_AUTH_SECRET`. Не добавляйте production-секреты в `.env.example`, Docker Compose или коммиты.

Production-зависимости зафиксированы с хешами в `requirements-runtime.txt`. Их исходные ограничения находятся в `requirements-runtime.in`. После осознанного обновления зависимостей пересоберите lock-файл из каталога `backend/`:

```powershell
pip-compile --resolver=backtracking --generate-hashes --strip-extras --output-file=requirements-runtime.txt requirements-runtime.in
pip-compile --resolver=backtracking --generate-hashes --allow-unsafe --constraint=requirements-runtime.txt --output-file=requirements-dev.txt requirements-dev.in
```

`requirements-dev.in` задаёт тестовые и локальные инструменты; `requirements-dev.txt` фиксирует их версии и хеши, сохраняя общие пакеты на версиях production lock. `requirements.txt` подключает оба lock-файла и используется для локальной разработки и CI. Проверьте diff обоих lock-файлов и сборку API перед коммитом.

## Аутентификация и границы клана

- Сайт использует сессионную HttpOnly cookie. API также принимает Bearer-токен для клиентов, которым cookie недоступна.
- Discord-вход проходит через `/auth/discord/login` и callback. Подписанный OAuth state сверяется с отдельной cookie; после входа пользователь выбирает сервер Discord, если он ещё не связан с кланом сайта.
- Гостевой токен открывает только публичные инструменты и каталог. Он не даёт доступ к клановым складам.
- `CurrentPrincipal`, `ClanSession` и `PermissionChecker` в `app/api/deps.py` — основные зависимости маршрутов. Не заменяйте серверную проверку прав скрытием кнопок в интерфейсе.
- Клановые модели наследуют `ClanScopedMixin`; фильтр SQLAlchemy в `app/core/tenancy.py` закрывает доступ к чужим строкам по умолчанию. При административном обходе фильтра используйте явный `bypass_clan_filter()` только на узком участке и задавайте клан для каждого запроса.
- Разработческие `/auth/dev-token` и `/auth/discord/dev-setup` всегда запрещены при `ENV=prod`. Не ослабляйте это условие ради локальной отладки.

Перед изменением доступа проверьте три слоя: scope в `app/core/permissions.py`, зависимость маршрута и ограничение выборки на уровне модели/сервиса. Для новой таблицы проверьте tenant-изоляцию до добавления CRUD-маршрутов.

### Discord OAuth: настройка и отладка

1. В Discord Developer Portal добавьте точный callback URI из `DISCORD_REDIRECT_URI` в Redirects приложения. Для локальной разработки это `http://localhost:8000/api/v1/auth/discord/callback`; production URL указан в `infra/render.yaml`.
2. Задайте `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, `FRONTEND_URL` и `JWT_SECRET` в окружении API. Не меняйте callback отдельно в Discord и на сервере: значения должны совпадать посимвольно.
3. Проверьте `/api/v1/health/live`, затем начните вход через `/api/v1/auth/discord/login`. Callback обменивает одноразовый code, проверяет подписанный `state` вместе с HttpOnly state-cookie и затем либо создаёт сессию, либо возвращает пользователя на выбор сервера.
4. Если пользователь владеет сервером, состоит в сервере уже подключённого клана или явно запросил смену сервера, callback сохраняет краткоживущее состояние выбора. Фронтенд загружает `/api/v1/auth/discord/setup`, пользователь выбирает сервер/клан, а `POST` на тот же путь завершает вход и удаляет состояние выбора.

При `discord.disabled` сначала проверьте наличие ID и secret. При `state_invalid` проверьте точное совпадение callback URI, доступность cookies между началом входа и callback, а также HTTPS и `COOKIE_SECURE` в production. При `setup_expired` пользователь слишком долго не выбирал сервер: начните вход заново. Если выбор сервера не появился, проверьте параметр `select_server`, cookie `sindaris_discord_setup` и сетевой ответ `GET /api/v1/auth/discord/setup`. Успешный OAuth сам по себе не даёт доступ к клану: доступ завершается только после выбора/подтверждения разрешённого клана.

## Контракты клиента и импорт скана

`app/schemas/` задаёт публичный формат. При изменении полей согласуйте совместимость с `frontend/`, `desktop/` и `desktop-light/`; клиент и сайт могут обновляться в разное время.

`POST /api/v1/stockpiles/import-scan` принимает только подготовленный JSON с именем склада из игрового сохранения. Исходный `.sav` в этот маршрут не отправляется. Склад ищется по стабильному игровому ключу из типа, гекса и координат, а пользовательское имя хранится как отображаемое имя. Склад и содержимое обновляются одной транзакцией; неизвестный код или неполный пакет не должен удалять прежнее содержимое.

Ограничения импорта: до 200 именованных складов, 50 000 строк предметов суммарно, тело до 8 MiB и 12 отправок за 10 минут на аккаунт с проверенным JWT, которому разрешён импорт предметов складов. Эта квота и лимит тела проверяются до разбора JSON или multipart. Гости и запросы без такой JWT-сессии, включая вход по clan API token, ограничены 60 отправками за 10 минут с одного IP до разбора тела. Изменяя эти значения, синхронно обновите `app/core/limits.py`, `app/core/scan_import_limit.py`, схему `GameScanImport` и клиентский лимит.

Общие fixed-window лимиты хранятся в PostgreSQL (`app/core/rate_limit.py`, миграция `0046_api_rate_limit_buckets.py`), чтобы учитываться между экземплярами API. В ключах используется HMAC, исходный IP не сохраняется. IP из reverse proxy принимается только от адресов `TRUSTED_PROXY_IPS`; не доверяйте произвольному `X-Forwarded-For`.

## Фоновые задачи и база

Изменения схемы оформляйте новой Alembic-миграцией, не правьте уже выпущенные миграции. Перед выпуском проверьте порядок `down_revision`, миграцию на тестовой базе и обратимость `downgrade()` там, где она безопасна.

Периодические уведомления запускаются из lifespan API. `app/services/singleton_jobs.py` использует PostgreSQL advisory transaction lock, чтобы один проход выполнял только один экземпляр. Новый повторяющийся процесс должен пользоваться тем же механизмом, иначе при масштабировании появятся дубликаты.

Локальная Compose-среда требует отдельные `POSTGRES_PASSWORD` и `JWT_SECRET` в `.env`. Не копируйте production-значения в репозиторий. Обязательные production-настройки — `DATABASE_URL` и `JWT_SECRET`; OAuth, Discord-бот, Sentry и Web Push включаются соответствующими необязательными переменными из `app/core/config.py`.

## Проверки перед изменением

Тестовая фикстура удаляет и пересоздаёт таблицы в `TEST_DATABASE_URL`. Не запускайте pytest с production-базой, обычной базой разработки или без отдельной disposable-базы. Инструкция запуска изолированного PostgreSQL стенда и точный формат переменной находятся в [`tools/guide/README.md`](../tools/guide/README.md); имя БД должно оканчиваться на `_test`, а хост должен быть локальным. Фикстура откажется работать, если тестовая цель совпадёт с `DATABASE_URL` приложения.

После запуска изолированного стенда задайте `TEST_DATABASE_URL` из руководства и запускайте проверки из `backend/`:

```powershell
py -3.12 -m alembic heads
py -3.12 -m pytest
```

CI дополнительно собирает сайт и desktop-клиенты. Для изменений схемы и auth недостаточно проверить только типы: подтвердите миграцию на отдельной PostgreSQL-базе, права кланов и совместимость клиента с API. Production Render Environment и состояние внешней базы из checkout не видны.
