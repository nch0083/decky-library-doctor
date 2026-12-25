# Library Doctor

Decky Loader plugin for cleaning and maintaining non-Steam shortcuts on Steam Deck.

스팀덱의 논스팀 바로가기를 정리하고, 게임 폴더별 용량 확인 및 삭제를 통해 저장공간을 관리할 수 있는 Decky Loader 플러그인입니다.

## Current version

**v0.21.0 · by nach**

## Features

- Find broken non-Steam shortcuts.
- Distinguish missing executables from offline storage.
- Detect duplicate shortcuts with artwork previews and delete multiple selected duplicates.
- Scan configured folders recursively for unregistered `.exe` files and manage unregistered game folders in one unified view (add selected `.exe`s to Steam, mark as **Not a game**, or safely delete the folder with size preview).
- Add discovered executables to Steam with a configurable default Proton tool.
- Show SSD / SD storage badges for executable paths.
- Clean up games from any selected Steam collection **without running a full folder scan**, including folder size previews, total space to free, and wider/narrower delete path adjustment.
- Back up `shortcuts.vdf` before shortcut deletion and automatically remove deleted shortcuts from all Steam collections.
- Storage groups and space-recovery mode with 6-hour size caching and targeted cache invalidation on delete.
- Internal SSD vs SD/removable storage summaries with multi-select space recovery.
- Korean, Japanese and English UI localization.

## Build

On Steam Deck:

```bash
./build-release.sh
```

The script builds the frontend and creates:

```text
out/LibraryDoctor-v<VERSION>.zip
```

It does **not** install the plugin or restart Decky.

## Automatic GitHub Releases

Push a version tag matching `package.json`, for example:

```bash
git tag v0.21.0
git push origin v0.21.0
```

GitHub Actions will automatically:

1. Install dependencies.
2. Build the plugin.
3. Package the Decky ZIP.
4. Create a GitHub Release.
5. Attach `LibraryDoctor-v0.21.0.zip`.

The tag version must match the version in `package.json`.

## License

BSD-3-Clause.
