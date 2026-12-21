# Архитектура и структура данных

Прототип: FastAPI + SQLite, ручной ввод, FIFO, отчёт. Интеграции, сырой слой и новые модули ниже описаны как целевое решение, в прототипе их нет. Схема прототипа лежит в [app/schema.sql](../app/schema.sql), правила расчёта в [design.md](design.md), контракт API в [api.md](api.md).

## 1. Схема архитектуры

Сплошная зелёная рамка: есть в прототипе. Пунктирная серая: целевое состояние.

```mermaid
flowchart TB
    subgraph SRC["Источники"]
        OZ["Ozon Seller API"]
        WB["Wildberries API"]
        MAN["Ручной ввод"]
    end
    subgraph IN["Загрузка"]
        CO["Коннектор Ozon"]
        CW["Коннектор WB"]
        RAW[("Сырой слой: raw_event, sync_run")]
        NORM["Нормализация и upsert"]
    end
    subgraph CORE["Ядро"]
        CAT[("Каталог: product, marketplace, marketplace_product")]
        PUR[("Закупки: purchase")]
        SAL[("Продажи: sale")]
        EXP[("Расходы продажи: expense")]
        RET[("Возвраты: sale_return, пока только таблица")]
        GEN[("Общие расходы: general_expense")]
        FIFO["FIFO: fifo_allocation"]
    end
    subgraph REP["Отчётность"]
        SP["View sale_profit"]
        PP["View period_result"]
        API["API /api/report"]
    end
    subgraph USE["Потребители"]
        UI["Веб-интерфейс"]
        MOD["Новые модули: пополнение, склад"]
        AI["ИИ-ассистенты, только чтение"]
    end

    OZ -.-> CO -.-> RAW
    WB -.-> CW -.-> RAW
    RAW -.-> NORM
    NORM -.-> SAL
    NORM -.-> EXP
    NORM -.-> RET
    NORM -.-> GEN
    MAN --> PUR
    MAN --> SAL
    SAL --> EXP
    CAT --> PUR & SAL
    PUR --> FIFO
    SAL --> FIFO
    RET -.-> FIFO
    FIFO --> SP
    SAL --> SP
    EXP --> SP
    SP --> API --> UI
    SP -.-> PP
    GEN -.-> PP
    PP -.-> API
    API -.-> MOD
    API -.-> AI

    classDef done fill:#e6f4ea,stroke:#1e7e34,stroke-width:2px,color:#111
    classDef target fill:#f3f3f3,stroke:#888,stroke-dasharray:5 4,color:#333
    class MAN,CAT,PUR,SAL,EXP,RET,FIFO,SP,API,UI done
    class OZ,WB,CO,CW,RAW,NORM,GEN,PP,MOD,AI target
```

Площадки не пишут в ядро напрямую: формат Ozon или WB заканчивается на слое нормализации, дальше все работают с одинаковыми продажами и расходами. Товар нормализация находит через `marketplace_product`; незнакомый идентификатор не создаёт товар автоматически, а попадает в список на сопоставление.

## 2. Структура БД

### Сейчас в прототипе

```mermaid
erDiagram
    product ||--o{ marketplace_product : "has external ids"
    marketplace ||--o{ marketplace_product : "defines"
    product ||--o{ purchase : "is bought in"
    product ||--o{ sale : "is sold in"
    marketplace ||--o{ sale : "hosts"
    sale ||--o{ expense : "has"
    sale ||--o{ sale_return : "may have"
    sale ||--o{ fifo_allocation : "consumes"
    purchase ||--o{ fifo_allocation : "is consumed by"

    product {
        INTEGER id PK
        TEXT name UK
    }
    marketplace {
        INTEGER id PK
        TEXT code UK
        TEXT name
    }
    marketplace_product {
        INTEGER marketplace_id PK, FK
        TEXT external_id PK
        INTEGER product_id FK
    }
    purchase {
        INTEGER id PK
        TEXT purchase_date
        INTEGER product_id FK
        INTEGER qty "> 0"
        INTEGER unit_cost "kopecks, >= 0"
    }
    sale {
        INTEGER id PK
        TEXT sale_date
        INTEGER marketplace_id FK "UNIQUE with external_id"
        INTEGER product_id FK
        INTEGER qty "> 0"
        INTEGER unit_price "kopecks, >= 0"
        TEXT external_id "nullable"
    }
    expense {
        INTEGER id PK
        INTEGER sale_id FK "UNIQUE with kind"
        TEXT kind "commission, logistics, ads"
        INTEGER amount "kopecks, >= 0"
    }
    sale_return {
        INTEGER id PK
        INTEGER sale_id FK
        TEXT return_date
        INTEGER qty "> 0"
        INTEGER refund_amount "kopecks, >= 0"
        INTEGER restocked "0 or 1"
        TEXT external_id "nullable"
    }
    fifo_allocation {
        INTEGER sale_id PK, FK
        INTEGER purchase_id PK, FK
        INTEGER qty "> 0"
    }
```

