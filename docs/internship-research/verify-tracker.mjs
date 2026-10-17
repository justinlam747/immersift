import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = JSON.parse(await readFile(join(root, 'top-200.json'), 'utf8'));
const html = await readFile(join(root, 'tracker.html'), 'utf8');
assert.deepEqual(JSON.parse(html.match(/<script type="application\/json" id="shortlist-data">([\s\S]*?)<\/script>/)[1]), data, 'Portable page contains current JSON');
const companies = Object.values(data.partitions).flat();
assert.equal(companies.length, 200);
assert.deepEqual(Object.values(data.partitions).map(g => g.length), [25, 75, 100]);
assert.equal(new Set(companies.map(c => c.id)).size, 200);
assert.deepEqual(companies.map(c => c.rank), Array.from({ length: 200 }, (_, i) => i + 1));
for (const company of companies) {
  assert.ok(company.what_they_do, company.company_name);
  assert.equal(new URL(company.career_page).protocol, 'https:');
  assert.ok(company.sources.includes(company.career_page));
  if (company.last_intern_position) assert.match(company.last_intern_position.title, /\b(interns?|internships?|co[- ]?op)\b/i);
  for (const posting of [...company.postings, company.last_intern_position].filter(Boolean)) {
    assert.doesNotMatch(posting.title, /\bhardware\b|\btechnician\b|\bFPGA\b/i);
    assert.notEqual(posting.id, 'job-ee2937665a22beb5', 'Talent community is not internship evidence');
    for (const field of ['source_posted_date', 'employer_date']) {
      if (posting[field]) assert.ok(posting[field].slice(0, 10) <= data.metadata.snapshot_at.slice(0, 10), `${company.company_name}: future date`);
    }
  }
  assert.equal(new Set(company.postings.map(p => p.canonical_requisition)).size, company.postings.length, 'Requisitions deduplicated');
  for (const id of company.summer_2027.verified_posting_ids) {
    const posting = company.postings.find(p => p.id === id);
    assert.equal(posting.summer_2027_status, 'employer_confirmed');
    assert.ok(posting.employer_confirmed_terms.includes('Summer 2027'));
    assert.ok(posting.countries.some(c => ['Canada', 'United States'].includes(c)));
  }
}

const browser = await chromium.launch({ headless: true });
const artifacts = await mkdtemp(join(tmpdir(), 'internship-tracker-qa-'));
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(join(root, 'tracker.html')).href);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  assert.match(await page.locator('#result-count').innerText(), /^200 companies/);
  assert.equal(await page.locator('.card').count(), 30);
  await page.locator('#more').click();
  assert.equal(await page.locator('.card').count(), 60);
  await page.locator('[data-query="tier:focus"]').click();
  assert.equal(await page.locator('.card').count(), 25);
  await page.locator('#query').fill('country:CA term:2027');
  const canadaSummer = companies.filter(c => c.summer_2027.verified_countries.includes('Canada'));
  assert.equal(await page.locator('.card').count(), canadaSummer.length);
  assert.equal(await page.getByRole('button', { name: 'Zip', exact: true }).count(), 0, 'Canadian winter evidence must not become Canadian summer evidence');
  assert.equal(await page.getByRole('button', { name: 'Atlassian', exact: true }).count(), 1);
  await page.locator('#query').fill('country:CA evidence:lead');
  assert.equal(await page.getByRole('button', { name: 'Microsoft', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'RBC', exact: true }).count(), 0);
  await page.locator('#query').fill('outreach:yes term:2027');
  assert.ok(await page.getByRole('button', { name: 'Circleback', exact: true }).count());
  await page.locator('#query').fill('unknown:yes');
  assert.match(await page.locator('#query-error').innerText(), /Unknown field/);
  await page.locator('#query').fill('"unclosed');
  assert.match(await page.locator('#query-error').innerText(), /quotation mark/);
  await page.locator('#query').fill('sector:devtools -evidence:none');
  assert.ok(await page.locator('.card').count());
  await page.locator('#clear').click();
  await page.locator('#query').fill('Circleback');
  await page.getByRole('button', { name: 'Circleback', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  await page.locator('.star').click();
  await page.locator('#detail-status').focus();
  await page.locator('#detail-status').selectOption('applied');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'detail-status');
  await page.locator('#detail-notes').fill('Next step: review role. <script>not executable</script>');
  await page.reload();
  await page.locator('#query').fill('saved:yes');
  assert.equal(await page.locator('.card').count(), 1);
  assert.equal(await page.locator('#detail-status').inputValue(), 'applied');
  assert.match(await page.locator('#detail-notes').inputValue(), /not executable/);
  const stateDownload = page.waitForEvent('download');
  await page.locator('#export-state').click();
  const savedFile = await stateDownload;
  const savedPath = join(artifacts, 'progress.json');
  await savedFile.saveAs(savedPath);
  const saved = JSON.parse(await readFile(savedPath, 'utf8'));
  assert.equal(saved.progress['employer-circleback'].status, 'applied');
  const resultDownload = page.waitForEvent('download');
  await page.locator('#export-results').click();
  const resultPath = join(artifacts, 'results.json');
  await (await resultDownload).saveAs(resultPath);
  assert.equal(JSON.parse(await readFile(resultPath, 'utf8')).companies.length, 1);
  await page.locator('#detail-save').click();
  assert.equal(await page.locator('.card').count(), 0);
  await page.locator('#import-file').setInputFiles(savedPath);
  await page.waitForFunction(() => document.getElementById('storage-message').textContent.startsWith('Imported'));
  assert.equal(await page.locator('.card').count(), 1);
  await page.locator('#import-file').setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"schema_version":1,"progress":{"employer-circleback":{"saved":"yes"}}}') });
  await page.waitForFunction(() => document.getElementById('storage-message').textContent.startsWith('Import failed'));
  assert.equal(await page.locator('.card').count(), 1, 'Invalid import must preserve existing progress');
  await page.locator('#clear').click();
  await page.locator('#evidence').selectOption('verified_2027');
  await page.locator('#country').selectOption('Canada');
  assert.equal(await page.locator('.card').count(), canadaSummer.length);
  await page.locator('#clear').click();
  await page.locator('[data-query="tier:focus"]').click();
  await page.screenshot({ path: join(artifacts, 'desktop.png'), fullPage: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Zip', exact: true }).click();
  assert.ok(await page.locator('#details').isVisible());
  await page.locator('#close-details').click();
  assert.ok(!await page.locator('#details').isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal overflow on mobile');
  await page.screenshot({ path: join(artifacts, 'mobile.png'), fullPage: false });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'PASS', companies: 200, verifiedSummerCompanies: companies.filter(c => c.evidence === 'verified_2027').length, verifiedCanadaCompanies: canadaSummer.length, coverage: ['partitions and evidence integrity', 'query syntax and location/term intersection', 'filters and pagination', 'persistent progress and safe notes', 'JSON export/import and invalid-import handling', 'desktop and mobile layout', 'no browser exceptions'], artifacts }, null, 2));
} finally {
  await browser.close();
}
