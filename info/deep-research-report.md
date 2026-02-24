# AI-friendly local-first fullstack для персональных приложений: стек, синк-движок, MCP и scaffold для coding-агента

## Карта решений

Ниже — 5 реалистичных архитектурных вариантов (A–E). Все удовлетворяют базовой цели “instant local UX + оффлайн + догоняющая синхронизация”, но сильно отличаются по **time‑to‑market**, сложности контуров синка и степени “прозрачности для агента”.

**Вариант A — Replicache‑style push/pull протокол (BYOB), Postgres authoritative, WS/SSE poke**  
Классическая схема “push мутаций + pull патча + cookie + lastMutationIDChanges + poke”, где клиент держит локальный KV‑store и применяет мутации мгновенно, а сервер подтверждает прогресс через lastMutationID в pull. Типы запросов/ответов и ключевые семантики фиксированы. citeturn1view1turn6view1turn1view4

**Вариант B — ElectricSQL Postgres Sync (read‑path) + локальный стор (PGlite/стейт‑стор) + свой write‑path**  
Сервис между API и Postgres читает logical replication и раздаёт “shapes” (частичные реплики) клиентам; write‑path не даётся “из коробки” — выбираются паттерны optimistic writes/очередь/rollback. citeturn1view5turn7view0turn1view6

**Вариант C — Custom: opslog/event‑sourcing + materialized views + свой протокол репликации**  
Полный контроль: универсальный opslog на сервере (authoritative commit), локальная БД на клиенте, протокол репликации (пакеты операций/патчи), конфликты через server‑wins или точечные CRDT (для документов). (Это дизайн‑рамка; конкретика зависит от выбранного формата opslog и правил мерджа.)

**Вариант D — entity["company","Rocicorp","sync engine vendor"] Zero (query‑driven sync engine) + Postgres authoritative + локальное хранилище (IndexedDB) + persistent WebSocket**  
Синк-движок “как продукт/фреймворк”: локальные reactive queries и client‑first мутации, а серверный слой ограничивается строго заданными контрактами: `schema.ts`, `queries.ts`, `mutators.ts`, плюс два endpoint’а (query/mutate). Zero-cache держит SQLite‑реплику Postgres и требует LB с WebSocket. citeturn11view0turn14view0turn11view2turn10search1turn13search5

**Вариант E — entity["company","PowerSync","postgres-sqlite sync vendor"] (Postgres↔SQLite sync engine) + локальная SQLite (в т.ч. WASM на web) + upload queue через ваш backend API**  
Сервис потребляет logical replication Postgres, стримит изменения клиентам (WebSocket/HTTP stream), поддерживает partial replication через правила, а локальные записи применяются мгновенно и встают в очередь на отправку на ваш API (сервер остаётся authoritative). citeturn7view1turn7view2turn7view3

## Разбор вариантов синка

### Вариант A — Replicache‑style push/pull + cookie + lastMutationIDChanges + poke

**Схема компонентов**  
Client: локальный persistent KV‑store + “mutators” + “subscriptions” (реактивные запросы к локальным данным). citeturn1view0turn4search4turn4search0  
Sync: HTTP `push` (батч мутаций) + HTTP `pull` (patch) + `poke` (WS/SSE). citeturn1view1turn6view1turn1view4  
Server: ваш API (Bun/Node/Go) + Postgres authoritative + таблицы sync‑метаданных. citeturn1view0turn1view3  
Notifier: WS/SSE или внешний провайдер; “poke” без данных. citeturn1view4  
MCP: отдельный сервис рядом с API, который даёт агенту read/write инструменты поверх тех же доменных контрактов.

**Как работает оффлайн и reconnection**  
Клиент применяет мутации локально мгновенно (UI не ждёт сеть), а push ретраится на фоне; протокол требует “атомарности и порядка” на сервере, а клиент продолжит повторять мутацию, пока сервер не подтвердит обработку через `lastMutationID` в pull. citeturn1view1turn6view1  
Ключевой механизм идемпотентности: сервер должен игнорировать мутации `id <= lastMutationID` и отбрасывать “дыры” (`id > lastMutationID+1`). citeturn1view1

**Как работает realtime “poke”**  
Сервер после коммита применённых мутаций отправляет всем релевантным клиентам “poke” (hint), клиент делает `pull` и получает patch. “Poke” по документации не несёт данных, это только сигнал “pull soon”, реализуемый через WebSocket/SSE/managed WS. citeturn1view4

**Минимальный корректный протокол (заготовка)**  
PushRequest (фиксированная форма): `pushVersion`, `clientGroupID`, `mutations[]`, `profileID`, `schemaVersion`. citeturn1view1  
PullRequest: `pullVersion`, `clientGroupID`, `cookie`, `profileID`, `schemaVersion`. citeturn6view1  
PullResponse OK: `cookie` (orderable), `lastMutationIDChanges` (map client→lastMutationID), `patch` (`put`/`del`/`clear`). citeturn6view1  
Если cookie “не годится”, сервер может прислать `clear` + полный rebuild через `put` операций. citeturn6view1

**Cookie‑стратегия (рекомендуемая для personal apps)**  
“Global version strategy”: один глобальный `version`, инкремент на каждом push; каждая доменная сущность имеет `lastModifiedVersion`, и cookie — это `version` последнего pull. Документация прямо описывает такой подход и упоминает его ограничения по конкуррентности (сервер-wide сериализация пушей) и “сложнее для read authorization”. citeturn1view3  
Практичный компромисс: **per‑space global version** (где “space” = user/tenant). Это сохраняет простоту диффа “changes since version”, но уменьшает глобальную сериализацию (в личных приложениях обычно достаточно).

**Модель серверных таблиц и индексов (минимум для “changes since cookie”)**  
Опираемся на схему/идею из global version strategy: системная таблица версии + таблицы client/clientGroup + поля `lastModifiedVersion` и `deleted` в доменных таблицах. citeturn1view3

