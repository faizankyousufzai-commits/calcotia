# Last Frontier - online updates

This folder is the update channel for the **Last Frontier** Godot game.
It lives inside the existing `calcotia` repository on purpose - there is
no separate updates repo. **Do not modify any Calcotia site file for
game updates.** Only files under `last-frontier/` belong to the game.

## Live manifest

```
https://raw.githubusercontent.com/faizankyousufzai-commits/calcotia/main/last-frontier/manifest.json
```

The game (`modules/updates/update_manager.gd`, autoload `UpdateManager`)
fetches this file at startup. Rules:

- **No key.** There is no key field, key check or key dialog anywhere.
- **Force APK update:** if `apk_version_code` in the manifest is higher
  than the installed build's version code, a non-dismissible dialog
  blocks the game until the new APK is downloaded and installed.
- **Data updates inside the APK:** if `data_version` is higher than the
  installed data version, the game offers to download the `.pck` data
  pack in-game (pause/resume supported), verifies size + SHA-256, mounts
  it and asks for a restart.
- **Offline fail-open:** if the manifest cannot be fetched or is invalid
  for any reason, the game plays normally. A forced update is only ever
  enforced from a manifest fetched successfully in that session.

## Manifest schema

All fields are required by the game's validator except `apk_size` and
`apk_sha256` (recommended anyway). All URLs must be `https://`.

| Field | Type | Meaning |
|---|---|---|
| `apk_version_code` | int | Latest APK version code. Higher than installed = forced update. |
| `apk_version_name` | string | Human version, e.g. `"1.0.1"`. |
| `apk_url` | string | Full https URL of the APK (GitHub Release asset). |
| `apk_size` | int | APK size in bytes (optional, verified if present). |
| `apk_sha256` | string | APK SHA-256 hex (optional, verified if present). |
| `apk_changelog` | string | Shown in the forced-update dialog. |
| `data_version` | int | Latest game-data version. Higher than installed = data update offered. |
| `data_url` | string | Full https URL of the `.pck` data pack (GitHub Release asset). |
| `data_size` | int | `.pck` size in bytes (verified). |
| `data_sha256` | string | `.pck` SHA-256 hex, 64 chars (verified, mandatory). |
| `data_changelog` | string | Shown in the data-update dialog. |

## Current state (v1.0.0 placeholder)

The manifest currently points at v1.0.0 with `apk_version_code: 1` and
`data_version: 1`, matching the first APK. Nothing is forced and no
data update is offered - players simply see "up to date". The
`data_size: 0` and all-zero `data_sha256` are placeholders for the
bundled data (never downloaded, because data v1 is already inside the
APK). They **must** be replaced with the real `.pck` size and SHA-256
before `data_version` is ever raised above 1.

## Publishing a new version (e.g. v1.0.1)

Order matters - assets first, manifest last, so players never see a
manifest pointing at a file that is not uploaded yet.

1. Build the APK with the new version code/name in the Android export
   preset, and bump `CURRENT_APK_VERSION_CODE` /
   `CURRENT_APK_VERSION_NAME` / `CURRENT_DATA_VERSION` in
   `update_manager.gd` to match. Sign with the same permanent keystore
   so it installs over the old version without losing game data.
2. Create a GitHub Release on **this** repo with a tag prefixed
   `last-frontier-`, e.g. `last-frontier-v1.0.1`. Upload the APK and,
   for a data update, the `data_v<N>.pck` pack as release assets.
3. Verify both asset URLs download correctly.
4. Compute size and SHA-256 of the exact uploaded files.
5. Update `last-frontier/manifest.json` with the new version codes,
   URLs, sizes, hashes and changelogs, and commit it to `main`.
6. Fetch the raw manifest URL and confirm the new JSON is live
   (raw.githubusercontent.com caches for about 5 minutes; the game
   adds a cache-buster query, so players see it immediately).
7. Test on a phone with the previous APK installed: forced-update
   dialog, download progress/pause/resume, installer opening, and the
   data-update flow if `data_version` changed.