`fifo_allocation` отвечает на вопрос «из каких партий продан товар». Это производные данные: их можно удалить и собрать заново из `purchase` и `sale`. `sale_return` в расчётах прототипа не участвует.

### Целевые дополнения

```mermaid
erDiagram
    marketplace ||--o{ sync_run : "is loaded by"
    sync_run ||--o{ raw_event : "fetched"
    marketplace ||--o{ raw_event : "is source of"
    marketplace |o--o{ warehouse : "may own"
    marketplace |o--o{ general_expense : "charges"
    product |o--o{ general_expense : "may relate to"
    closed_period ||--o{ period_adjustment : "is corrected by"
    product ||--o{ stock_movement : "moves"
    warehouse ||--o{ stock_movement : "stores"
```

SQL для PostgreSQL, на который система переходит вместе с интеграциями:

```sql
-- One loading attempt of one resource for one date window.
CREATE TABLE sync_run (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    marketplace_id BIGINT NOT NULL REFERENCES marketplace(id),
    resource       TEXT   NOT NULL,             -- 'postings', 'accruals', 'returns'
    window_from    DATE   NOT NULL,
    window_to      DATE   NOT NULL,
    status         TEXT   NOT NULL CHECK (status IN ('running', 'ok', 'mismatch', 'failed')),
    rows_received  INTEGER NOT NULL DEFAULT 0,
    source_total   BIGINT,                      -- control total from the marketplace, kopecks
    loaded_total   BIGINT,                      -- the same total from our tables
    error          TEXT,
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at    TIMESTAMPTZ
);

-- Untouched source objects. A changed object is a new row, so its history is kept.
CREATE TABLE raw_event (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sync_run_id    BIGINT NOT NULL REFERENCES sync_run(id),
    marketplace_id BIGINT NOT NULL REFERENCES marketplace(id),
    resource       TEXT   NOT NULL,
    external_id    TEXT   NOT NULL,
    payload        JSONB  NOT NULL,
    payload_hash   TEXT   NOT NULL,
    last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),  -- the latest one is the current version
    processed_at   TIMESTAMPTZ,
    error          TEXT,
    UNIQUE (marketplace_id, resource, external_id, payload_hash)
);

-- Storage, fines, general advertising: expenses that do not belong to one sale.
CREATE TABLE general_expense (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    expense_date   DATE   NOT NULL,
    marketplace_id BIGINT REFERENCES marketplace(id),
    product_id     BIGINT REFERENCES product(id),
    kind           TEXT   NOT NULL,
    amount         BIGINT NOT NULL,             -- negative means a reversal
    external_id    TEXT,
    UNIQUE (marketplace_id, external_id),
    CHECK (external_id IS NULL OR marketplace_id IS NOT NULL)
);

-- Published monthly totals. Late changes become adjustments in an open month.
CREATE TABLE closed_period (
    period_month DATE PRIMARY KEY CHECK (EXTRACT(DAY FROM period_month) = 1),
    revenue      BIGINT NOT NULL,
    cogs         BIGINT NOT NULL,
    expenses     BIGINT NOT NULL,
    profit       BIGINT NOT NULL,
    closed_by    TEXT   NOT NULL,
    closed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE period_adjustment (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_month  DATE   NOT NULL REFERENCES closed_period(period_month),
    booked_date   DATE   NOT NULL,
    profit_change BIGINT NOT NULL,
    reason        TEXT   NOT NULL
);

-- Added together with the warehouse module, not before it.
CREATE TABLE warehouse (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name           TEXT   NOT NULL UNIQUE,
    marketplace_id BIGINT REFERENCES marketplace(id)    -- NULL for own warehouses
);

CREATE TABLE stock_movement (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    moved_at     TIMESTAMPTZ NOT NULL,
    product_id   BIGINT  NOT NULL REFERENCES product(id),
    warehouse_id BIGINT  NOT NULL REFERENCES warehouse(id),
    qty          INTEGER NOT NULL CHECK (qty <> 0),     -- signed; a transfer is two rows
    kind         TEXT    NOT NULL CHECK (kind IN
                 ('receipt', 'transfer', 'sale', 'return', 'write_off', 'stocktake'))
);

-- Reversals can make an expense negative; one operation id must not create two returns.
ALTER TABLE expense DROP CONSTRAINT expense_amount_check;
ALTER TABLE sale_return ADD CONSTRAINT sale_return_external UNIQUE (sale_id, external_id);

-- sale_profit stays unchanged; the company result is built on top of it.
CREATE VIEW period_result AS
SELECT month, SUM(sales_profit) AS sales_profit, SUM(general_expenses) AS general_expenses,
       SUM(sales_profit) - SUM(general_expenses) AS result
FROM (
    SELECT date_trunc('month', sale_date)::date AS month, profit AS sales_profit, 0 AS general_expenses
    FROM sale_profit
    UNION ALL
    SELECT date_trunc('month', expense_date)::date, 0, amount
    FROM general_expense
) t
GROUP BY month;
```

