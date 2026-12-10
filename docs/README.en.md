# LanDict

Current source version: **1.2.2** (updated 2026-12-10). Adds optional cloud accounts and cross-device sync, deletion sync, query back navigation, and hover pronunciation fixes. Published installers are listed in [Releases](https://github.com/Ethan-Zheng-1218/LanDict/releases); binary releases may temporarily lag behind source.

A Windows English-learning desktop app combining dictionary lookup, translation, reading, vocabulary collection, and spaced review.

[中文](../README.md) · [Download for Windows](https://github.com/Ethan-Zheng-1218/LanDict/releases/latest)

## Features

- English and Chinese lookup, online dictionary results and local dictionary fallback.
- Input completion, short definition previews, pronunciation, and lookup history.
- Local English–Simplified Chinese translation after the required resources have been downloaded.
- Optional AI translation and word explanations using your own provider and API key.
- English articles with word lookup, vocabulary collection, read-aloud, and reading progress.
- Vocabulary import, JSON backup and restore, and spaced review.
- Optional cloud accounts synchronize vocabulary, study progress, reading records and notes, history, and all application settings. Sync runs on login, the first launch each day, or manually.
- Desktop hover lookup, optional OCR, themes, a system tray, and startup settings.

## Install

Download an available Windows x64 installer from [Releases](https://github.com/Ethan-Zheng-1218/LanDict/releases/latest), run it, and follow the installer. Check that Settings → About matches the downloaded version; the 1.2.2 installer should display **1.2.2**.

The current package targets Windows x64. Development uses Windows 11; Windows 10 compatibility has not been verified. Initial setup may need internet access for WebView2. Translation runtime and models are downloaded in the background after startup; local sentence translation becomes available after preparation completes. The installer is currently unsigned.

## Data and network

Vocabulary, settings, and learning progress are stored locally. Signing in enables cloud synchronization, including all application settings and **your configured AI API key**. Local data remains after logout. Online lookup, reading feeds, some audio, resource downloads, and optional AI features contact their respective services. AI queries use the endpoint you configure and may incur provider fees. The API key is stored in local application settings; it is not protected by a dedicated encrypted credential store.

## Documentation

The following guides are in Chinese:

- [Installation and updates](installation.md)
- [Usage](usage.md)
- [Development](development.md)
- [Privacy and data](privacy.md)
- [Changelog](changelog.md)
- [Release notes and SHA-256](releases/v1.2.2.md)

Third-party dictionaries, fonts, models, and dependencies retain their own rights and licenses. See the translation [NOTICE](../tools/local-translation/NOTICE.md). The browser extension is a separate project.
