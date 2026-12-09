# Статус переделки под Path of Exile 2

Форк: <https://github.com/razor35383/pob-2-mcp> · оригинал: <https://github.com/ianderse/pob-mcp>
Последнее обновление: 2026-12-09

Легенда: ✅ сделано и проверено · 🟡 работает, но не проверено или есть оговорки · ⬜ не сделано

---

## Итог в двух строках

- Было 113 инструментов, сейчас **89**: из оригинала оставлены 83 (30 удалены как заточенные под PoE1), плюс 4 новых инструмента трейда и 2 курса валют для PoE2.
- Билды PoE2 читаются, точные расчёты через движок Path of Building для PoE2 работают. Проверено на билде «Chaos shotgun».
- Трейд PoE2 работает через официальный API trade2.

---

## Как это сейчас установлено

| Что | Где |
|---|---|
| Сервер (этот репозиторий) | `C:\Users\razor\mcp\pob-mcp` (собирается командой `npm run build`) |
| Исходники Path of Building для PoE2 (для Lua) | `C:\Users\razor\mcp\PathOfBuilding-PoE2` (ветка `dev`) |
| Запуск Lua через `lua51.dll` из Path of Building | `scripts\lua51_host.py` (Python 3.12) |
| Папка билдов | `OneDrive\Документы\Path of Building (PoE2)\Builds` |
| Конфиги Claude | `~\.claude.json` и `%APPDATA%\Claude\claude_desktop_config.json`, сервер `pob` |

После изменений в коде: `npm run build`, затем перезапуск Claude.

---

## Что сделано

