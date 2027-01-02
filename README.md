# Kotomarh Launcher

Единая экосистема **Kotomarh Launcher** для Minecraft Java Edition 1.21.1 (NeoForge): ПК-лаунчер на Electron и Android-лаунчер на базе PojavLauncher в одном репозитории.

- **ПК:** `kotomarh-launcher` — версия 0.1.10 (build 65), встроенный шейдер Kotomarh Shaders v2.2.2.
- **Android:** `android/` — версия 0.1.27 (versionCode 28), пакет `ru.kotomarh.launcher`.
- **Общее:** вход по QR или логину, аккаунт, друзья, группы и общие миры синхронизируются между ПК и Android под одним KM-ID.

## Скачать

Все сборки публикуются в разделе [Releases](../../releases/latest) — один релиз содержит и ПК-, и Android-версию:

- `KotomarhLauncher-PC-0.1.10.exe` — портативный лаунчер для Windows x64.
- `update.json` — манифест автообновления ПК-версии.
- `KotomarhLauncher-0.1.27.apk` — APK для Android (minSdk 21, targetSdk 34, 4 ABI).

После публикации нового ПК-релиза в нём остаются `update.json` и `.exe`, поэтому автообновление ПК-лаунчера продолжает работать из этого же репозитория.

## Структура

- `src/`, `tools/`, `vendor/`, `build/`, `electron-builder.yml`, `package.json` — ПК-версия (Electron + встроенный шейдер Kotomarh Shaders).
- `android/` — исходники Android-версии (Gradle-проект на базе PojavLauncher): `app_pojavlauncher`, `jre_lwjgl3glfw`, `forge_installer`, `arc_dns_injector`, `gradle`, `scripts`.
- `android/tools/kotomarh-shaders/` — исходники встроенного шейдера для Android.

## Возможности

### ПК (0.1.10, build 65)
- Запуск Minecraft 1.21.1 с NeoForge, установка и управление модами и сборками.
- Встроенный шейдер **Kotomarh Shaders v2.2.2** (Iris): тепловое марево над лавой, в Аду и в тёплых биомах (ослаблено и появляется только у дальней границы тумана), вода с отражениями и каустикой, объёмные облака, мягкие тени, погода и профили FPS / BALANCED / BEAUTIFUL.
- Синхронизация аккаунта, друзей, групп и общих миров с Android.

### Android (0.1.27, versionCode 28)
- Кнопки модов на экране добавляются только вручную: «Моды → Клавиши модов → На экран» (до 15 кнопок), убрать — «Убрать с экрана». Автодобавления и авто-скрытия нет.
- Старые автоматически добавленные кнопки TACZ один раз удаляются при обновлении до 0.1.27; вручную закреплённые клавиши сохраняются.
- Режим производительности, редактор привязок модов (запись в `options.txt`), рендереры MobileGlues / GL4ES, автоустановка зависимостей модов и KotlinForJavaForge, автоотключение Sable-зависимых и тяжёлых модов.
- Вход по QR (автосоздание offline-аккаунта по нику) или вручную; синхронизация с ПК.

## Сборка

### ПК
```powershell
npm install
npm start
npm run dist   # или: .\node_modules\.bin\electron-builder.cmd --win portable --config electron-builder.yml
```
Шейдер пересобирается командой `node tools/kotomarh-shaders/build.js` (кладёт `Kotomarh Shaders.zip` в `src/main/assets/`).

### Android
```powershell
cd android
.\gradlew.bat :app_pojavlauncher:assembleDebug
```
Для сборки нужны JDK 21, Android SDK (compileSdk/targetSdk 34) и NDK 25.2.9519653.

## Примечание

Сборки проходят статические проверки (подписи APK v1+v2, zipalign, состав dex и нативных библиотек; для ПК — состав `app.asar`, совпадение шейдера и версии; для шейдера — компиляция GLSL валидатором). Запуск на реальном Android-устройстве/эмуляторе и визуальная проверка шейдера в Minecraft не выполнялись.
