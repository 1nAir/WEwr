# Price Direction Forecasting Research & Production Audit Log

> **Назначение файла:** живая исследовательская память проекта.
> **Следующая контрольная точка:** после **15 января 2027** (~30 полных боевых дней в `forecast_log.json.gz` и ~45 дней в `signal_history.json.gz`).
> Чтобы запустить январский аудит, достаточно прикрепить этот файл (`@[docs/PRICE_FORECAST_RESEARCH.md]`) и написать:
> *«Подтяни свежую ветку `origin/data` и проведи 30-дневный январский аудит боевых сигналов и исследование 72h модели по чек-листу из раздела 5».*

---

## 1. Итоги Фазы 1 (30 ноя — 14 дек 2026, 14.05 дней, 1 348 срезов)

### Что подтвердил первый бэктест и внешний квант-аудит
1. **Технической утечки (look-ahead) нет:** двустороннее разбиение (`Forward W1→W2` и `Reverse W2→W1` с 24ч эмбарго), каузальный `as-of` для часовых данных компаний и проверка неперекрывающихся окон дали сопоставимый Spearman IC (бейзлайны по прошлой цене ≈ `0`). Положительный IC на 22 из 23 товаров, `trim5%` близок к среднему.
2. **Отказ от Ridge в пользу фиксированных весов:** мультиколлинеарность `bp_h1..bp_h5` разворачивала знак `slope` и ухудшала `Reverse`-проверку; простые фиксированные веса оказались заметно устойчивее.
3. **Ключевые выводы внешнего аудита (внедрены в прод перед запуском):**
   - **Удаление `bp_top1` из модели `6h`:** при реальном лаге `t+15m` (cron 15м + GitHub Actions + реакция игрока) `bp_top1` терял 30–46% эффекта. Замена на `NoTop1_A` подняла боевой `t+15m` IC и доходность `↑↑ Strong` (`+0.34% → +0.48%`).
   - **Раздельная калибровка `Raw (7)` / `Craft (13)`:** 1-тиковое сырьё (шаг тика `1.0–1.4%`) структурно перекошено. Раздельная калибровка `mean/std` и квантилей `q07/q18/q82/q93` дала на `24h @ t+15m`:
     - **Raw (7):** `IC = +0.512`, `↑↑ Strong` против движения лишь **1.7%** (`med +1.03%`), `↓↓ Strong` против движения лишь **2.8%** (`med -1.25%`).
     - **Craft (13):** `IC = +0.297`, `↓↓ Strong` вниз в **86.6%** случаев (`med -1.22%`), `↑↑ Strong` среднее **`+1.11%`**.
   - **Фикс дисперсии для `Cases (3)` (`case1`, `case2`, `scraps`):** вместо L1-перенормировки (которая раздувала дисперсию на +27–35% и давала 13.7–26.9% ложных Strong) внедрены **$L_2$-нормированные веса** и явная привязка к статистике и квантилям группы **`Craft (13)`** на **обеих** моделях (`6h` и `24h`). Частота срабатываний Strong для кейсов выровнялась до консервативных `5.4% / 4.4%`.
   - **Окно самокалибровки:** расширяющееся `14 → 30` дней, далее фиксированное скользящее **30 дней** строго по Unix timestamp (`bisect`) с защитой от нулевой дисперсии (`std <= 1e-9 → z = 0.0`) и клипом `[-3.5, +3.5]`.
   - **Перевод `Order Book → Buy Pressure` на `H = 1%`:** `bp_h1` оказался точнее `bp_h2` на коротком горизонте; пост-катофная история с `2026-11-30 15:20 UTC` бесшовно пересчитана из `signal_history.json.gz`. При этом `AnalyticsAnalyzer` изолирован и **никогда** не читает `history_orderbook.json`.

---

## 2. Боевые формулы в проде (`src/analyzers/analytics.py`)

### Группы товаров и калибровка
- **`RAW_ITEMS (7)`:** `coca`, `grain`, `iron`, `lead`, `limestone`, `petroleum`, `wood` → калибруются по `RAW_ITEMS`.
- **`CRAFT_ITEMS (13)`:** `ammo`, `bread`, `cocain`, `concrete`, `cookedFish`, `fish`, `heavyAmmo`, `lightAmmo`, `livestock`, `oil`, `paper`, `steak`, `steel` → калибруются по `CRAFT_ITEMS`.
- **`CASE_ITEMS (3)`:** `case1`, `case2`, `scraps` → **явно калибруются по `CRAFT_ITEMS`** (`mean/std` и пороги `q07, q18, q82, q93`) и для `6h`, и для `24h`.

