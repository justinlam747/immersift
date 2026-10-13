import { get, list } from '@vercel/blob';
import { writeFile } from 'node:fs/promises';
import { WAITLIST_PREFIX } from '../lib/waitlist.mjs';

// Local owner operation. There is deliberately no public listing/export API.
const rows = [];
let cursor;
do {
  const page = await list({ prefix: WAITLIST_PREFIX, cursor, limit: 1000 });
  for (const blob of page.blobs) {
    const result = await get(blob.url, { access: 'private' });
    if (!result || result.statusCode !== 200) throw new Error('Could not read a signup; export was not written.');
    rows.push(await new Response(result.stream).json());
  }
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);
rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
// Prefix formula characters to keep CSV fields safe when opened in a spreadsheet.
const cell = value => `"${String(value).replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`;
const csv = ['email,createdAt,consentVersion,source', ...rows.map(row => [row.email, row.createdAt, row.consentVersion, row.source].map(cell).join(','))].join('\r\n');
await writeFile(new URL('../waitlist.csv', import.meta.url), csv + '\r\n', { mode: 0o600 });
console.log(`Exported ${rows.length} signups to waitlist.csv. Keep this file private.`);
