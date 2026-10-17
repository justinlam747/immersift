import { writeFile } from 'node:fs/promises';
import { createWaitlistClient, WAITLIST_TABLE } from '../lib/supabase.mjs';

// Owner-only export. There is no public endpoint that lists emails.
const client = createWaitlistClient();
const rows = [];
let cursor;
do {
  let query = client.from(WAITLIST_TABLE)
    .select('id,user_email,user_registered,consent_version,verified_at')
    .order('id').limit(1000);
  if (cursor) query = query.gt('id', cursor);
  const { data, error } = await query.abortSignal(AbortSignal.timeout(20000));
  if (error) throw new Error('Could not read the waitlist; export was not written.');
  rows.push(...data);
  cursor = data.length ? data.at(-1).id : undefined;
} while (cursor);
rows.sort((a, b) => a.user_registered.localeCompare(b.user_registered));
const cell = value => `"${String(value ?? '').replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`;
const csv = ['email,userRegistered,consentVersion,verifiedAt', ...rows.map(row =>
  [row.user_email, row.user_registered, row.consent_version, row.verified_at].map(cell).join(','),
)].join('\r\n');
await writeFile(new URL('../waitlist.csv', import.meta.url), csv + '\r\n', { mode: 0o600 });
console.log(`Exported ${rows.length} signups to waitlist.csv. Keep this file private.`);