Минимальный набор таблиц (Postgres):

- `replicache_space(space_id PK, version bigint not null)` — текущая версия “пространства” (или один row глобально). citeturn1view3  
- `replicache_client_group(id PK, user_id, space_id FK)` — группа клиентов (например, браузер‑профиль). citeturn1view3  
- `replicache_client(id PK, client_group_id FK, last_mutation_id bigint, last_modified_version bigint)` — прогресс подтверждённых мутаций по каждому clientID, чтобы формировать `lastMutationIDChanges`. citeturn1view3turn6view1  
- Доменные таблицы (пример `task`): `task(id PK, ..., last_modified_version bigint not null, deleted boolean not null default false)` — чтобы pull мог выбирать “всё, что изменилось после cookie”. citeturn1view3

Индексы:

- `task(space_id, last_modified_version)` (или без space_id, если глобально)  
- `replicache_client(client_group_id)` + уникальный/PK по `id`  
- (Опционально) отдельный “change log” для быстрых patch’ей по ключам, если доменных таблиц много.

Алгоритм `pull` при global version:  
1) Прочитать `space.version = nowVersion`. citeturn1view3  
2) Если `cookie` null → вернуть `clear` + snapshot. citeturn6view1  
3) Иначе выбрать строки `last_modified_version > cookieVersion` и отдать их как `put` или `del` (если `deleted=true`). citeturn1view3turn6view1  
4) `cookie = nowVersion`. citeturn1view3turn6view1

**Сложность реализации (для агента), риски, стоимость поддержки**  
Сложность высокая: нужно аккуратно обеспечить идемпотентность, атомарность “эффекты мутации + обновление lastMutationID” и корректный diff‑layer. citeturn1view1turn6view1  
Операционные риски средние: всё внутри вашего API, но на вас “правильность протокола”. Стоимость поддержки растёт с требованиями к partial replication, сложным правам и коллаборации (особенно если уйти от global version к row version). citeturn1view3

**How to de-risk**  
Сделать минимальный прототип с 1 сущностью и 3 мутациями, а затем прогнать property‑tests по инвариантам (duplicate push, out‑of‑order, stale cookie → full resync, параллельные клиенты, частичная репликация). Семантики “atomic & ordered” и правила `lastMutationID` должны быть тестами‑стопперами. citeturn1view1turn6view1

### Вариант B — ElectricSQL Postgres Sync + локальный стор + свой write‑path

**Схема компонентов**  
Server side: отдельный sync‑service (Elixir) между API и Postgres, читает logical replication и раздаёт “shapes” клиентам. citeturn1view5  
Client side: потребляет shape‑API, кладёт данные в выбранный стор (можно PGlite). citeturn1view5turn1view6turn7view5  
Write path: **не предоставляется как встроенный bi‑directional sync** — Electric прямо позиционируется как read‑path sync, а write‑path предлагается реализовывать паттернами. citeturn7view0

**Оффлайн и reconnection**  
Оффлайн‑writes достигаются либо “optimistic state” поверх read‑path синка, либо “shared persistent optimistic state”, либо “through-the-database sync” с локальной БД и очередью изменений. Electric описывает эти паттерны как варианты, подчёркивая trade‑offs и сложности rollback/merge. citeturn7view0

**Realtime “poke”**  
Данные приходят по каналу синк‑сервиса (shape delivery) — по сути, это не “poke”, а поток изменений; механика фан‑аута и partial replication заявлена как ключевая функция Postgres Sync. citeturn1view5

**Сложность/риски**  
Сложность средняя/высокая: read‑path мощный, но write‑path и конфликтность вы организуете сами. citeturn7view0  
Риск: если вам нужен “честный bi‑directional sync” (локальные записи → автоматом в Postgres), то придётся строить свой контур с очередью, idempotency и rollback. citeturn7view0turn1view6  
Если ориентироваться на PGlite sync plugin: он прямо помечен как alpha и пока не поддерживает local writes “synced out” и conflict resolution. citeturn1view6

**How to de-risk**  
До выбора: собрать “write‑path spike” по паттерну **shared persistent optimistic state** и измерить: частоту rollback, среднее время “commit confirmed”, долю конфликтов, UX‑стоимость. citeturn7view0

### Вариант C — Custom: SQLite/PGlite-first + opslog + server-wins/CRDT

**Схема компонентов**  
Client: локальная SQL‑БД (SQLite WASM или PGlite) с реактивными запросами/инвалидацией; opslog (таблица операций) + очередь на отправку. citeturn8view2turn8view0turn7view5  
Server: Postgres authoritative; ingest операций через WebSocket или HTTP; материализация в доменные таблицы; отдельный changefeed (WS/SSE) на клиентов.  
Sync: протокол репликации “ops since cursor”, курсор = LSN/монотонный seq; conflict rules: server‑wins + UI для конфликтов, а для документов — CRDT (например, коммутативный blob). PowerSync‑подход (не как продукт, а как паттерн) прямо описывает event‑sourcing через logical replication и возможность поверх него держать CRDT‑документы. citeturn7view3

**Оффлайн и reconnection**  
Оффлайн: транзакции пишутся в локальную БД и в opslog; при reconnection очередь дозаливается; сервер возвращает authoritative состояние/патчи, клиент перебазирует локальные pending ops или откатывает с UX‑сигнализацией.

**Realtime “poke”**  
Либо server→client “poke” (NOTIFY/LISTEN внутри сервера → WS), либо полноценный stream изменений. LISTEN/NOTIFY — нативный механизм Pub/Sub в Postgres. citeturn4search7turn4search3turn4search19

