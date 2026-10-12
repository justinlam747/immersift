import { expect, test, type Locator, type Page } from '@playwright/test';

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function expectPairingLayout(page: Page) {
  const screen = await bounds(page.locator('#page-1'));
  const camera = await bounds(page.locator('.pairing-camera'));
  const insets = await page.locator('.phone').evaluate(element => {
    const style = getComputedStyle(element);
    return {
      leading: parseFloat(style.getPropertyValue('--safe-leading')),
      trailing: parseFloat(style.getPropertyValue('--safe-trailing')),
    };
  });
  const usableWidth = screen.width - insets.leading - insets.trailing;
  // A 76px minimum rail can reduce the camera fraction slightly at smaller sizes.
  expect((camera.width - insets.leading) / usableWidth).toBeGreaterThanOrEqual(.89);
  expect((camera.width - insets.leading) / usableWidth).toBeLessThanOrEqual(.901);
  expect(camera.height).toBeCloseTo(screen.height, 1);
  for (const selector of ['.pairing-content .wordmark', '#scan', '#manual']) {
    const control = await bounds(page.locator(selector));
    expect(control.x).toBeGreaterThanOrEqual(camera.x + camera.width + 7.5);
    expect(control.x + control.width).toBeLessThanOrEqual(screen.x + screen.width - insets.trailing - 7.5);
  }
  expect((await bounds(page.locator('#scan'))).height).toBeGreaterThanOrEqual(44);
  expect((await bounds(page.locator('#manual'))).height).toBeGreaterThanOrEqual(44);
}

async function expectCameraLayout(page: Page) {
  const screen = await bounds(page.locator('#page-2'));
  const camera = await bounds(page.locator('.camera-main'));
  const viewfinder = await bounds(page.locator('#viewfinder'));
  const grid = await bounds(page.locator('.grid-overlay'));
  const rail = await bounds(page.locator('.record-rail'));
  expect(camera.y).toBeCloseTo(screen.y, 1);
  expect(camera.height).toBeCloseTo(screen.height, 1);
  expect(viewfinder).toEqual(camera);
  expect(grid.width / grid.height).toBeCloseTo(16 / 9, 3);
  expect(grid.x).toBeGreaterThanOrEqual(camera.x);
  expect(grid.x + grid.width).toBeLessThanOrEqual(rail.x + .5);
  expect(camera.x + camera.width).toBeCloseTo(rail.x, 1);

  const safe = await page.locator('.phone').evaluate(element => {
    const style = getComputedStyle(element);
    return {
      leading: parseFloat(style.getPropertyValue('--safe-leading')),
      trailing: parseFloat(style.getPropertyValue('--safe-trailing')),
      bottom: parseFloat(style.getPropertyValue('--safe-bottom')),
    };
  });
  const back = await bounds(page.getByRole('button', { name: 'Back to pairing' }));
  expect(back.x - screen.x).toBeCloseTo(safe.leading + 16, 1);
  const label = await bounds(page.locator('.viewfinder-top'));
  expect(label.y + label.height / 2).toBeCloseTo(back.y + back.height / 2, 1);
  const bottom = await bounds(page.locator('.viewfinder-bottom'));
  expect(screen.y + screen.height - bottom.y - bottom.height).toBeCloseTo(safe.bottom + 16, 1);
  for (const selector of ['#speed', '#zoom', '#aperture', '#record', '#pause']) {
    const control = await bounds(page.locator(selector));
    expect(control.x).toBeGreaterThanOrEqual(rail.x + 19);
    expect(control.x + control.width).toBeLessThanOrEqual(screen.x + screen.width - safe.trailing - 19);
  }

  // Check the mapped source corners: changing the pane aspect must preserve the complete shot.
  await expect(page.locator('#scene svg')).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
  const source = await page.locator('#scene svg').evaluate(element => {
    const svg = element as SVGSVGElement;
    const matrix = svg.getScreenCTM()!;
    const first = new DOMPoint(0, 0).matrixTransform(matrix);
    const last = new DOMPoint(720, 405).matrixTransform(matrix);
    return { left: first.x, top: first.y, right: last.x, bottom: last.y };
  });
  expect(source.left).toBeGreaterThanOrEqual(camera.x - .5);
  expect(source.right).toBeLessThanOrEqual(camera.x + camera.width + .5);
  expect(source.top).toBeGreaterThanOrEqual(camera.y - .5);
  expect(source.bottom).toBeLessThanOrEqual(camera.y + camera.height + .5);
  expect((source.right - source.left) / (source.bottom - source.top)).toBeCloseTo(16 / 9, 3);
  expect(grid.x).toBeCloseTo(source.left, 1);
  expect(grid.y).toBeCloseTo(source.top, 1);
  expect(grid.width).toBeCloseTo(source.right - source.left, 1);
  expect(grid.height).toBeCloseTo(source.bottom - source.top, 1);
}

