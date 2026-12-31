#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- A maintainer script without an Effect runtime.
/**
 * Derives the icon sizes and mobile artwork that the app needs from the two Not Codex sources: the
 * 1024 px channel icons in `assets/` and the outline of the mark in the web client. Run it after a
 * change to one of them:
 *
 *   node scripts/brand/derive-icons.ts
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import sharp from "sharp";

import { NOT_CODEX_CORE_WORDMARK_PATH as MARK } from "../../apps/web/src/components/notCodexWordmarkPath.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");
const at = (path: string) => {
  const file = NodePath.join(root, path);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  return file;
};

const CHANNEL_ICONS = [
  { source: "assets/prod/black-universal-1024.png", target: "assets/prod/notcodex-black-web-icon" },
  {
    source: "assets/nightly/nightly-universal-1024.png",
    target: "assets/nightly/nightly-web-icon",
  },
  { source: "assets/dev/blueprint-universal-1024.png", target: "assets/dev/blueprint-web-icon" },
];

/** The mark alone, `height` pixels high and centered in a `width` by `canvas` image. */
const mark = (color: string, height: number, width: number, canvas = width) => {
  // The outline spans 38.1 to 87.15 and 37 to 93.96 in its own coordinates.
  const scale = height / 56.96;
  const x = width / 2 - 62.625 * scale;
  const y = canvas / 2 - 65.48 * scale;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${canvas}">` +
      `<path transform="translate(${x} ${y}) scale(${scale})" fill="${color}" d="${MARK}"/></svg>`,
  );
};

for (const { source, target } of CHANNEL_ICONS) {
  for (const size of [192, 512]) {
    await sharp(at(source))
      .resize(size, size)
      .png()
      .toFile(at(`${target}-${size}x${size}.png`));
  }
}

const mobile = "apps/mobile/assets";
// Android shows the middle 288 of 432 pixels of an adaptive icon.
for (const file of [
  `${mobile}/android-icon-foreground.png`,
  `${mobile}/android-icon-mark.png`,
  "apps/mobile-nitro/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
]) {
  await sharp(mark("#ffffff", 184, 432))
    .png()
    .toFile(at(file));
}
await sharp(mark("#ffffff", 72, 96))
  .png()
  .toFile(at(`${mobile}/android-notification-icon.png`));
for (const [channel, background] of [
  ["dev", "#347FF8"],
  ["nightly", "#111533"],
] as const) {
  await sharp({ create: { width: 432, height: 432, channels: 3, background } })
    .png()
    .toFile(at(`${mobile}/android-icon-background-${channel}.png`));
}

// The welcome animation draws a 640 x 380 scene at three times its size. The launch splash is its
// first frame and welcome.jpg its last. Positions come from client-runtime's welcomeMotion.ts.
const SCENE = { width: 1920, height: 1140 };
const layer = async (path: string, opacity: number) => {
  const image = sharp(at(path)).ensureAlpha();
  return opacity === 1
    ? image.png().toBuffer()
    : image
        .composite([
          {
            input: Buffer.from([0, 0, 0, Math.round(opacity * 255)]),
            raw: { width: 1, height: 1, channels: 4 },
            tile: true,
            blend: "dest-in",
          },
        ])
        .png()
        .toBuffer();
};
const scene = async (
  background: string,
  layers: { input: Buffer; left: number; top: number }[],
) => {
  // Layers can reach below the scene, so draw on a taller canvas and cut it.
  const drawn = await sharp({
    create: { width: SCENE.width, height: SCENE.height + 200, channels: 3, background },
  })
    .composite(layers)
    .png()
    .toBuffer();
  return sharp(drawn).extract({ left: 0, top: 0, ...SCENE });
};
for (const { theme, directory, background, color } of [
  { theme: "dark", directory: `${mobile}/welcome-motion`, background: "#000000", color: "#ffffff" },
  {
    theme: "light",
    directory: `${mobile}/welcome-motion/light`,
    background: "#ffffff",
    color: "#18181b",
  },
]) {
  const markLayer = await sharp(mark(color, 270, 420, 324))
    .png()
    .toBuffer();
  await sharp(markLayer).toFile(at(`${directory}/mark.png`));
  const markAt = (y: number) => ({ input: markLayer, left: 750, top: (y - 54) * 3 });

  const splash = await scene(background, [
    { input: await layer(`${directory}/horizon.jpg`, 0.28), left: 0, top: 96 },
    markAt(168),
  ]);
  await splash.png().toFile(at(`${mobile}/splash/welcome-${theme}.png`));
  if (theme === "light") continue;
  const last = await scene(background, [
    { input: await layer(`${directory}/horizon.jpg`, 1), left: 0, top: 0 },
    { input: await layer(`${directory}/orbits.png`, 1), left: 0, top: 0 },
    markAt(136),
  ]);
  await last.jpeg({ quality: 88, progressive: true }).toFile(at(`${mobile}/welcome.jpg`));
}