**Сложность/риски**  
Это максимальная гибкость и максимальная цена: вы изобретаете свой репликационный протокол, правила резолюции и тест‑инструментарий.  
Главный риск — “скрытая” сложность конфликтов и rollback, особенно когда локальные транзакции могут нарушать серверные инварианты. (Это особенно заметно при referential integrity и конкурентных изменениях.)

**How to de-risk**  
Сначала ограничить предметную область: “server‑wins + UI for conflicts” и только 1–2 CRDT‑типа (например, текст/доска). Затем добавить property‑tests и chaos‑reconnect tests (simulate offline windows, reorder, duplicate delivery, partial replication).

### Вариант D — Rocicorp Zero (query‑driven), Postgres authoritative, IndexedDB local store, persistent WebSocket

**Схема компонентов**  
Client: `zero-client` с локальным нормализованным datastore’ом, client‑first query execution и reactive updates. citeturn11view0turn11view1  
Local DB: на web Zero опирается на IndexedDB (а на RN допускает SQLite‑kvStore); документация по mutators прямо говорит, что local writes “почти всегда <1 frame”, но из‑за IndexedDB они “технически асинхронные”. citeturn13search5turn13search4  
Server: ваш API сервер реализует **строго 2 контракта**:
- `Query endpoint`: принимает имя query + args и возвращает ZQL (security/perf gate). citeturn14view0  
- `Mutate endpoint`: исполняет mutators на сервере и пишет в Postgres. citeturn14view0  
Sync engine: `zero-cache`, который держит read‑only реплику Postgres и обслуживает клиентов; деплой описывает компоненты view‑syncer/replication‑manager и явно требует LB с WebSocket. citeturn11view2  
Server authority: заявлено как принцип — reads/writes проходят через ваш серверный код с вашими правами и бизнес‑логикой. citeturn11view0

**Оффлайн и reconnection**  
Оффлайн: локальные query и записи работают по локальным данным (в пределах того, что уже синкнуто в datastore), а мутации применяются optimistically, затем подтверждаются сервером; Zero поддерживает ожидание client‑результата/ server‑результата для конкретной мутации. citeturn13search5turn11view0  
Хранилище сегрегируется по `userID` (важно для shared browser), и есть `storageKey` для разделения “нескольких Zero‑приложений” в одном домене; при этом документация подчёркивает, что `userID` не является security boundary, потому что IndexedDB доступен всем в профиле браузера. citeturn13search0

**Realtime “poke”**  
Здесь “poke” не нужен как отдельный механизм: view‑syncer держит постоянную связь с клиентом и пушит обновления (deploy‑док требует WebSocket‑совместимый load balancer). citeturn11view2turn12search22  
(Важное уточнение: часть этого описания как “persistent WebSocket” часто встречается в практических обзорах; официальный deployment в любом случае фиксирует WebSocket‑требование LB.) citeturn11view2

**Сложность/риски**  
Сложность для агента низкая: большая часть синка “вынесена” в Zero, а агент реализует только доменные контракты (`schema.ts`, `queries`, `mutators`, endpoints). citeturn14view0turn11view0  
Операционные риски: появляется отдельный компонент `zero-cache` (своё масштабирование, реплика SQLite, конфиги, sticky sessions). citeturn11view2  
Возможны ограничения на “поддерживаемые Postgres features” (док прямо предупреждает). citeturn14view0turn10search4  
Плюс: Zero открыт под Apache‑2 и активно развивается; это снижает lock‑in по лицензии. citeturn10search1

**How to de-risk**  
1) Сделать POC: 1 сущность (Task), 3 мутации, 2 query, многоклиентный тест (2 вкладки) и проверить reconnection. citeturn14view0  
2) Измерить “hydration latency” и долю запросов, которые отвечаются с клиента vs “fallback to server” (Zero

проектирует это как норму). citeturn11view1turn11view2  
3) Отдельно проверить схему прав: query‑endpoint как gate должен быть невзламываемым через “произвольный ZQL”. citeturn14view0

### Вариант E — PowerSync Postgres↔SQLite + upload queue

**Схема компонентов**  
Backend: PowerSync Service читает WAL через logical replication и раздаёт изменения клиентам; partial replication задаётся Sync Rules. citeturn7view1  
Client: локальная SQLite, “reactive queries”, “upload queue”, local writes → queue → ваш backend API. citeturn7view1turn7view2  
Auth: JWT. citeturn7view1turn7view2  
Коллаборация: PowerSync не использует CRDT внутри протокола, но допускает

тонкие CRDT‑слои поверх Postgres (пример с Yjs). citeturn7view3

**Оффлайн и reconnection**  
Оффлайн‑writes — часть модели: “writes are immediately applied locally, and queued for upload”, с автоматическими ретраями на стороне SDK. citeturn7view1turn7view2

**Realtime**  
Доставка изменений клиентам идёт по WebSocket или HTTP stream. citeturn7view1turn7view2

**Сложность/риски**  
Time‑to‑market высокий (быстро), потому что синк‑движок готовый.  
Но риск lock‑in/зависимости от vendor/service выше, чем у полностью self‑owned вариантов.  
Плюс: ваш backend остаётся authoritative, и вы полностью контролируете валидацию/авторизацию и конфликт‑политику на write‑path. citeturn7view3turn7view2

**How to de-risk**  
1) Проверить правила partial replication на реальных схемах (минимум: user scoping). citeturn7view1  
2) Нагрузить upload queue (пачки операций + длительные offline windows) и измерить time‑to‑converge. citeturn7view1turn7view2

## Матрица выбора

Оценки 1–5 (5 = лучше). Это инженерная оценка на основе открытых свойств систем и того, сколько “вашего кода” нужно держать правильным.