for (const size of ['standard', 'large', 'extra-large']) {
  test(`landscape ${size} pairing and camera preserve the frame inside safe controls`, async ({ page }) => {
    await page.goto('/ios-layout.html');
    await page.getByLabel('Preview size').selectOption(size);
    await expectPairingLayout(page);
    await page.getByRole('button', { name: 'Scan code', exact: true }).click();
    await expectCameraLayout(page);
    if (size === 'extra-large') await page.locator('.phone').screenshot({ path: 'test-results/ios-camera-safe-area.png' });
  });
}

test('a wider camera pane keeps the grid matched to the complete 16:9 shot', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.goto('/ios-layout.html');
  await page.locator('.phone').evaluate(element => { (element as HTMLElement).style.width = '1440px'; });
  await page.getByRole('button', { name: 'Scan code', exact: true }).click();
  await expectCameraLayout(page);
});

test('recording footer stays pinned during settings scrolling and review keeps safe padding', async ({ page }) => {
  await page.goto('/ios-layout.html');
  await page.getByRole('button', { name: 'Scan code', exact: true }).click();
  const footer = await bounds(page.locator('.recording-controls'));
  await page.getByText('Camera settings', { exact: true }).click();
  await page.locator('.sidebar-settings').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole('button', { name: 'Toggle composition grid' })).toBeInViewport();
  expect(await bounds(page.locator('.recording-controls'))).toEqual(footer);
  await expect(page.locator('#pause')).toBeDisabled();
  await page.getByRole('button', { name: 'Record take', exact: true }).click();
  await page.locator('#pause').click();
  await expect(page.locator('#take-status')).toHaveText('PAUSED');
  await page.getByRole('button', { name: 'Stop take', exact: true }).click();
  await expect(page.locator('#page-3')).toBeVisible();
  const screen = await bounds(page.locator('#page-3'));
  const preview = await bounds(page.locator('.review-preview'));
  const sidebar = await bounds(page.locator('.review-copy'));
  expect(preview.height).toBeCloseTo(screen.height, 1);
  expect(preview.x + preview.width).toBeCloseTo(sidebar.x, 1);
  await expect(page.locator('#review-shot svg')).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
  const scrub = await bounds(page.locator('.review-scrub'));
  expect(scrub.x - screen.x).toBeCloseTo(78, 1);
  expect(screen.y + screen.height - scrub.y - scrub.height).toBeCloseTo(33, 1);
  const keep = await bounds(page.getByRole('button', { name: 'Keep take' }));
  expect(screen.x + screen.width - keep.x - keep.width).toBeCloseTo(82, 1);
});

test.describe('landscape touch browser', () => {
  test.use({ viewport: { width: 956, height: 440 }, isMobile: true, hasTouch: true });

  test('fills the phone viewport while preserving the physical safe-area padding', async ({ page }) => {
    await page.goto('/ios-layout.html');
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
    // Chromium desktop has zero hardware insets; supply the notch/home-indicator fixture.
    await page.locator('.phone').evaluate(element => {
      const phone = element as HTMLElement;
      phone.style.setProperty('--safe-leading', '62px');
      phone.style.setProperty('--safe-trailing', '62px');
      phone.style.setProperty('--safe-bottom', '21px');
    });
    expect(await bounds(page.locator('.phone'))).toEqual({ x: 0, y: 0, width: 956, height: 440 });
    await expectPairingLayout(page);
    await page.getByRole('button', { name: 'Scan code', exact: true }).click();
    await expectCameraLayout(page);
    expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))).toEqual({ width: 956, height: 440 });
  });
});
