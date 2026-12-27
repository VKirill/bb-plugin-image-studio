# Студия картинок для BB

Генерация и редактирование изображений проекта в BB через **OpenLux**, [kie.ai](https://kie.ai/) и [fal.ai](https://fal.ai/) с **Nano Banana 3**, **Muse Image 2**, **Muse Image**, **Qwen Image 2.1**, **Wan 2.7** и дополнительными моделями — с интерактивной **Студией** (прозрачный RGBA, слои, векторный SVG, 2D-спрайты, 2.5D-стекинг, PBR-декали), едиными **Ассетами** (Игры, 3D и UV, Веб) и **профилями людей по фото**.

[English](README.md) · [Релизы](https://github.com/VKirill/bb-plugin-image-studio/releases)

## 5 вкладок

1. **Студия** — интерактивная рабочая зона Nano Banana 3 с четырьмя режимами:
   - **Чат и слои:** диалоговые правки, кисть маски и вырезание обведённого, нативный прозрачный фон RGBA, разложение на 3–6 выровненных слоёв с переключением видимости и экспортом параллакс-видео 60 FPS, редактируемый вектор SVG (`SVG_LAYERING`), точные размеры в пикселях и апскейл 2K/4K.
   - **Спрайты 2D:** спрайт-листы (платформер, изометрия, вид сверху; 4/6/8 кадров, полоса или сетка), живой предпросмотр анимации с настройкой FPS и экспорт PNG + JSON-атласа.
   - **Стекинг 2.5D:** ортографический лист 2×2 (`СВЕРХУ / СПЕРЕДИ / СБОКУ / СЗАДИ`) и нарезка воксельных слоёв скриптом `sprite_stack.py` в `slices.png`, `normals.png`, `manifest.json` и интерактивный `viewer.html`.
   - **Декали и PBR:** двухволновая генерация попиксельно выровненных карт (`Albedo RGBA` + `Mask` → `Normal`, `Depth`, `Roughness`).
2. **Галерея** — готовые изображения текущего проекта в реальных пропорциях с фильтрами (`Все`, `Студия`, `Игры`, `3D и UV`, `Веб`), поиском, открытием оригинала в **Студии** и нижней формой быстрой генерации (с опцией прозрачного RGBA и выбором профиля человека).
3. **Ассеты** — единые производственные конвейеры со стилем проекта:
   - **Игры:** **Интерфейс (GUI)** (макеты, прозрачные элементы RGBA, наборы UI), **Персонажи 3D** (фас в A-позе, ракурсы спереди/сзади, отдельное снаряжение и аксессуары) и **Текстуры, VFX и пакет Roblox** (бесшовные текстуры, скайбоксы, частицы, флипбуки и пакеты Roblox). Подробнее в [skills/image-studio/references/games-3d.md](skills/image-studio/references/games-3d.md).
   - **3D и UV:** запекание цветового UV-гайда в Blender (`texture_uv.py`), перерисовка UV-атласа через Nano Banana 3 с опциональными PBR-картами Normal и Roughness, ортографические чертежи и учёт предметов.
   - **Веб:** макеты сайтов (`ideas`, `page`, `mobile`, `block`), бренд (`logo`, набор фавиконок, `og`), графика (`hero`, `cover`, `illustrations`, `icons`, `background`, `pattern`) и генерация **векторного SVG (`SVG_LAYERING`)** с предпросмотром и скачиванием. Подробнее в [skills/image-studio/references/web-brand.md](skills/image-studio/references/web-brand.md).
4. **Люди** — профили **по фото**: имя, необязательный рост (только для масштаба в групповых сценах) и раскадровка из 16 слотов (ракурсы лица, тело в облегающей одежде, детали и 18+-слоты). Пол, возраст, вес и телосложение не добавляются в промпт. Кнопка **«Собрать раскадровку»** генерирует недостающие слоты по анфасу как кандидаты на проверку. Профили общие между проектами.
5. **Настройки** — ключи API для OpenLux, kie.ai и fal.ai (с привязкой к Env Catalog), предпочтительный шлюз, глубина рассуждения Gemini 3 (`MINIMAL` / `MEDIUM` / `HIGH`), список моделей с поиском, лимит параллельных генераций (1–10), автоподтверждение в чате, путь к Blender и язык EN/RU.

## Установка

```sh
bb plugin install git:https://github.com/VKirill/bb-plugin-image-studio.git@^0.11.0 --yes
```

Дальше: боковая панель **Image Studio** → **Настройки** (ключи OpenLux / kie.ai / fal.ai и модели) → при желании профиль в **Люди** → работа в **Студии**, **Галерее**, **Ассетах** или в чате проекта.

## Инструменты агентов и CLI

Встроенный скилл `image-studio` использует **3 единых инструмента**:

- `image_studio_generate` — фото, правки, прозрачный RGBA, слои, вектор SVG, 2D-спрайты, PBR-декали, профили людей и 18+ (`qwen-image-2.1` / `wan-2.7`).
- `image_studio_assets` — игровой интерфейс, 3D-персонажи, текстуры/VFX, пакеты Roblox и графика для сайтов (выполняется сразу).
- `image_studio_model` — Blender UV + PBR, чертежи, 2.5D-стекинг и конвейер 3D-предметов (выполняется сразу).

Примеры CLI:

```sh
bb image-studio gen --prompt "…"
bb image-studio gen --prompt "…" --profile Vika --refs auto
bb image-studio people list --json
bb image-studio people sheet --profile Vika --dry-run
bb image-studio assets web --mode logo --prompt "…"
bb image-studio model --mode texture-uv --model prop.glb --prompt "…" --pbr
bb image-studio models --json
```

**Nano Banana 3** и **Muse Image** по умолчанию работают через **OpenLux** с автоматическим фолбэком (`kie` → `fal` для Nano Banana 3; `fal` для Muse Image). **Muse Image 2** работает через `kie.ai` (`muse/image-2-0`) и `fal.ai` (`meta/muse-image-2`). **Qwen Image 2.1** работает только на `kie.ai`. Все запросы идут через общую очередь (**Настройки > Параллельных генераций**, по умолчанию 8, от 1 до 10) с повтором на 429/5xx. Код выхода `75` означает перезагрузку плагина во время запуска — повторите команду.

## Поля безопасности

Проверки провайдера ослабляются только там, где поле есть в схеме эндпоинта: fal `safety_tolerance: "6"` у Nano Banana 2/2.1/Pro; `safety_tolerance: "5"` и `enable_safety_checker: false` у FLUX.2 Pro; `enable_safety_checker: false` у Seedream 5, GPT Image 2.5, Grok Imagine и Wan 2.7; kie `nsfw_checker: false` у Qwen, Seedream, FLUX.2, Grok и Wan 2.7.

## Требования

BB 0.43+, ключ **OpenLux**, [kie.ai](https://kie.ai/) и/или [fal.ai](https://fal.ai/). Дополнительно: Env Catalog для хранения ключей, Blender (для `texture-uv`) и Python `pillow` + `numpy` (для 2.5D `sprite-stack`).

## Лицензия

MIT