### Модель `6h` — Тактический тайминг (`NoTop1_A`, все 23 товара)
$$\text{Score}_{6h} = 0.25\cdot z(\text{bp\_h1}) + 0.20\cdot z(\text{bp\_h1} - \text{bp\_h5}) + 0.30\cdot z(\text{bp\_h1\_z72}) + 0.25\cdot z(\text{ofi\_6h})$$

### Модель `24h` — Основной направленный прогноз (`FINAL_24h`)
- **20 производственных товаров (`RAW + CRAFT`):**
  $$\text{Score}_{24h} = 0.32\cdot z(\text{bp\_h1\_z72}) + 0.18\cdot z(\text{ofi\_24h}) + 0.20\cdot z(-\text{dist\_MA}_{7d}) + 0.18\cdot z(-\Delta\text{PP}_{3d}) + 0.12\cdot z(-\text{rel\_max\_pp})$$
- **3 непроизводственных товара (`case1`, `case2`, `scraps`, `L2`-нормировка):**
  $$\text{scale} = \sqrt{\frac{0.32^2 + 0.18^2 + 0.20^2 + 0.18^2 + 0.12^2}{0.32^2 + 0.18^2 + 0.20^2}} \approx 1.12595$$
  $$\text{Score}_{24h}^{\text{cases}} = 0.3603\cdot z(\text{bp\_h1\_z72}) + 0.2027\cdot z(\text{ofi\_24h}) + 0.2252\cdot z(-\text{dist\_MA}_{7d})$$

### 5 уровней (квантили внутри калибровочной группы)
- `tier = +2` (`Strong Bullish`): `score >= q93`
- `tier = +1` (`Bullish`): `score >= q82`
- `tier = 0` (`Neutral`): `q18 < score < q82`
- `tier = -1` (`Bearish`): `score <= q18`
- `tier = -2` (`Strong Bearish`): `score <= q07`

### Отдельные диагностические сигналы (не входят в формулы `Score`)
- **Радар аномалий (кейс `oil` Dec 10):** `vol_spike_x = vol_1h_btc / vol_24h_avg_hr`, флаг `is_hot_anomaly = (vol_spike_x >= 2.5 and vol_1h_btc >= 2000)` + `taker_buy_pct_1h`.
- **Размер стенки и время пробоя:** `buy_w2_btc`, `sell_w2_btc` (в ₿ при `H=2%`), `clear_buy_hrs`, `clear_sell_hrs`.
- **Battle Pulse:** `active_battles`, `hits_1h`, `hits_24h_avg_hr`, `battle_intensity_x`, `active_bounty_pool`.

---

## 3. Где отображается в UI

