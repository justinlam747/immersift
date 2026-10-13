import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';

test('restores a ready preview after a desktop-only stream outage and revokes the session on disconnect', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const pairing = await page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts', { phoneCamera } = await import(path);
    await phoneCamera.pair(); return phoneCamera.get().pairing;
  });
  const phone = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${pairing.code}`);
  let sequence = 0, frames = 0, configurations = 0;
  phone.on('message', (data, binary) => {
    if (binary) frames++;
    else if (JSON.parse(data.toString()).type === 'preview-config') configurations++;
  });
  await once(phone, 'open');
  const timer = setInterval(() => {
    if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
      tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
  }, 34);
  const state = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get(); });
  try {
    await expect.poll(async () => (await state()).tracking).toBe('normal');
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg'); });
    phone.send(JSON.stringify({ type: 'preview-ready', version: 1 }));
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.align(); });
    await expect.poll(() => frames).toBeGreaterThan(0);
    const before = configurations;
    await page.evaluate(async id => { await fetch(`/api/test/phone/${id}/interrupt-stream`, { method: 'POST' }); }, pairing.id);
    await expect.poll(async () => (await state()).connected).toBe(false);
    expect((await state()).pairing.id).toBe(pairing.id);
    expect((await state()).aligned).toBe(false); expect(phone.readyState).toBe(WebSocket.OPEN);
    await expect.poll(async () => (await state()).connected, { timeout: 15000 }).toBe(true);
    await expect.poll(() => configurations).toBeGreaterThan(before);
    const previousFrames = frames;
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.align(); });
    await expect.poll(() => frames).toBeGreaterThan(previousFrames);
    const closed = once(phone, 'close');
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
    await closed; expect((await state()).pairing).toBeNull();
  } finally { clearInterval(timer); phone.close(); }
});
