import type { Page } from '@playwright/test';

/** Exercise retained prototypes explicitly; normal browser runs use the v1 defaults. */
export async function enableObjectInteractions(page: Page) {
  await page.route('**/src/core/releaseFeatures.ts*', route => route.fulfill({ contentType: 'application/javascript',
    body: 'export const EXPERIMENTAL_OBJECT_INTERACTIONS = true;' }));
}