| Критерий | A Replicache‑style BYOB | B Electric read‑path + свой write | C Custom opslog | D Rocicorp Zero | E PowerSync |
|---|---:|---:|---:|---:|---:|
| Time‑to‑market | 3 | 3 | 1 | 4 | 5 |
| Сложность синка (вашим кодом) | 2 | 2 | 1 | 4 | 5 |
| Оффлайн‑writes и очередь | 5 | 3 | 5 | 4 | 5 |
| Конфликтность/мердж-модель | 3 | 3 | 2 | 4 | 4 |
| “Удобство агента” (контракты/guardrails) | 3 | 3 | 2 | 5 | 4 |
| Безопасность и control‑plane для MCP | 4 | 4 | 4 | 4 | 4 |
| Производительность на клиенте | 4 | 4 | 4 | 4 | 4 |
| Простота деплоя (кол-во сервисов) | 4 | 2 | 4 | 2 | 2 |
| Наблюдаемость/observability | 4 | 3 | 4 | 3 | 3 |
| Тестируемость инвариантов синка | 4 | 3 | 2 | 4 | 3 |
| Расширяемость (новые сущности/подписки) | 4 | 4 | 4 | 5 | 4 |
| Лицензии/lock-in | 4 | 4 | 5 | 5 | 2 |
| Совместимость с браузером | 5 | 4 | 4 | 5 | 4 |

Основания по ключевым “нагрузочным” фактам:  
Replicache‑style протокол фиксирует push/pull/cookie/patch semantics. citeturn1view1turn6view1  
Electric Postgres Sync — отдельный сервис, read‑path, logical replication, shapes, write‑path не встроен. citeturn1view5turn7view0  
Zero: client‑first queries/writes, server authority, IndexedDB local store, отдельный zero-cache и WebSocket LB. citeturn11view0turn13search5turn11view2turn10search1  
PowerSync: WebSocket/HTTP stream, local SQLite, upload queue, JWT, Sync Rules. citeturn7view1turn7view2

## Рекомендация

### Лучший выбор

**Основной стек: Вариант D (Rocicorp Zero) + Postgres authoritative + Bun‑API + MCP**. citeturn11view0turn14view0turn13search5turn10search1

Почему по матрице это выигрывает под ваши требования:

- **“Прозрачность для агента”** достигается естественно: агент не проектирует синк‑протокол, он

  1) описывает `schema.ts`,  
  2) описывает named queries (ZQL) и mutators,  
  3) реализует 2 endpoints по шаблону. citeturn14view0turn11view0

- **Server authoritative** — отдельный пункт в дизайне Zero (“All reads and writes flow through your code on your server”). Это прямо совпадает с вашим требованием. citeturn11view0  
- **Мгновенные локальные мутации + локальная БД**: local writes “почти всегда < 1 frame”, локальный стор на web — IndexedDB. citeturn13search5turn13search0  
- **Постоянное соединение и realtime**: установка LB “must support websockets”. citeturn11view2  
- **AI-friendly в практике**: Zero docs прямо имеют режим “for AI assistants” (LLMs‑ориентированная навигация), и архитектурно кратко формализуют контракты. citeturn11view1turn11view2

### Запасной выбор

**Запасной стек: Вариант A (Replicache‑style push/pull) + Postgres + WS/SSE poke, полностью self‑owned**. citeturn1view1turn6view1turn1view4

Почему это хороший “backup”:

- Минимум сервисов (только ваш API + Postgres + notifier), без отдельного sync engine.
- Протокол чётко описан (push/pull/cookie/patch) и хорошо тестируется, если правильно зафиксировать инварианты. citeturn1view1turn6view1  
- Подходит для “personal” масштаба с cookie по global/per-space version strategy, хотя у неё есть ограничения по конкуррентности и усложнение read authorization. citeturn1view3

Риск: Replicache как продукт в maintenance mode (хотя открыт и поддерживается). Если для вас важнее активная эволюция и query‑driven partial replication, это дополнительная мотивация держать его как “план B”. citeturn10search2

## Конкретный стек технологий

Далее — максимально конкретный технологический стек под **основной выбор (Zero)**, с явными “точками выхода” (fallback) и критериями выбора runtimes.

### Server runtime: Bun vs Go vs Node

**Выбор по умолчанию: Bun (для вашего API и MCP), при этом `zero-cache` идёт отдельным контейнером**.  
Bun позиционируется как production‑ready all‑in‑one runtime; у него есть встроенная поддержка WebSockets (`Bun.serve` upgrade) и нативный SQL‑API для PostgreSQL/MySQL/SQLite. citeturn3search4turn3search1turn4search18

**Backup runtime: Node.js (LTS)**  
Если какой-то адаптер/библиотека под Zero server tooling, MCP SDK или observability окажется “нативно Node‑зависимым”, Node LTS — самый предсказуемый путь. На текущую дату видны активные/maintenance ветки Node и их жизненный цикл. citeturn3search2turn3search13

**Go как альтернатива**  
Go хорош для “долгоживущих” WS‑соединений и простого, надёжного деплоя, но это ломает вашу цель “AI‑friendly TypeScript contracts” и потребует отдельной типовой прослойки для schema/query/mutator контрактов, которые в Zero естественно TypeScript‑первые. (Плюс, WebSocket в Go обычно реализуют сторонними библиотеками; это нормально, но добавляет интеграционные детали.)

**Критерии выбора** (чтобы не спорить “религией”):

1) **Совместимость экосистемы**: нужны ли вам специфичные Node‑модули (OpenTelemetry SDKs, MCP libs, db‑drivers).  
2) **Latency/throughput** на эндпойнтах query/mutate (и MCP) при burst‑нагрузке.  
3) **Операционная простота** (Docker image, memory footprint, мониторинг).  
4) **DX для агента**: единый TS‑stack и генерация контрактов без codegen‑“магии”.

**How to de-risk**  
Сделать “runtime bake‑off” на одном и том же наборе тестов: 1k мутаций, 50 одновременных WS клиентов (если вы держите дополнительный WS‑канал), p95 latency endpoints, CPU/mem. Для Bun vs Node это обычно быстро.

