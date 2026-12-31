# Brand assets

These files are the Not Codex identity. The MIT license does not cover them. See [TRADEMARKS.md](../TRADEMARKS.md).

- `not-codex-original-lockup.png` and `not-codex-original-mark.png` are the source drawings.
- `prod/`, `nightly/` and `dev/` hold the icons for each channel. `scripts/lib/brand-assets.ts` maps them to the apps.
- `node scripts/brand/derive-icons.ts` writes the sizes that the apps need and that are not drawn by hand.
- `app-icon.icon` is the Icon Composer project. `vp run icons:export` needs macOS with Icon Composer. Xcode can also compile it to `Assets.car`. We have no `Assets.car` yet, so macOS uses the `.icns` file, without tinted variants.