Партионный учёт веду по компании, а не по складам: перемещение товара на склад площадки не меняет его себестоимость. Поэтому складские движения не участвуют в FIFO и могут появиться позже.

## 3. Как связаны поступления, товары, продажи и финансы

- Внутренний `product.id` один на всю компанию. Идентификаторы площадок сводятся к нему через `marketplace_product`.
- Поступление (`purchase`) одновременно является партией FIFO.
- Продажа (`sale`) относится к одному товару и одной площадке. Отправление с тремя товарами превращается в три продажи.
- Расходы (`expense`) привязаны к продаже, себестоимость приходит через `fifo_allocation`, а `sale_profit` собирает всё в одну строку на продажу.

Первая продажа из задания: 05.12, Ozon, товар А, 2 шт. по 1 500 ₽.

| Шаг | Откуда | Расчёт | Сумма |
|---|---|---|---|
| Выручка | `sale` | 2 × 1 500 | 3 000 ₽ |
| Партия 01.12 | `fifo_allocation` → `purchase` | 1 × 800, партия закончилась | 800 ₽ |
| Партия 03.12 | `fifo_allocation` → `purchase` | 1 × 1 000, в партии осталось 2 шт. | 1 000 ₽ |
| Себестоимость | сумма партий | 800 + 1 000 | 1 800 ₽ |
| Расходы | `expense` | 300 + 100 + 150 | 550 ₽ |
| Прибыль | `sale_profit` | 3 000 − 1 800 − 550 | **650 ₽**, маржа 21,7% |

Запрос для детализации этой прибыли до партий:

```sql
SELECT sp.sale_id, sp.revenue, sp.cogs, sp.expenses, sp.profit,
       p.purchase_date, a.qty AS lot_qty, p.unit_cost
FROM sale_profit sp
JOIN fifo_allocation a ON a.sale_id = sp.sale_id
JOIN purchase p ON p.id = a.purchase_id
WHERE sp.sale_id = 1
ORDER BY p.purchase_date, p.id;
```

Он вернёт две строки, по одной на партию. Показатели продажи в них повторяются, поэтому суммировать их по этому запросу нельзя.

## 4. Интеграция с Ozon и Wildberries

Весь раздел описывает целевое решение.

### Поток загрузки

1. **Коннектор.** Для каждой площадки свой класс с общим интерфейсом: `fetch(resource, date_from, date_to)` отдаёт сырые объекты, `normalize(raw)` превращает их в продажи, возвраты и расходы. Номера версий методов живут только в коннекторе.
2. **Сырой слой.** Объект сохраняется в `raw_event` до разбора. Если в разборе ошибка, я исправляю код и повторяю обработку без нового запроса к площадке.
3. **Upsert.** Ключ продажи: `marketplace_id` + `external_id`. Повтор той же операции ничего не меняет, изменившаяся операция обновляет строку.
4. **Скользящее окно.** Каждую ночь перечитываю последние 35 дней, после выхода месячных отчётов весь прошлый месяц. 35 дней это стартовая настройка, её надо уточнить по реальным задержкам правок. Операция, которая исчезла из полностью загруженного окна, убирается из ядра, а её история остаётся в `raw_event`.
5. **Пересчёт FIFO.** Для каждого затронутого товара беру самую раннюю изменённую дату, восстанавливаю остатки партий на неё и заново распределяю продажи после неё. Запись по одному товару блокируется на время пересчёта. Прототип проще: он пересобирает всю историю товара.

```sql
INSERT INTO sale (sale_date, marketplace_id, product_id, qty, unit_price, external_id)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (marketplace_id, external_id) DO UPDATE
SET sale_date = EXCLUDED.sale_date, product_id = EXCLUDED.product_id,
    qty = EXCLUDED.qty, unit_price = EXCLUDED.unit_price
WHERE (sale.sale_date, sale.product_id, sale.qty, sale.unit_price)
      IS DISTINCT FROM (EXCLUDED.sale_date, EXCLUDED.product_id, EXCLUDED.qty, EXCLUDED.unit_price);
```