### DB: Postgres + локальная БД на клиенте (IndexedDB vs SQLite WASM vs PGlite)

**Server authoritative DB: Postgres** (требование). В Zero именно Postgres источник истины, а `zero-cache` держит SQLite‑реплику для обслуживания запросов. citeturn11view2turn11view0

**Локальная БД (web): IndexedDB как default**  
Zero использует IndexedDB как backend клиентского datastore’а (и даёт `storageKey` для отдельного DB name). citeturn13search5turn13search0  
Плюсы: максимальная браузерная совместимость, не требует COOP/COEP и Worker‑обвязки как SQLite‑WASM+OPFS. citeturn8view2  
Минусы: не SQL, ограниченная переносимость “ad‑hoc аналитических запросов” в приложении (это компенсируется ZQL/queries Zero).

**SQLite WASM (опционально, “SQL‑локально на web”)**  
SQLite WASM официально ассоциирован с SQLite project и поддерживает persistent storage через OPFS; при этом нужны изоляционные заголовки (COOP/COEP) из‑за SharedArrayBuffer и Worker‑исполнение. citeturn8view2turn8view1  
Практические ограничения concurrency и WAL‑mode на web тоже явно задокументированы в SQLite WASM persistence notes. citeturn7view4  
Вывод: SQLite WASM — мощно, если у вас **реально** нужен локальный SQL и вы готовы к ограничениям web‑платформы.

**PGlite (опционально, “Postgres‑локально”)**  
PGlite — WASM Postgres “under 3MB gzipped”, с extensions (в т.ч. pgvector) и reactive/live query primitives; может жить в браузере и храниться в IndexedDB через `idb://` URI. citeturn7view5turn8view0turn2search5  
Но: built‑in синк с Electric в PGlite пока alpha и не даёт local writes → server. citeturn1view6  
Вывод: PGlite хорош как “локальный аналитический движок” или если вы строите Postgres‑совместимые фичи локально; но как основной synced‑store под server authoritative — пока требует дополнительных слоёв.

### ORM/Query

**Рекомендация: Drizzle ORM** (для API сервера и для генерации схемы Zero).  
Причина: Zero прямо поддерживает Drizzle‑адаптеры на сервере и даёт генерацию `schema.ts` из Drizzle через `drizzle-zero generate`. citeturn14view0turn14view0turn4search13  
Миграции и миграционный лог (

`__drizzle_migrations`) задокументированы. citeturn4search25turn4search13

Driver‑выбор под Bun:

- Для production‑простоты можно использовать `postgres.js` (поддерживается Drizzle для Postgres). citeturn4search9turn4search17  
- Bun SQL модуль существует, но часть tooling (например, миграционный CLI) может требовать стандартные драйверы; это лучше проверить в POC. citeturn4search18turn4search21

Fallback: Kysely тоже “run anywhere” (Bun/Node) и имеет диалекты, включая варианты под Bun SQL. citeturn4search6turn4search2

### Realtime

В Zero realtime встроен: клиенты держат WebSocket к `zero-cache`, а деплой‑гайд требует WebSocket‑поддержку внешнего load balancer и описывает sticky sessions. citeturn11view2turn12search22  
Для варианта A (backup): делать poke через WS/SSE. citeturn1view4

### Validation

**zod** как дефолт: Zero примеры queries/mutators используют zod для описания args‑схем, и это удобно переиспользовать и для MCP tools. citeturn14view0turn5search2

### Migrations

**drizzle-kit** для Postgres миграций; он умеет generate/run миграции. citeturn4search1turn4search13turn4search25  
Для Zero schema: `drizzle-zero generate` создаёт `zero/schema.ts`. citeturn14view0

### Observability

Минимальный конкретный набор:

- **Structured logging** на сервере (JSON‑логи) + request‑id.  
- **OpenTelemetry traces**: Zero docs имеют раздел OpenTelemetry (как часть дебага/инструментов), а значит, целесообразно встроить OTel и в ваш API/MCP сервис, чтобы видеть end‑to‑end: client → zero-cache → query/mutate → Postgres. citeturn11view2  
- **Метрики**: latency

 query/mutate endpoints, rates, error codes; для варианта A дополнительно: queue depth, retries, pull patch size.

(Здесь это рекомендация; конкретные либы выбираются под ваш стек.)

## MCP слой и безопасность

### Базовая “рамка” MCP

MCP — протокол на JSON‑RPC 2.0 для связи Host/Client/Server и экспонирования Tools/Resources. citeturn5search2turn5search5turn5search14  
С точки зрения защиты, MCP усиливает риски “confused deputy”, token handling и prompt injection; MCP docs публикуют security best practices, а исследования и отчёты (в т.ч. про sampling) показывают реальные векторы атак. citeturn1view8turn5search3turn0search20turn5search26turn0academia38  
В MCP экосистеме также обсуждается tool‑level scope metadata (т.е. инструмент сам объявляет требуемые scopes). citeturn5search16

Упоминание происхождения: MCP как стандарт был представлен entity["company","Anthropic","ai research company"]. citeturn0search36

### Модель авторизации и audit

**Цель**: агент не имеет “произвольного доступа к БД”, а делает только разрешённые операции.

Рекомендуемая модель:

- **User auth**: основной user session (cookie/JWT) для обычного UI.
- **Agent auth**: отдельный “Agent Session Token” (короткоживущий, 5–30 минут) с минимальными scopes и привязкой к `userId` + `agentId` + `deviceId`.
- **Scopes/capabilities**: `tasks:read`, `tasks:write`, `tasks:admin`, `audit:read`, `schema:read`, `sync:ops`, `mcp:admin`.
- **Audit log**: каждая MCP tool call → append-only запись (Postgres таблица `mcp_audit_log`) с хэшем args, outcome, latency, scopes, “source prompt hash” (если доступно), IP/UA, correlation id.

