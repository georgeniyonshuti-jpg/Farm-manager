import sharp from "sharp";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(__dirname, "..", "public");
/** Master mark: real vector tile (not the old PNG-in-SVG wrapper). */
const src = path.join(pub, "icon.svg");
if (!fs.existsSync(src)) {
  throw new Error("Missing web/public/icon.svg");
}

await sharp(src).resize(192, 192).png().toFile(path.join(pub, "pwa-192.png"));
await sharp(src).resize(512, 512).png().toFile(path.join(pub, "pwa-512.png"));
await sharp(src).resize(192, 192).png().toFile(path.join(pub, "icon-192.png"));
await sharp(src).resize(512, 512).png().toFile(path.join(pub, "icon-512.png"));
await sharp(src).resize(180, 180).png().toFile(path.join(pub, "apple-touch-icon.png"));
await sharp(src).resize(512, 512).png().toFile(path.join(pub, "logo.png"));
// Full-bleed tile already fills the canvas — maskable copy is the same art.
await sharp(src).resize(512, 512).png().toFile(path.join(pub, "pwa-maskable-512.png"));

console.log("Wrote PWA/favicon rasters from icon.svg");
