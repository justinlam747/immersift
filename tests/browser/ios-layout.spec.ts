import { expect, test, type Locator, type Page } from '@playwright/test';

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function metrics(page: Page) {
  return page.locator('.phone').evaluate(element => {
    const style = getComputedStyle(element);
    const scale = element.getBoundingClientRect().width / (element as HTMLElement).offsetWidth;
    return {
      scale,
      top: parseFloat(style.getPropertyValue('--safe-top')) * scale,
      leading: parseFloat(style.getPropertyValue('--safe-leading')) * scale,
      trailing: parseFloat(style.getPropertyValue('--safe-trailing')) * scale,
      bottom: parseFloat(style.getPropertyValue('--safe-bottom')) * scale,
    };
  });
}

async function expectPairingLayout(page: Page) {
  const screen = await bounds(page.locator('#page-1'));
  const camera = await bounds(page.locator('.pairing-camera'));
  const sidebar = await bounds(page.locator('.pairing-content'));
  const safe = await metrics(page);
  expect(camera.height).toBeCloseTo(screen.height, 1);
  expect(camera.x + camera.width).toBeCloseTo(sidebar.x, 1);
  expect(sidebar.width).toBeCloseTo(280 * safe.scale, 1);
  for (const selector of ['.pairing-content .wordmark', '.pairing-instruction', '#manual']) {
    const control = await bounds(page.locator(selector));
    expect(control.x).toBeGreaterThanOrEqual(sidebar.x + 11 * safe.scale);
    expect(control.x + control.width).toBeLessThanOrEqual(screen.x + screen.width - Math.max(11 * safe.scale, safe.trailing));
  }
  expect((await bounds(page.locator('#manual'))).height).toBeCloseTo(44 * safe.scale, 1);
  await expect(page.getByRole('button', { name: 'Scan code', exact: true })).toHaveCount(0);
  await expect(page.locator('.scanner-caption')).toHaveText('Scanning…');
}

async function expectCameraZoomLayout(page: Page) {
  const camera = await bounds(page.locator('.camera-main'));
  const zoom = await bounds(page.locator('#zoom-control'));
  const badge = await bounds(page.getByRole('button', { name: 'Show zoom dial', exact: true }));
  const readouts = await bounds(page.locator('.viewfinder-bottom'));
  const safe = await metrics(page);
  const minimized = await page.locator('.phone').evaluate(element => element.classList.contains('sidebar-minimized'));
  const trailing = minimized ? safe.trailing : 0;
  const availableTop = camera.y + safe.top + 56 * safe.scale;
  const availableBottom = camera.y + camera.height - safe.bottom - (minimized ? 96 : 32) * safe.scale;
  expect(zoom.x).toBeGreaterThan(camera.x + camera.width / 2);
  expect(zoom.x + zoom.width).toBeLessThanOrEqual(camera.x + camera.width - trailing + .1);
  expect(zoom.y).toBeGreaterThanOrEqual(availableTop - .1);
  expect(zoom.y + zoom.height).toBeLessThanOrEqual(availableBottom + .1);
  expect(zoom.y + zoom.height).toBeLessThan(readouts.y);
  expect(zoom.width).toBeLessThanOrEqual(160 * safe.scale + .1);
  expect(zoom.height).toBeLessThanOrEqual(280 * safe.scale + .1);
  expect(badge.x + badge.width).toBeCloseTo(camera.x + camera.width - trailing - 12 * safe.scale, 1);
  expect(badge.y + badge.height / 2).toBeCloseTo((availableTop + availableBottom) / 2, 1);
  if (minimized) {
    const transport = await bounds(page.locator('.recording-controls'));
    expect(zoom.y + zoom.height).toBeLessThanOrEqual(transport.y - 11 * safe.scale);
  }
  await expect(page.locator('.record-rail #zoom')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show zoom dial', exact: true })).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Camera zoom', exact: true })).toHaveCount(1);
}

