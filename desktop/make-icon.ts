/**
 * Draws the app's icons (assets/icon.ico and assets/icon.png) from the dashboard's own mark, web/public/favicon.svg, with Electron
 * itself: no other package is needed. Run it again, from this folder, when the mark changes:
 *
 *   node_modules/.bin/electron make-icon.ts
 *
 * The mark is drawn in the dark theme's accent on a dark rounded square, so that it reads on a light taskbar as on a dark one.
 */
import { app, BrowserWindow } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = dirname(fileURLToPath(import.meta.url));
const favicon = readFileSync(join(folder, "../web/public/favicon.svg"), "utf8");
const viewBox = /viewBox="0 0 (\d+) \1"/.exec(favicon)?.[1];
const mark = /<path d="([^"]+)"/.exec(favicon)?.[1];
const accent = /prefers-color-scheme:dark\)\{path\{fill:(#[0-9a-f]{6})\}/i.exec(favicon)?.[1];
if (!viewBox || !mark || !accent) throw new Error("web/public/favicon.svg is not the mark this script knows how to read.");

/** The sizes Windows asks an .ico for: title bar and lists, taskbar, desktop. */
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const PNG_SIZE = 512;

function drawing(size: number): string {
  const side = Number(viewBox);
  // The square has the mark's own margin around it, so the mark stays large at 16 pixels.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${side} ${side}">`
    + `<rect width="${side}" height="${side}" rx="${side * 0.22}" fill="#0b0a10"/>`
    + `<path fill="${accent}" fill-rule="evenodd" d="${mark}" transform="translate(${side * 0.05} ${side * 0.05}) scale(0.9)"/></svg>`;
}

/** An .ico is a short table followed by the pictures, which may be PNG files as they are. */
function ico(pictures: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * pictures.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pictures.length, 4);
  let offset = header.length;
  pictures.forEach(({ size, png }, index) => {
    const at = 6 + 16 * index;
    // 256 is written as 0.
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pictures.map(picture => picture.png)]);
}

void app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await window.loadURL("data:text/html,<!doctype html>");
  const render = async (size: number): Promise<Buffer> => {
    const source = `data:image/svg+xml;base64,${Buffer.from(drawing(size)).toString("base64")}`;
    const picture: string = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = ${size};
        canvas.getContext("2d").drawImage(image, 0, 0, ${size}, ${size});
        resolve(canvas.toDataURL("image/png"));
      };
      image.onerror = () => reject(new Error("The mark could not be drawn."));
      image.src = ${JSON.stringify(source)};
    })`);
    return Buffer.from(picture.slice(picture.indexOf(",") + 1), "base64");
  };
  const assets = join(folder, "assets");
  mkdirSync(assets, { recursive: true });
  const pictures = [];
  for (const size of SIZES) pictures.push({ size, png: await render(size) });
  writeFileSync(join(assets, "icon.ico"), ico(pictures));
  writeFileSync(join(assets, "icon.png"), await render(PNG_SIZE));
  app.quit();
}).catch(error => { console.error(error instanceof Error ? error.message : error); app.exit(1); });
