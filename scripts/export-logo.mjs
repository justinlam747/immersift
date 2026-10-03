import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Shapes } from 'lucide-react';

// Rasterize the existing app mark and Manrope wordmark, rather than redesigning them.
const output = new URL('../public/branding/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 256 }, deviceScaleFactor: 2 });
  const mark = renderToStaticMarkup(createElement(Shapes, { size: 108, strokeWidth: 1.6 }));
  await page.setContent(`<html><head><style>
    @import url('https://fonts.googleapis.com/css2?family=Manrope:wght@700&display=swap');
    html, body { margin: 0; background: transparent; }
    .logo { width: 1280px; height: 256px; display: flex; align-items: center; justify-content: center;
      gap: 42px; font: 700 96px Manrope; letter-spacing: -3.6px; }
    svg { flex-shrink: 0; }
  </style></head><body><div class="logo">${mark}<span>composition</span></div></body></html>`);
  const fonts = await page.evaluate(async () => (await document.fonts.load('700 96px Manrope')).length);
  if (!fonts) throw new Error('Manrope failed to load. Retry with network access.');
  for (const color of ['black', 'white']) {
    await page.locator('.logo').evaluate((element, value) => { element.style.color = value; }, color);
    const path = fileURLToPath(new URL(`composition-${color}.png`, output));
    const png = await page.screenshot({ path, omitBackground: true });
    const valid = await page.evaluate(async ({ data, color }) => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let transparent = 0, solid = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] === 0) transparent++;
        if (pixels[i + 3] === 255 && pixels[i] === color && pixels[i + 1] === color && pixels[i + 2] === color) solid++;
      }
      return transparent > canvas.width * canvas.height / 2 && solid > 1000;
    }, { data: png.toString('base64'), color: color === 'white' ? 255 : 0 });
    if (!valid) throw new Error(`Invalid transparency or foreground color: ${path}`);
    console.log(`Verified transparent ${color} logo: ${path}`);
  }
} finally { await browser.close(); }