async function swipeScene(page: Page, millimeters: number, axis: 'horizontal' | 'vertical' = 'horizontal') {
  const camera = await bounds(page.locator('.camera-main'));
  const safe = await metrics(page);
  const start = { x: camera.x + camera.width / 2, y: camera.y + camera.height * .5 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const travel = millimeters * 6 * safe.scale;
  await page.mouse.move(start.x + (axis === 'horizontal' ? travel : 0), start.y - (axis === 'vertical' ? travel : 0), { steps: 8 });
  await page.mouse.up();
}

async function expectCameraLayout(page: Page) {
  const screen = await bounds(page.locator('#page-2'));
  const camera = await bounds(page.locator('.camera-main'));
  const rail = await bounds(page.locator('.record-rail'));
  const safe = await metrics(page);
  await expect(page.getByRole('button', { name: 'Set starting pose', exact: true })).toBeInViewport();
  expect(camera.y).toBeCloseTo(screen.y, 1);
  expect(camera.height).toBeCloseTo(screen.height, 1);
  expect(await bounds(page.locator('#viewfinder'))).toEqual(camera);
  expect(await bounds(page.locator('.grid-overlay'))).toEqual(camera);
  expect(camera.x + camera.width).toBeCloseTo(rail.x, 1);
  expect(rail.width).toBeCloseTo(280 * safe.scale, 1);
  const back = await bounds(page.getByRole('button', { name: 'Back to pairing' }));
  expect(back.x - screen.x).toBeCloseTo(safe.leading + 12 * safe.scale, 1);
  const label = await bounds(page.locator('.viewfinder-top'));
  expect(label.y + label.height / 2).toBeCloseTo(back.y + back.height / 2, 1);
  const bottom = await bounds(page.locator('.viewfinder-bottom'));
  expect(screen.y + screen.height - bottom.y - bottom.height).toBeCloseTo(safe.bottom + 12 * safe.scale, 1);
  for (const selector of ['#role', '#speed', '#turn-response', '#aperture', '#record']) {
    const control = await bounds(page.locator(selector));
    expect(control.x).toBeGreaterThanOrEqual(rail.x + 19 * safe.scale);
    expect(control.x + control.width).toBeLessThanOrEqual(screen.x + screen.width - Math.max(19 * safe.scale, safe.trailing));
    if (selector === '#record') continue;
    const leadingGap = control.x - rail.x;
    const trailingGap = screen.x + screen.width - control.x - control.width - Math.max(0, safe.trailing - 20 * safe.scale);
    // Controls use the full usable sidebar, with balanced edges rather than a dead strip.
    expect(Math.abs(leadingGap - trailingGap)).toBeLessThanOrEqual(1.1 * safe.scale);
  }
  const transport = await bounds(page.locator('.transport'));
  expect(Math.abs((transport.x - rail.x) - (screen.x + screen.width - transport.x - transport.width - Math.max(0, safe.trailing - 20 * safe.scale)))).toBeLessThanOrEqual(1.1 * safe.scale);
  await expectCameraZoomLayout(page);
  // Aspect fill reaches every pane edge; the source and full export stay 16:9.
  await expect(page.locator('#scene svg')).toHaveAttribute('preserveAspectRatio', 'xMidYMid slice');
  const source = await page.locator('#scene svg').evaluate(element => {
    const matrix = (element as SVGSVGElement).getScreenCTM()!;
    const first = new DOMPoint(0, 0).matrixTransform(matrix);
    const last = new DOMPoint(720, 405).matrixTransform(matrix);
    return { left: first.x, top: first.y, right: last.x, bottom: last.y };
  });
  expect(source.left).toBeLessThanOrEqual(camera.x + .5);
  expect(source.right).toBeGreaterThanOrEqual(camera.x + camera.width - .5);
  expect(source.top).toBeLessThanOrEqual(camera.y + .5);
  expect(source.bottom).toBeGreaterThanOrEqual(camera.y + camera.height - .5);
  expect((source.right - source.left) / (source.bottom - source.top)).toBeCloseTo(16 / 9, 3);
}

const pair = (page: Page) => page.getByRole('button', { name: 'Pair with sample studio' }).click();
async function setRange(page: Page, id: string, value: string) {
  await page.locator(`#${id}`).evaluate((element, next) => {
    (element as HTMLInputElement).value = next;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

for (const size of ['standard', 'large', 'extra-large']) {
  test(`landscape ${size} scans on load and fills the camera height with a stable sidebar`, async ({ page }) => {
    await page.goto('/ios-layout.html');
    await page.getByLabel('Preview size').selectOption(size);
    await expectPairingLayout(page);
    const railWidth = (await bounds(page.locator('.pairing-content'))).width;
    if (size === 'extra-large') await page.locator('.phone').screenshot({ path: 'test-results/ios-pairing-auto-scan.png' });
    await pair(page);
    await expectCameraLayout(page);
    expect((await bounds(page.locator('.record-rail'))).width).toBeCloseTo(railWidth, 1);
    if (size === 'extra-large') await page.locator('.phone').screenshot({ path: 'test-results/ios-camera-safe-area.png' });
  });
}

test('the selected phone scales into a narrow desktop panel without hiding the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 550, height: 800 });
  await page.goto('/ios-layout.html');
  await page.getByLabel('Preview size').selectOption('extra-large');
  await expectPairingLayout(page);
  await pair(page);
  await expectCameraLayout(page);
  const phone = await bounds(page.locator('.phone'));
  expect(phone.width).toBeCloseTo(494, 1);
  expect(phone.x + phone.width).toBeLessThanOrEqual(550);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(550);
});

test('minimizing preserves settings and leaves recording transport usable in the safe area', async ({ page }) => {
  await page.goto('/ios-layout.html');
  const railWidth = (await bounds(page.locator('.pairing-content'))).width;
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await expect(page.locator('.pairing-content')).toBeHidden();
  expect((await bounds(page.locator('.pairing-camera'))).width).toBeCloseTo((await bounds(page.locator('#page-1'))).width, 1);
  await pair(page);
  await page.getByRole('button', { name: 'Restore sidebar' }).click();
  await setRange(page, 'turn-response', '0.35');
  await expect(page.locator('#turn-response-value')).toHaveText('35%');
  await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
  await page.getByRole('button', { name: 'Record take', exact: true }).click();
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await expect(page.locator('.record-rail')).toBeHidden();
  expect(await bounds(page.locator('.camera-main'))).toEqual(await bounds(page.locator('#page-2')));
  const screen = await bounds(page.locator('#page-2'));
  const transport = await bounds(page.locator('.recording-controls'));
  const safe = await metrics(page);
  expect(screen.x + screen.width - transport.x - transport.width).toBeCloseTo(safe.trailing + 12, 1);
  expect(screen.y + screen.height - transport.y - transport.height).toBeCloseTo(safe.bottom + 12, 1);
  await expectCameraZoomLayout(page);
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await expect(page.locator('#take-status')).toBeHidden();
  await expect(page.getByText('Take paused', { exact: true })).toHaveCount(0);
  const frozenTime = await page.locator('#timecode').textContent();
  await page.waitForTimeout(300);
  await expect(page.locator('#timecode')).toHaveText(frozenTime!);
  await expect(page.locator('#speed')).toBeDisabled();
  expect(await bounds(page.locator('.recording-controls'))).toEqual(transport);
  await page.getByRole('button', { name: 'Resume take', exact: true }).click();
  await expect(page.locator('#take-status')).toBeVisible();
  await expect(page.locator('#take-status')).toHaveText('REC');
  await expect(page.locator('#timecode')).not.toHaveText(frozenTime!);
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await page.getByRole('button', { name: 'Finish take', exact: true }).click();
  await expect(page.locator('#page-3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep take' })).toBeVisible();
  expect((await bounds(page.locator('.review-copy'))).width).toBeCloseTo(railWidth, 1);
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await expect(page.locator('.review-copy')).toBeHidden();
  await page.getByRole('button', { name: 'Restore sidebar' }).click();
  expect((await bounds(page.locator('.review-copy'))).width).toBeCloseTo(railWidth, 1);
  await page.getByRole('button', { name: 'Try another take' }).click();
  await expect(page.locator('#turn-response')).toHaveValue('0.35');
  expect((await bounds(page.locator('.record-rail'))).width).toBeCloseTo(railWidth, 1);
});

test('scene swipes reveal the themed right-edge dial, change zoom and then dismiss it', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  const toggle = page.getByRole('button', { name: 'Show zoom dial', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await swipeScene(page, 10);
  await expect(page.locator('#zoom')).toHaveValue('45');
  await expect(page.locator('#zoom-value')).toHaveText('45 mm');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expectCameraZoomLayout(page);
  expect(await page.locator('#scene').evaluate(element => (element as HTMLElement).style.getPropertyValue('--zoom'))).toBe(String(45 / 35));
  await page.locator('.phone').screenshot({ path: 'test-results/ios-camera-zoom-dial.png' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 3000 });
  await swipeScene(page, -5, 'vertical');
  await expect(page.locator('#zoom')).toHaveValue('40');
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await swipeScene(page, 5);
  await expect(page.locator('#zoom')).toHaveValue('45');
  await expectCameraZoomLayout(page);
  await page.locator('.phone').screenshot({ path: 'test-results/ios-camera-zoom-dial-minimized.png' });
});

test('zoom dial supports keyboard adjustment and stays locked throughout a take', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  const toggle = page.getByRole('button', { name: 'Show zoom dial', exact: true });
  const zoom = page.getByRole('slider', { name: 'Camera zoom', exact: true });
  await toggle.focus();
  await toggle.press('Tab');
  await expect(zoom).toBeFocused();
  await zoom.press('ArrowRight');
  await expect(zoom).toHaveValue('36');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#zoom-value')).toHaveText('36 mm');
  await expect(page.locator('#lens-readout')).toHaveText('36 mm');
  expect(await page.locator('#scene').evaluate(element => (element as HTMLElement).style.getPropertyValue('--zoom'))).toBe(String(36 / 35));
  await zoom.blur();
  await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await expectCameraZoomLayout(page);
  await zoom.focus();
  await zoom.press('ArrowRight');
  await expect(zoom).toHaveValue('37');
  await zoom.blur();
  await page.getByRole('button', { name: 'Record take', exact: true }).click();
  await expect(zoom).toBeDisabled();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await swipeScene(page, 5);
  await expect(zoom).toHaveValue('37');
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await expect(zoom).toBeDisabled();
  await expect(toggle).toBeDisabled();
  await page.getByRole('button', { name: 'Finish take', exact: true }).click();
  await page.getByRole('button', { name: 'Try another take' }).click();
  await expect(zoom).toBeEnabled();
  await expect(zoom).toHaveValue('37');
});

test('dial clamps lens limits and mode changes cancel an in-progress swipe', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  await swipeScene(page, 40);
  await expect(page.locator('#zoom')).toHaveValue('70');
  await swipeScene(page, -50);
  await expect(page.locator('#zoom')).toHaveValue('24');
  const camera = await bounds(page.locator('.camera-main'));
  const safe = await metrics(page);
  const start = { x: camera.x + camera.width / 2, y: camera.y + camera.height * .25 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60 * safe.scale, start.y, { steps: 5 });
  await expect(page.locator('#zoom')).toHaveValue('34');
  await page.getByLabel('Phone mode').selectOption('pov');
  await expect(page.locator('#zoom-control')).toBeHidden();
  await page.getByLabel('Phone mode').selectOption('camera');
  await page.mouse.move(start.x + 120 * safe.scale, start.y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#zoom')).toHaveValue('34');
  await expect(page.getByRole('button', { name: 'Show zoom dial', exact: true })).toHaveAttribute('aria-expanded', 'false');
});

test('recording footer stays pinned and review fills the height with safe playback controls', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  const footer = await bounds(page.locator('.recording-controls'));
  await page.getByText('Camera settings', { exact: true }).click();
  await page.locator('.sidebar-settings').evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await page.locator('.sidebar-settings').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await bounds(page.locator('.recording-controls'))).toEqual(footer);
  await expect(page.locator('#pause')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Finish take' })).toBeHidden();
  await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
  await page.getByRole('button', { name: 'Record take', exact: true }).click();
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await page.getByRole('button', { name: 'Finish take', exact: true }).click();
  const screen = await bounds(page.locator('#page-3'));
  const preview = await bounds(page.locator('.review-preview'));
  const sidebar = await bounds(page.locator('.review-copy'));
  expect(preview.height).toBeCloseTo(screen.height, 1);
  expect(preview.x + preview.width).toBeCloseTo(sidebar.x, 1);
  await expect(page.locator('#review-shot svg')).toHaveAttribute('preserveAspectRatio', 'xMidYMid slice');
  const scrub = await bounds(page.locator('.review-scrub'));
  expect(scrub.x - screen.x).toBeCloseTo(12, 1);
  expect(screen.y + screen.height - scrub.y - scrub.height).toBeCloseTo(12, 1);
  const keep = await bounds(page.getByRole('button', { name: 'Keep take' }));
  expect(screen.x + screen.width - keep.x - keep.width).toBeCloseTo(20, 1);
  await page.locator('.phone').screenshot({ path: 'test-results/ios-review-padding.png' });
});

test('capture settings lock during a take and the sidebar omits preview settings', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  await page.getByLabel('Phone mode').selectOption('pov');
  await page.getByText('POV settings', { exact: true }).click();
  await page.getByLabel('Hand tracking').check();
  await page.getByLabel('Tracked hand').selectOption('Right');
  await page.getByText('Recording settings', { exact: true }).click();
  await page.getByLabel('Save key every').selectOption('5');
  await page.getByLabel('Interpolation').selectOption('smooth');
  await expect(page.getByText('Preview settings', { exact: true })).toHaveCount(0);
  await expect(page.locator('#preview-mode, #preview-quality, #preview-fps')).toHaveCount(0);
  await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
  await page.getByRole('button', { name: 'Record take', exact: true }).click();
  for (const id of ['speed','turn-response','zoom','aperture','exposure','focus','role','horizontal-assist','key-interval','interpolation','hand-tracking','tracked-hand','idle-threshold','jog-threshold']) {
    await expect(page.locator(`#${id}`)).toBeDisabled();
  }
  await expect(page.locator('#fps-readout')).toHaveText('30 fps');
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await expect(page.getByLabel('Phone mode')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Set starting pose', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Finish take', exact: true }).click();
  await page.getByRole('button', { name: 'Try another take' }).click();
  await expect(page.locator('#turn-response')).toBeEnabled();
  await expect(page.getByLabel('Save key every')).toHaveValue('5');
  await expect(page.getByLabel('Tracked hand')).toHaveValue('Right');
});