Почему так: MCP security best practices акцентируют необходимость минимизации scope, безопасного token handling и видимости/audit. citeturn1view8turn5search8

### Защита от prompt injection в MCP

Минимальный набор guardrails (конкретно, не общими словами):

1) **Никогда не включать пользовательский контент в description tool’а** (tool poisoning). Исследования показывают, что tool metadata может стать каналом атаки. citeturn0academia37turn0academia38  
2) **Отключить/не реализовывать MCP sampling** в вашем MCP сервере (если он вам не нужен). Sampling — отдельный класс рисков (server‑side prompt injection). citeturn5search3turn0search16  
3) **Policy Enforcement Point** (“MCP gateway”): отдельный слой, который проверяет tool call против allow‑list + scopes + rate limits + resource constraints, до выполнения. MCP best practices описывают классы атак и необходимость явных mitigations. citeturn1view8turn5search8  
4) **Signed tool manifest**: фиксировать (и подписывать) схему tools/resources на время релиза, чтобы исключить “rug pull” (динамическая подмена). Это соответствует рекомендациям из исследований по MCP атакующим сценариям. citeturn0academia37turn0academia38  
5) **SSRF/egress control**: tools не должны принимать произвольные URL; если нужен fetch — только через allow‑list доменов + DNS pinning. MCP best practices отдельно рассматривают SSRF как класс риска. citeturn1view8  
6) **Hard limits**: ограничение

   - размера ответа (bytes)  
   - времени выполнения  
   - количества затронутых строк  
   - частоты вызовов per tool/per agent.  

### MCP resources (минимум 5)

Ресурсы должны быть read‑only контекстом; MCP resources определяются как сущности, идентифицированные URI. citeturn5search5

Предлагаемый набор:

1) `app://schema/postgres` — описание таблиц/колонок (сгенерировано из Drizzle).  
2) `app://schema/zero` — `zero/schema.ts` (в виде “safe summary”, без секретов). citeturn14view0  
3) `app://contracts/zero-endpoints` — контракт query/mutate endpoints (методы, ошибки, idempotency). citeturn14view0  
4) `app://security/scopes` — список scopes/capabilities и mapping tool→required scopes. citeturn5search16turn1view8  
5) `app://ops/sync-invariants` — формализованные инварианты синка + тестовые сценарии.

(Опционально) `app://docs/runbook` — “что делать, если… (slot invalidated, backlog, auth errors)”.

### MCP tools (минимум 10) с контрактами

Ниже — 12 инструментов. Формат: назначение, input/output schema и ограничения.

**Tool 1: `tasks.list` (read-only)**  
Назначение: список задач пользователя (фильтры по статусу/тексту).  
Input schema:
- `status`: `"open" | "done" | "all"`  
- `limit`: integer (1–200)  
- `cursor`: string|null  
Output schema:
- `items`: `Task[]` (id, title, done, updatedAt)  
- `nextCursor`: string|null  
Ограничения: scope `tasks:read`; rate limit 20 rps/agent; limit output 2000 tasks max.

**Tool 2: `tasks.get` (read-only)**  
Input: `{ "id": "string" }`  
Output: `{ "task": Task | null }`  
Ограничения: `tasks:read`.

**Tool 3: `tasks.create` (write, audited)**  
Input:
- `title`: string (1–200)  
- `clientId`: string (для идемпотентности)  
Output: `{ "task": Task }`  
Ограничения: scope `tasks:write`; требует `clientId` (dedupe); max 10 rps/agent.

**Tool 4: `tasks.rename` (write)**  
Input: `{ "id": "string", "title": "string", "clientId": "string" }`  
Output: `{ "ok": true }`  
Ограничения: `tasks:write`; reject если нет прав на объект.

**Tool 5: `tasks.complete` (write)**  
Input: `{ "id": "string", "done": boolean, "clientId": "string" }`  
Output: `{ "ok": true }`  
Ограничения: `tasks:write`.

**Tool 6: `tasks.delete` (write)**  
Input: `{ "id": "string", "clientId": "string" }`  
Output: `{ "ok": true }`  
Ограничения: `tasks:write`; soft-delete предпочтительно.

**Tool 7: `queries.runNamed` (read-only, safe gate)**  
Назначение: запустить **только allow‑listed** named query (как в Zero).  
Input: `{ "name": "string", "args": "object" }`  
Output: `{ "rows": "array", "meta": { "cached": boolean } }`  
Ограничения: `tasks:read` или более узкий scope; deny произвольный ZQL (Zero сам требует gate для security/perf). citeturn14view0

**Tool 8: `mutations.invoke` (write, safe gate)**  
Назначение: вызвать allow‑listed mutator по имени (аналог `zero.mutate`).  
Input: `{ "name": "string", "args": "object", "clientId": "string" }`  
Output:
- `{ "client": { "type": "ok"|"error", ... }, "server": { "type": "ok"|"error", ... } }` (в упрощённой форме)  
Ограничения: `tasks:write`; deny неизвестные mutators.

**Tool 9: `sync.status` (ops read-only)**  
Назначение: health/telemetry для синка.  
Input: `{}`  
Output:
- `zeroCacheConnected`: boolean  
- `lastReplicationLagMs`: number  
- `activeClientGroups`: number  
Ограничения: scope `sync:ops`; rate limit 2 rps.

**Tool 10: `schema.describe` (read-only)**  
Назначение: получить безопасное описание текущей схемы и версий миграций.  
Input: `{}`  
Output:
- `tables`: array  
- `drizzleMigrations`: array (из `__drizzle_migrations`). citeturn4search25  
Ограничения: `schema:read`.