Перед обновлением нужно прочитать старые дату и товар: если они изменились, пересчёт начинается с более ранней из двух дат и затрагивает оба товара.

**Ключи.** Для Ozon `external_id` продажи собирается как `posting_number:sku`, потому что в отправлении бывает несколько товаров. Для WB это `srid`: в документации он рекомендован для определения заказа, и одна строка равна одной единице товара.

**Продажа без остатка.** Прототип отклоняет такую продажу. С реальной площадкой так нельзя: продажа уже состоялась, а поступление могли не внести. В целевой системе она сохраняется с пометкой «себестоимость не определена» и попадает в список проблем. Сейчас `sale_profit` подставляет 0 вместо отсутствующей себестоимости, поэтому без пометки прибыль оказалась бы завышена.

### Методы и лимиты

По публичным копиям спецификаций от 14 и 19 декабря 2026 года, см. «Источники» ниже. На реальных кабинетах не проверялось.

| Данные | Метод | Ограничения |
|---|---|---|
| Ozon, отправления FBO | `POST /v3/posting/fbo/list` | до 100 строк, `cursor`, период до года |
| Ozon, отправления FBS | `POST /v4/posting/fbs/list` | до 100 строк, `cursor`, период до года |
| Ozon, начисления | `POST /v1/finance/accrual/by-day`, `/postings`, `/types` | `by-day`: один день, `last_id` живёт 15 минут; `postings`: до 200 отправлений |
| Ozon, возвраты | `POST /v1/returns/list` | до 500 строк |
| Ozon, отчёт о реализации | `POST /v1/report/finance/realization/list`, затем `/number/create` и `/v1/report/info` | период списка до 31 дня |
| WB, оперативные заказы и продажи | `GET /api/v1/supplier/orders`, `/sales` | 1 запрос в минуту, около 80 000 строк, хранение 90 дней, данные предварительные |
| WB, детальный отчёт о реализации | `POST /api/finance/v1/sales-reports/detailed` | 1 запрос в минуту, до 100 000 строк, продолжение по `rrdId` |

Общий лимит Ozon: 50 запросов в секунду на один Client ID, если у метода нет своего. Лимиты WB указаны для персонального токена, у базового они строже.

В 2026 году финансовые методы обеих площадок сменились, поэтому старые примеры из интернета не подойдут:

- WB: `GET /api/v5/supplier/reportDetailByPeriod` был назначен к удалению на 15 июля и убран из спецификации.
- Ozon: `/v3/finance/transaction/list` и `/totals` отключались 8 сентября, `/v2/posting/fbo/list` и `/v3/posting/fbs/list` с 31 августа.
- Ozon: `/v2/finance/realization` и `/v1/finance/realization/posting` отключат 17 января 2027 года. Новую интеграцию на них строить нельзя.

Что из этого следует для загрузки:

- В ответе `/v1/finance/accrual/postings` у отдельного начисления нет идентификатора. Сырым объектом считаю всё отправление и заменяю набор его расходов целиком. Так повторная загрузка не удваивает суммы.
- Ozon предупреждает, что состав `by-day` за недавние даты может меняться. Это прямой аргумент за скользящее окно.
- WB называет данные `/supplier/sales` предварительными. Они годятся для утренней картины, а прибыль уточняется по детальному отчёту. В интерфейсе такие продажи нужно помечать как предварительные.

**Ошибки и лимиты.** Один ограничитель частоты на кабинет и метод. При 429 от WB жду столько секунд, сколько указано в `X-Ratelimit-Retry`. При 5xx и таймаутах повторяю с растущей паузой и случайной добавкой. Ошибки 4xx, кроме 429, не повторяю, а сразу сообщаю о них. Незавершённый запуск не считается загруженным периодом.

**Токены.** Хранятся в менеджере секретов, в БД только ссылка на секрет. Выдаю минимальные права на чтение и не пишу токены в логи. По документации ключ Ozon действует 3 месяца, токен WB 180 дней, поэтому нужно напоминание о замене. Дату окончания ключа Ozon отдаёт метод `/v1/roles`. Персональный токен WB нельзя передавать третьим лицам и облачным сервисам.