test('Camera and POV switch in place, require realignment, and retain each mode’s settings', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  const mode = page.getByLabel('Phone mode');
  const record = page.getByRole('button', { name: 'Record take', exact: true });
  const align = page.getByRole('button', { name: 'Set starting pose', exact: true });
  await expect(mode).toBeVisible();
  await expect(mode).toHaveCount(1);
  await expect(record).toBeDisabled();
  await setRange(page, 'zoom', '52');
  await setRange(page, 'aperture', '6');
  await setRange(page, 'speed', '2');
  await align.click();
  await expect(record).toBeEnabled();

  await mode.selectOption('pov');
  await expect(page.locator('#mode-readout')).toHaveText('Character POV');
  await expect(record).toBeDisabled();
  await expect(page.locator('#alignment-note')).toBeVisible();
  await expect(page.locator('#zoom-control')).toBeHidden();
  await expect(page.locator('#depth-control')).toBeHidden();
  await expect(page.locator('#camera-settings')).toBeVisible();
  await page.getByText('Camera settings', { exact: true }).click();
  await expect(page.locator('#exposure-control')).toBeHidden();
  await expect(page.locator('#focus-control')).toBeHidden();
  await expect(page.getByLabel('Horizontal assist')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Toggle composition grid' })).toBeVisible();
  await expect(page.locator('#pov-settings')).toBeVisible();
  await expect(page.locator('#lens-readout')).toBeHidden();
  expect(await page.locator('#scene').evaluate(element => (element as HTMLElement).style.getPropertyValue('--zoom'))).toBe('1');
  await page.getByText('POV settings', { exact: true }).click();
  await page.getByLabel('Hand tracking').check();
  await page.getByLabel('Tracked hand').selectOption('Right');
  await page.getByRole('button', { name: 'Minimize sidebar' }).click();
  await page.getByRole('button', { name: 'Restore sidebar' }).click();
  await expect(mode).toHaveValue('pov');
  await expect(page.locator('#speed')).toHaveValue('2');
  await expect(page.getByLabel('Hand tracking')).toBeChecked();
  await expect(page.getByLabel('Tracked hand')).toHaveValue('Right');

  await mode.selectOption('camera');
  await expect(page.locator('#mode-readout')).toHaveText('Camera A');
  await expect(page.locator('#zoom-control')).toBeVisible();
  await expect(page.locator('#depth-control')).toBeVisible();
  await expect(page.locator('#camera-settings')).toBeVisible();
  await expect(page.locator('#exposure-control')).toBeVisible();
  await expect(page.locator('#focus-control')).toBeVisible();
  await expect(page.locator('#pov-settings')).toBeHidden();
  await expect(page.locator('#zoom')).toHaveValue('52');
  await expect(page.locator('#aperture')).toHaveValue('6');
  await expect(record).toBeDisabled();
  await align.click();
  await expect(record).toBeEnabled();

  await mode.selectOption('pov');
  await expect(record).toBeDisabled();
  await expect(page.getByLabel('Hand tracking')).toBeChecked();
  await expect(page.getByLabel('Tracked hand')).toHaveValue('Right');
  await align.click();
  await record.click();
  await expect(mode).toBeDisabled();
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await expect(mode).toBeDisabled();
  await page.getByRole('button', { name: 'Finish take', exact: true }).click();
  await expect(page.locator('#take-title')).toHaveText('Take 01 · Character POV');
  await expect(page.locator('#summary-lens-row')).toBeHidden();
  await expect(page.locator('#summary-motion')).toHaveText('2×');
  await page.getByRole('button', { name: 'Try another take' }).click();
  await expect(mode).toBeEnabled();
  await expect(mode).toHaveValue('pov');
  await mode.selectOption('camera');
  await expect(record).toBeDisabled();
  await expect(page.locator('#zoom')).toHaveValue('52');
});