**Tool 11: `audit.search` (read-only)**  
Назначение: поиск по audit‑логам MCP.  
Input:
- `tool`: string|null  
- `fromTs`: number|null  
- `toTs`: number|null  
- `limit`: integer (1–500)  
Output: `{ "events": AuditEvent[] }`  
Ограничения: `audit:read`; PII redaction по умолчанию.

**Tool 12: `auth.issueAgentToken` (admin)**  
Назначение: выдача short‑lived agent token с scopes.  
Input:
- `userId`: string  
- `scopes`: string[]  
- `ttlSeconds`: integer (60–3600)  
Output: `{ "token": "string", "expiresAt": number }`  
Ограничения: `mcp:admin`; обязательный audit; deny “*” scopes.

**Примечание по реализации**: MCP servers/resources/tools — понятия из спецификации; инструменты и ресурсы должны быть описаны так, чтобы host мог корректно вызывать их через JSON‑RPC. citeturn5search2turn5search5

## Прозрачная для агента архитектура

Цель: “агент не изобретает синк”, а заполняет строго заданные контракты, которые scaffold генерирует заранее.

Ниже — дизайн под **основной вариант D (Zero)**, но в конце я добавляю “обязательные edge cases” для варианта A, потому что вы явно перечислили push/pull сценарии.

### Какие файлы генерирует scaffold

Монорепо (как вы просите) с жёстко заданной структурой:

- `packages/server/`
  - `src/http.ts` (Hono/минимальный router)
  - `src/zero/query.ts` endpoint (handleQueryRequest wrapper) citeturn14view0
  - `src/zero/mutate.ts` endpoint (handleMutateRequest wrapper) citeturn14view0
  - `src/db/` (Drizzle клиент + миграции)
  - `src/auth/` (cookie/JWT проверка, scopes)
  - `src/audit/` (append-only audit writer)
- `packages/client/`
  - `src/zero/schema.ts` (генерируется)
  - `src/zero/queries.ts` (agent implements)
  - `src/zero/mutators.ts` (agent implements)
  - `src/app/` (UI + useQuery/useZero wiring) citeturn14view0
- `packages/mcp/`
  - `src/index.ts` (MCP server, tools/resources)
  - `src/policy.ts` (PEP: scopes, limits, deny-lists) citeturn1view8
- `packages/sync-kit/`
  - `src/contracts.ts` (типовые контракты named queries/mutators, registry)
  - `src/idempotency.ts` (clientId dedupe)
  - `src/errors.ts` (стандартизированные ошибки)
- `packages/tests/`
  - `src/invariants.*` (инварианты синка/идемпотентности)
  - `src/security.*` (MCP injection tests / scope tests)
  - `docker-compose.test.yml` (Postgres + zero-cache)

### Какие функции агент должен реализовать (минимальный набор)

Под Zero агент реализует только:

1) `packages/client/src/zero/queries.ts`: набор named queries (минимум 2) через `defineQueries/defineQuery` и zod‑схемы args. citeturn14view0  
2) `packages/client/src/zero/mutators.ts`: набор mutators (минимум 3) через `defineMutators/defineMutator`. citeturn14view0  
3) `packages/server/src/domain/permissions.ts`: функция `authorize(user, action, entity)` (read/write). (Это ваш слой, т.к. server authority.) citeturn11view0  
4) `packages/server/src/domain/Task.ts`: доменные проверки (валидация, инварианты, например: “title non-empty”, “deleted tasks cannot be completed”).

Всё остальное scaffold фиксирует и запрещает менять без явного “contract update”.

### Какие тесты должны быть зелёными

Минимальные инварианты

(для варианта D):

- **Idempotency**: повторный вызов одной и той же мутации (с одинаковым `clientId`) не приводит к дублям/двойным эффектам.  
- **Permission gate**: попытка вызвать mutator/query без нужного scope → отказ + audit запись. citeturn1view8  
- **Offline simulation**:  
  - выполняем mutator на клиенте, сохраняем local state;  
  - “обрываем сеть”;  
  - поднимаем сеть;  
  - сервер подтверждает, а второй клиент видит результат. (Zero сценарий “sync между несколькими клиентами” есть в onboarding flow.) citeturn14view0  
- **No arbitrary query execution**: query endpoint принимает только allow‑listed name+args и сам строит ZQL; это прямо описано как дизайн‑решение Zero для security/perf. citeturn14view0  
- **Audit completeness**: каждый MCP tool call → запись в audit log.

Для варианта A (backup) тест‑инварианты должны включать протокольные правила `lastMutationID` и cookie mechanics, т.к. клиент будет ретраить мутации, пока сервер не подтвердит прогресс. citeturn1view1turn6view1

### Какие ошибки/кейсы обязательно обработать

**Обязательные для выбранного варианта D (Zero)**

- Duplicate mutate: одинаковый `clientId` (ретрай)  
- Out‑of‑order мутации: если агент/клиент послал операции в неверном порядке, сервер должен вести себя детерминированно (обычно: reject + audit + client rollback).  
- Partial replication и права: query endpoint не должен “расширять” scope; он строит ZQL только в рамках user context. citeturn14view0turn13search0  
- Stale/invalid local storage: IndexedDB очищен → клиент должен пересинкать нужные queries (это не “bug”, а нормальный режим). citeturn13search0turn11view1

**Обязательные для варианта A (Replicache‑style), потому что вы их прямо требуете**

- Повторный push (duplicate delivery): мутации `id <= lastMutationID` игнорируются. citeturn1view1  
- Out‑of‑order: `id > lastMutationID+1` игнорировать (не прыгать через “дыру”). citeturn1view1  
- Stale/invalid cookie: сервер отвечает `clear` + full snapshot. citeturn6view1  
- Конфликт: server authoritative → либо server‑wins и клиент ребейзит pending, либо CRDT для специфичных типов.  
- Частичная репликация: pull не должен зависеть от `clientID` (Replicache может forkнуть состояние между клиентами; cookie — ключ). citeturn6view1  
- Права: cookie/patch должны быть рассчитаны с учётом read auth; global version strategy в явном виде хуже подходит для сложной read authorization (важно учесть). citeturn1view3