1. **`Profitability`** ([public/js/views/profitabilityView.js](file:///d:/Programming/Python/WEwr/public/js/views/profitabilityView.js)):
   - Показывается **только `24h` Outlook** (5-уровневый бейдж + значок `🔥` при `is_hot_anomaly`), сортируемый по силе `24h`, плюс 5-факторная раскладка внутри раскрывающейся строки.
2. **`Market → Analytics`** (`#market/analytics`, [public/js/views/analyticsView.js](file:///d:/Programming/Python/WEwr/public/js/views/analyticsView.js)):
   - Все **23 товара** (`6h`, `24h`, `Flow & Wall` с реальным размером стенки в ₿ и временем пробоя, `3d Supply`, `Spread`), верхняя полоса `Market Pulse` и полная декомпозиция вкладов по клику.
3. **`Market → Order Book`** ([public/js/views/orderbookView.js](file:///d:/Programming/Python/WEwr/public/js/views/orderbookView.js)):
   - `Buy Pressure` переведён на **`H = 1%`** (`BUY_PRESSURE_HALF_LIFE = 0.01`) с бесшовным бэкфиллом истории.

---

## 4. Хранилища данных для январского аудита (ветка `origin/data`)

1. **`data_store/forecast_log.json.gz`** *(НОВЫЙ — боевой лог реально показанных пользователю прогнозов, НЕ публикуется в `public/data/`)*:
   - Пишется при каждом новом `signal_history` снимке (дедупликация строго по `analytics["timestamp"]`, почасовой билд компаний дубли не создаёт).
   - По каждому из 23 товаров сохраняет: `best_bid`, `best_ask`, `mid`, `spread_pct`, `vol_spike_x`, `score_6h`, `tier_6h`, `score_24h`, `tier_24h`.
   - Позволяет 15 января считать **100% честную боевую точность и исполнимую доходность** напрямую из лога (и по лимиткам, и с переходом спреда, и отдельно в моменты новостных всплесков) без реконструкции задним числом!
2. **`data_store/signal_history.json.gz`** — продолжает собирать все 19 микроструктурных метрик + глобальный блок `battles` каждые 15 минут без изменений (для поиска новых фичей и модели `72h`).
3. **`public/data/profitability_history.json`** и **`public/data/companies_history.json`** — длинные истории цен и производства.

---

## 5. Чек-лист аудита через 30 дней (~15 января 2027)

1. **Чистый боевой OOS-аудит (`Dec 15 – Jan 15`, 30 новых дней) напрямую по `forecast_log.json.gz`:**
   - Проверить реальные `IC` (pooled, per-item, cross-sectional, non-overlapping) и доходности по 5 тирам при входе `t+15m` и `t+30m`.
   - Ожидаемый здоровый диапазон после дисконта на selection bias: `6h @ t+15m` `IC ≈ +0.15…+0.20`, `24h @ t+15m` `IC ≈ +0.25…+0.32`.
   - Посчитать **исполнимую доходность** прямо из `best_bid / best_ask` в `forecast_log.json.gz`:
     - сценарий лимитных ордеров (`mid` / пассивный вход);
     - сценарий перехода спреда (покупка по `ask`, продажа по `bid`);
     - отдельный срез при `vol_spike_x >= 2.5` (новостные/патчевые импульсы).
   - Проверить фактическую частоту срабатывания `Strong` (`↑↑ / ↓↓`) отдельно по `Raw (7)`, `Craft (13)`, `Cases (3)` после перехода окна калибровки к полным **30 дням**.
2. **Асимметрия `Craft (13)` на `24h` (`↑↑` vs `↓↓`):**
   - В декабрьском тесте у крафта `↓↓ Strong` бил вниз в `86.6%` (`med -1.22%`), а `↑↑ Strong` давал `57.4%` вверх / `35.6%` вниз при отличном среднем `+1.11%` (плюс тянула асимметрия размера хода, а не частота попаданий).
   - На 30 свежих днях проверить, является ли это устойчивой игровой механикой (производители быстро заливают рост крафта предложением) или артефактом одной недели. Если механика устойчивая — подумать о дополнительном фильтре для `Craft ↑↑` (например, требовать неположительный `ΔPP_3d` или сдвинуть порог `q93` для крафта).
3. **Исследование и внедрение горизонта `72h` (3 дня):**
   - К 15 января накопится ~45 дней `signal_history` (~15 независимых 3-дневных окон) и ~80 дней `profitability_history` + `companies_history`.
   - Прогнать строгий Walk-Forward бэктест гибрида `bp_h1_z72 + ofi_24h + -dist_MA_5d/7d + -ΔPP_7d/14d + -rel_max_pp` на `72h` с эмбарго 72ч.
   - При подтверждённом OOS `IC ≥ +0.25` — добавить `72h` колонку в `Market → Analytics` (и при желании обсудить добавление в `Profitability`).
4. **Проверка режимов и новых взаимодействий:**
   - Работают ли сигналы по военной линейке (`ammo`, `lightAmmo`, `heavyAmmo`, еда, `oil`) иначе при высоком `battle_intensity_x ≥ 1.5` vs мирное время?
   - Стоит ли учитывать `top1_buyer_share_15m` / `unique_buyers_15m` как фильтр на 45-дневной базе?

---

## 6. Ключевые файлы кода

- Бэкенд-движок прогнозов: [src/analyzers/analytics.py](file:///d:/Programming/Python/WEwr/src/analyzers/analytics.py) (`AnalyticsAnalyzer.build_analytics`)
- Хранилище, бэкфилл `H=1%` и боевой лог: [src/storage.py](file:///d:/Programming/Python/WEwr/src/storage.py) (`BUY_PRESSURE_HALF_LIFE = 0.01`, `backfill_orderbook_bp_h1`, `load_forecast_log`, `append_forecast_log`, `build_frontend_data`)
- Пути конфигурации: [src/config.py](file:///d:/Programming/Python/WEwr/src/config.py) (`HISTORY_SIGNALS_FILE`, `HISTORY_FORECAST_LOG_FILE`, `FE_ANALYTICS_FILE`)
- Фронтенд: [public/js/views/analyticsView.js](file:///d:/Programming/Python/WEwr/public/js/views/analyticsView.js), [public/js/views/profitabilityView.js](file:///d:/Programming/Python/WEwr/public/js/views/profitabilityView.js), [public/js/views/orderbookView.js](file:///d:/Programming/Python/WEwr/public/js/views/orderbookView.js), [public/js/config.js](file:///d:/Programming/Python/WEwr/public/js/config.js), [public/js/app.js](file:///d:/Programming/Python/WEwr/public/js/app.js), [public/index.html](file:///d:/Programming/Python/WEwr/public/index.html), [public/css/components.css](file:///d:/Programming/Python/WEwr/public/css/components.css)