**Источники.** Официальные страницы [Ozon Seller API](https://docs.ozon.ru/api/seller/) и [WB API](https://dev.wildberries.ru/openapi/api-information) закрыты защитой от автоматического доступа. Факты выше взяты из публичных копий их OpenAPI-спецификаций: [зеркало Ozon от 14.12.2026](https://github.com/vispar-tech/ozon-seller-api-schema/tree/0ec55fa3ea5925e8399d034f580708f991de62e1/schemas), [спецификации WB от 19.12.2026](https://github.com/eslazarev/wildberries-sdk/tree/a6cc33046df1697cc3046d9fd12401b134a52572/specs) и их [история изменений](https://github.com/eslazarev/wildberries-sdk/blob/main/CHANGELOG.md). Перед разработкой их нужно сверить с официальными страницами в браузере и на реальном кабинете.

## 5. Как подключать новые модули

Правила для любого модуля:

1. Свои данные он хранит в своих таблицах и ссылается на `product.id`, `sale.id` и другие ключи ядра.
2. Показатели читает из `sale_profit` или API и не считает прибыль сам.
3. Закупки и продажи меняет только через функции ядра, чтобы пересчитался FIFO.
4. Миграции ядра только добавляют поля и таблицы, пока старый код ими пользуется.

**Пример 1: пополнение запасов.** Модулю нужна одна своя таблица со сроком поставки. Скорость продаж и остаток он берёт из ядра.

```sql
CREATE TABLE reorder_setting (
    product_id     BIGINT PRIMARY KEY REFERENCES product(id),
    lead_time_days INTEGER NOT NULL CHECK (lead_time_days > 0),
    safety_days    INTEGER NOT NULL DEFAULT 7 CHECK (safety_days >= 0)
);

-- Products whose stock will not last until the next delivery.
WITH used AS (
    SELECT purchase_id, SUM(qty) AS qty FROM fifo_allocation GROUP BY purchase_id
), stock AS (
    SELECT p.product_id, SUM(p.qty - COALESCE(u.qty, 0)) AS qty
    FROM purchase p LEFT JOIN used u ON u.purchase_id = p.id
    GROUP BY p.product_id
), speed AS (
    SELECT product_id, SUM(qty) / 28.0 AS per_day
    FROM sale WHERE sale_date > CURRENT_DATE - 28
    GROUP BY product_id
)
SELECT r.product_id, stock.qty, stock.qty / speed.per_day AS days_left
FROM reorder_setting r
JOIN stock ON stock.product_id = r.product_id
JOIN speed ON speed.product_id = r.product_id
WHERE stock.qty / speed.per_day < r.lead_time_days + r.safety_days;
```

**Пример 2: ИИ-ассистент.** Получает отдельного пользователя БД с правом чтения представлений и набор готовых функций вроде «отчёт за период» и «детализация продажи». Числа считает SQL, модель выбирает функцию и объясняет ответ со ссылками на операции. Если позже ассистент начнёт предлагать закупки, они попадают в черновики и проводятся после подтверждения человеком.

В обоих случаях таблицы ядра и формула прибыли не меняются.

## 6. Технические решения

| Решение | Почему | Что отклонил |
|---|---|---|
| Деньги целыми копейками | Суммы сходятся точно, без ошибок округления | `float`: накапливает погрешность |
| FIFO-списания хранятся в таблице | Видно, из какой партии взялась себестоимость, отчёт читает готовые данные | Расчёт при каждом открытии: медленнее, труднее проверить |
| При изменении задним числом списания пересобираются | Вставка в прошлое меняет себестоимость всех следующих продаж. Полная пересборка товара простая и надёжная для прототипа | Править отдельные списания: легко получить расхождение |
| Одно представление `sale_profit` | Формула прибыли в одном месте, все отчёты дают одинаковую цифру | Своя формула в каждом отчёте |
| Расходы суммируются до соединения с партиями | Иначе продажа из двух партий удвоит расходы | Прямой `JOIN` всех таблиц |
| Уникальный ключ операции в БД | Дубль не пройдёт даже при ошибке в коде или двух одновременных загрузках | Проверка только в приложении |
| SQLite сейчас, PostgreSQL потом | Прототип запускается без сервера. PostgreSQL понадобится для одновременной записи, ролей и JSONB. При переходе: `BIGINT` для денег, `DATE` для дат | PostgreSQL сразу: лишний шаг при проверке задания |
| Модульный монолит | Одна база и одна транзакция на продажу и пересчёт, небольшой команде проще поддерживать | Микросервисы: распределённые транзакции без выигрыша на этом масштабе |
| Сырой слой до разбора | Можно доказать, что прислала площадка, и повторить обработку | Сразу писать в ядро: исходные данные теряются |