### Основа
- ✅ Разбор дерева пассивок PoE2: ключи без кавычек, связи через `connections`.
- ✅ Чтение файлов билдов PoE2: корневой тег `<PathOfBuilding2>`.
- ✅ Пути на Windows находятся сами: папка билдов (в том числе «Документы» в OneDrive) и установленный Path of Building для PoE2 в `%APPDATA%`.
- ✅ Lua-мост работает на движке Path of Building для PoE2 через `scripts\lua51_host.py`. Отдельный `luajit.exe` не нужен.
- ✅ Мост проверяет себя при старте на тестовом билде PoE2 (`<PathOfBuilding2>`, `targetVersion 0_1`).
- ✅ `lua_new_build` ищет классы и асценданты по данным дерева, а не по таблице PoE1.
- ✅ Удалён код PoE1: около 12 000 строк (трейд, poe.ninja, кластеры, мастери, анойнты, Watcher's Eye, боссы, крафт-бенч, база гемов PoE1, акты).

### Инструменты, проверенные на реальном билде
| Инструмент | Статус | Примечание |
|---|---|---|
| `list_builds`, `get_build_stats`, `analyze_build` | ✅ | |
| `analyze_items` | ✅ | Переписан: резисты, слоты и советы под PoE2 |
| `analyze_skill_links` | ✅ | Переписан: список групп скиллов |
| `validate_build` | ✅ | Переписан: резисты, Spirit, мана, точность |
| `get_nearby_nodes` | ✅ | |
| `classify_item_affixes`, `find_affix_tiers` | ✅ | На данных аффиксов PoE2 |
| `lua_load_build`, `lua_get_stats`, `export_full_stats`, `lua_simulate` | ✅ | Через движок PoE2 |
| `analyze_defenses`, `get_passive_upgrades`, `get_build_issues` | ✅ | |
| `suggest_optimal_nodes` | 🟡 | Работает, но советует слабо: подбирает по ключевым словам |

### Трейд PoE2 (новое)
Официальный API `pathofexile.com/api/trade2`, без авторизации. Лимиты запросов берутся из заголовков сервера, справочники кэшируются. Включён по умолчанию, выключается через `POE_TRADE_ENABLED=false`. Лига по умолчанию — текущая временная, иначе Standard (можно задать в `POE2_LEAGUE`). Код: `src/services/poe2TradeClient.ts`, `src/handlers/poe2TradeHandlers.ts`.

| Инструмент | Статус | Что делает |
|---|---|---|
| `trade_leagues` | ✅ | Список лиг трейда и лига по умолчанию |
| `trade_find_stats` | ✅ | Поиск id статов по тексту («fire resistance» → pseudo / explicit / …) |
| `trade_search` | ✅ | Поиск по названию, базе, категории, редкости, статам (текстом или id, min/max), цене, ilvl, порче. Показывает самые дешёвые лоты с модами и ссылку на тот же поиск на сайте |
| `trade_price_check` | ✅ | Самая низкая и медианная цена по самым дешёвым лотам уника или базы, плюс сводка в exalted, если валюты разные |
| `currency_prices` | ✅ | Курсы с poe.ninja (данные внутриигрового Currency Exchange) в divine, exalted и chaos, с изменением за 7 дней и объёмом. Разделы: Currency, Fragments, Runes, SoulCores, Essences, Idols, UncutGems, LineageSupportGems, Expedition, Ritual, Delirium, Breach, Abyss. Есть поиск по названию |
| `currency_convert` | ✅ | Пересчёт из одной валюты в другую по курсам poe.ninja |

Цены в `trade_search` и `trade_price_check` дополнительно показываются в exalted по курсу poe.ninja.

Особенность: защита poe.ninja (Cloudflare) обрывает соединения из Node, поэтому `src/utils/httpJson.ts` при обрыве повторяет запрос через системный `curl` (в Windows 10/11 он встроен).

---

## Что осталось сделать

### Проверить (оставлены, но ни разу не вызывались)
- ⬜ Редактирование через движок: `add_item`, `add_multiple_items`, `get_equipped_items`, `toggle_flask`.
- ⬜ Гемы и скиллы: `get_skill_setup`, `set_main_skill`, `create_socket_group`, `add_gem`, `remove_gem`, `remove_skill`, `set_gem_level`, `set_gem_quality`, `toggle_gem`, `toggle_socket_group`, `setup_skill_with_gems`.
- ⬜ Дерево: `find_path_to_node`, `connect_nodes`, `compare_trees`, `lua_get_tree`, `lua_set_tree`, `update_tree_delta`, `search_tree_nodes`, `save_tree`, `optimize_tree`.
- ⬜ Варианты дерева и наборы предметов: `list_specs`, `select_spec`, `create_spec`, `delete_spec`, `rename_spec`, `list_item_sets`, `select_item_set`.
- ⬜ Настройки боя и врага: `get_config`, `set_config`, `set_enemy_stats`, `save_config_preset`, `load_config_preset`, `list_config_presets`.
- ⬜ Импорт: `lua_import_code`, `lua_import_pobb` (ссылки pobb.in на билды PoE2).
- ⬜ Сохранение и экспорт: `lua_save_build`, `lua_reload_build`, `export_build`, `export_build_summary`, `snapshot_build`, `list_snapshots`, `restore_snapshot`.
- ⬜ Прочее: `lua_get_timeless_jewels`, `lua_stat_weights`, `lua_get_ailments`, `parse_item`, `batch_modify`, `set_character_level`, `compare_builds`, `get/set_build_notes`, отслеживание изменений файлов (`start_watching` и др.).

### Подчистить хвосты PoE1
- ⬜ В описаниях инструментов ещё упоминается PoE1:
  - `lua_new_build` и `lua_get_build_info` — список классов PoE1;
  - `lua_set_tree` — id классов PoE1;
  - `lua_simulate`, `update_tree_delta`, `save_tree` — мастери;
  - `analyze_defenses`, `get_build_issues` — suppression и подобное.
- ⬜ `analyze_defenses` оценивает «слои защиты» по-старому: avoidance через evasion, suppression и т.п.
- ⬜ В `get_build_issues` empty Weapon 2 и Charm 3 отмечаются как проблема, хотя для двуручного оружия и арбалета это нормально.
- ⬜ Мёртвый код: `handleSuggestMasteries` в `src/handlers/treeHandlers.ts`.
- ⬜ README ниже блока про PoE2 по-прежнему описывает PoE1: лига 3.29, трейд, poe.ninja, удалённые инструменты.
- ⬜ Smoke-тесты в `tests/smoke` (`mcp.mjs`, `mcp-full.mjs` и др.) рассчитаны на PoE1 и не перепроверены.

### Воссоздать для PoE2 (было удалено)
- ⬜ **Подбор саппортов** (вместо `suggest_support_gems`, `compare_gem_setups`, `find_optimal_links`, `gem_upgrade_path`, `optimize_skill_links`): на данных гемов из самого Path of Building для PoE2 и с пересчётом через движок.
- ✅ **Трейд PoE2, основа**: поиск, прайс-чек, статы, лиги (см. раздел «Трейд PoE2» выше).
- ⬜ **Трейд под билд**: поиск апгрейда для слота билда (вместо `find_resistance_gear` и `find_item_upgrades`). Взять текущий предмет и дыры в резистах из билда и найти вещи лучше в пределах бюджета.
- ⬜ **Взвешенный поиск по весам статов** из движка (`lua_stat_weights`; вместо `find_weighted_trade_items` и `generate_weighted_trade_query`). У трейда PoE2 есть фильтр-группа `weight`.
- ⬜ **Список покупок для билда** (вместо `generate_shopping_list`).
- ⬜ **Сравнение лотов** между собой (вместо `compare_trade_items`).
- ✅ **Пересчёт цен в одну валюту**: в exalted по курсу poe.ninja.
- ✅ **Цены poe.ninja для PoE2** (вместо `get_currency_rates`): `currency_prices`, `currency_convert`.
- ⬜ **Поиск арбитража и прибыли от обмена** (вместо `find_arbitrage`, `calculate_trading_profit`).
- ⬜ **Анойнты PoE2** (вместо `find_best_anointment`).
- ⬜ **Гайд по прокачке** по актам PoE2 (вместо `plan_leveling`).
- ⬜ **Подсказки по апгрейду слотов** (вместо `find_item_upgrades`) на базах и модах PoE2.
- ✖ Не нужны в PoE2 (такой механики нет): кластер-джевелы, мастери, Watcher's Eye, крафт-бенч (`suggest_crafting`, `list_craftable_mods`), боссы PoE1, проверка квалити саппортов.

### Известные проблемы
- 🟡 **Расхождение версий.** Исходники Path of Building взяты с ветки `dev`, а установлена версия 0.21. Поэтому числа движка отличаются от сохранённых в файле: DPS 45 950 против 53 328, нехватка Spirit 52 против 216. Обнови Path of Building до 0.24 и время от времени выполняй `git -C C:\Users\razor\mcp\PathOfBuilding-PoE2 pull`.
- 🟡 **14 юнит-тестов падают**: `ailmentHandler`, `analyzeDefensesHandler`, `connectNodesHandler`, `defensiveAnalyzer`, `luaReloadBuild`, `simulateHandler`. Ровно те же 14 падали и в оригинальном репозитории до наших изменений.
- 🟡 **Lua-мост проверен только на Windows** (через Python-хост). На macOS и Linux нужен свой LuaJIT, который понимает `+=`.

---

## Журнал коммитов

| Коммит | Что |
|---|---|
| `3b64a51` | Разбор дерева пассивок PoE2 |
| `493d212` | Чтение файлов билдов PoE2 (`<PathOfBuilding2>`) |
| `2a33f6a` | Удалены инструменты только для PoE1 |
| `9d9d14f` | Анализ предметов, скиллов, валидация и аффиксы под PoE2; автоматический поиск путей на Windows |
| `0e48ba3` | Lua-мост на движке PoE2 через `lua51_host.py` |
| `9928480` | Spirit и шанс попадания из движка; описание `validate_build` |
| `377a94b` | Этот файл статуса |
| `92bc7fc` | Трейд PoE2: `trade_leagues`, `trade_find_stats`, `trade_search`, `trade_price_check` |
| (следующий) | Курсы валют с poe.ninja: `currency_prices`, `currency_convert`; цены трейда в exalted |