test('manual pairing remains available beside the active scanner', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await page.getByRole('button', { name: 'Enter manually' }).click();
  await page.getByLabel('Computer address').fill('192.168.1.10:3001');
  await page.getByLabel('Pairing code', { exact: true }).fill('12345678');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('#page-2')).toBeVisible();
});

test('settings sections leave space around their controls without moving the recording footer', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await pair(page);
  const footer = await bounds(page.locator('.recording-controls'));
  const safe = await metrics(page);
  for (const [name, selector] of [['Camera settings', '#exposure'], ['Recording settings', '#key-interval']]) {
    const section = page.locator('details').filter({ has: page.getByText(name, { exact: true }) });
    await section.locator('summary').click();
    const card = await bounds(section);
    const control = await bounds(page.locator(selector));
    expect(control.x - card.x).toBeGreaterThanOrEqual(15 * safe.scale);
    expect(card.x + card.width - control.x - control.width).toBeGreaterThanOrEqual(15 * safe.scale);
    expect(await bounds(page.locator('.recording-controls'))).toEqual(footer);
    await section.locator('summary').click();
  }
});

test.describe('landscape touch browser', () => {
  test.use({ viewport: { width: 956, height: 440 }, isMobile: true, hasTouch: true });

  test('fills the phone viewport and keeps controls inside notch and home-indicator padding', async ({ page }) => {
    await page.goto('/ios-layout.html');
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
    // Chromium has zero hardware insets; supply the physical safe-area fixture.
    await page.locator('.phone').evaluate(element => {
      const phone = element as HTMLElement;
      phone.style.setProperty('--safe-leading', '62px');
      phone.style.setProperty('--safe-trailing', '62px');
      phone.style.setProperty('--safe-bottom', '21px');
    });
    expect(await bounds(page.locator('.phone'))).toEqual({ x: 0, y: 0, width: 956, height: 440 });
    await expectPairingLayout(page);
    await pair(page);
    await expectCameraLayout(page);
    await page.getByRole('button', { name: 'Minimize sidebar' }).click();
    await expectCameraZoomLayout(page);
    expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))).toEqual({ width: 956, height: 440 });
  });

  test('touch swipes adjust the dial and cancellation ends the gesture cleanly', async ({ page }) => {
    await page.goto('/ios-layout.html');
    await pair(page);
    const camera = await bounds(page.locator('.camera-main'));
    const start = { x: camera.x + camera.width / 2, y: camera.y + camera.height * .25 };
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + 60, y: start.y }] });
    await expect(page.locator('#zoom')).toHaveValue('45');
    await expect(page.getByRole('button', { name: 'Show zoom dial', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(page.getByRole('button', { name: 'Show zoom dial', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y + 30 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('#zoom')).toHaveValue('40');
    expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual({ x: 0, y: 0 });
    await touch.detach();
  });
});