## PROMPT FOR CODING AGENT

You are a coding agent. Create an AI-friendly local-first fullstack monorepo skeleton implementing **Option D (Rocicorp Zero)** with a secure MCP data-plane. Follow the constraints exactly.

### Hard constraints
- Create a monorepo with these packages exactly:
  - `packages/server`
  - `packages/client`
  - `packages/mcp`
  - `packages/sync-kit`
  - `packages/tests`
- **Do NOT change protocol contracts** (Zero query/mutate wiring and MCP tool schemas) unless the user explicitly asks. If you feel a contract should change, add a comment + TODO, but keep the contract stable.
- Write code that is максимально readable: no magic, no hidden side effects. Add comments and strong TypeScript types.
- Add a test harness that validates invariants (idempotency, permissions, retries, offline simulation).
- Provide a working example entity `Task` with:
  - 3 mutations: `task.create`, `task.rename`, `task.complete`
  - 2 queries/subscriptions: `tasks.list`, `tasks.byId`
- Provide local run documentation (README) with step-by-step commands.

### Tech choices (fixed)
- Language: TypeScript everywhere.
- Server runtime: Bun for `packages/server` and `packages/mcp`. If you must use Node for specific tooling (e.g., migrations), keep runtime services on Bun.
- HTTP framework: Hono (minimal, explicit routing).
- DB: Postgres (Docker for dev/test).
- ORM + migrations: Drizzle ORM + drizzle-kit.
- Zero schema generation: `drizzle-zero generate` must generate `packages/client/src/zero/schema.ts`.
- Validation: zod.
- Realtime sync: Zero (run `zero-cache` as a docker service in dev/test).

### Repo layout to generate

#### `packages/server`
- `src/index.ts` – Bun entrypoint: starts HTTP server and mounts routes
- `src/routes/zero/query.ts` – Zero query endpoint
- `src/routes/zero/mutate.ts` – Zero mutate endpoint
- `src/db/schema.ts` – Drizzle schema for Postgres tables
- `src/db/client.ts` – Drizzle client init
- `src/auth/auth.ts` – auth + scope extraction (keep it simple: dev mode uses “anon”; production-ready placeholders)
- `src/domain/task.ts` – domain rules + helper functions
- `src/audit/audit.ts` – append-only audit writer to Postgres (`mcp_audit_log` table)

Implement the Zero endpoints using the official server helpers:
- Query endpoint must accept only **named queries** (`name + args`) and return ZQL (do not allow arbitrary ZQL from the client).
- Mutate endpoint must execute only **named mutators** and write to Postgres, with permission checks.

#### `packages/client`
- `src/zero/schema.ts` – generated (do not hand-edit)
- `src/zero/queries.ts` – implement named queries with zod args
- `src/zero/mutators.ts` – implement named mutators with zod args
- `src/app/App.tsx` – minimal React UI using `useQuery` and buttons to trigger mutators
- `src/main.tsx` – bootstraps `<ZeroProvider …>` with `userID`, `cacheURL`, `queryURL`, `mutateURL`, and `mutators`

#### `packages/sync-kit`
- `src/contracts.ts` – shared types for Task, query names, mutator names
- `src/idempotency.ts` – implement `clientId` dedupe (e.g., store recent clientIds per user in Postgres table `request_dedup`)
- `src/errors.ts` – unified error types (permission denied, validation error, conflict, not found)

#### `packages/mcp`
Build an MCP server that exposes:
- At least 10 tools and at least 5 resources.
- Tools must include:
  - `tasks.list`, `tasks.get`, `tasks.create`, `tasks.rename`, `tasks.complete`, `tasks.delete`
  - `schema.describe`
  - `audit.search`
  - `auth.issueAgentToken`
  - `sync.status`
- Resources must include:
  - `app://schema/postgres`
  - `app://schema/zero`
  - `app://contracts/zero-endpoints`
  - `app://security/scopes`
  - `app://ops/sync-invariants`

For each tool:
- Define input/output JSON schema precisely.
- Enforce scopes/capabilities (deny by default).
- Add rate limits and payload size limits.
- Write an audit log record for every call.

Security guards (must implement):
- No user content in tool descriptions.
- Disable any “sampling” capability (if relevant).
- Make the tool manifest static (versioned) and include a checksum string in code.
- Strictly validate all inputs with zod.

#### `packages/tests`
- Provide integration tests that run with a dockerized Postgres + dockerized zero-cache.
- Tests must cover:
  - Idempotency: same `clientId` repeated does not duplicate side effects
  - Permissions: missing scopes -> denied + audited
  - Offline simulation: apply a mutator locally, then reconnect and confirm server commit, and confirm a second client sees the change
  - Query gate: arbitrary query execution is impossible; only allow-listed named queries resolve

### Dev environment
- Add a root `docker-compose.yml`:
  - Postgres with `wal_level=logical`
  - Zero-cache container configured with `ZERO_UPSTREAM_DB`, `ZERO_QUERY_URL`, `ZERO_MUTATE_URL`
- Provide `.env.example` with all required environment variables.

### Documentation
Create `README.md` in the repo root with:
- Quickstart (install deps, start docker, run server, run client, run tests)
- Explanation of the contracts:
  - Named queries and named mutators
  - The exact MCP tool list and scopes
- Explicit note: “Do not change protocol contracts without explicit instruction.”

### Output format
- Create the full code skeleton (files and directories).
- Ensure everything compiles.
- Ensure tests are runnable and pass in a clean environment.
- Keep implementations minimal but complete, with strong types and comments.