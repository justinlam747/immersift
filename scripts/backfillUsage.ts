import 'dotenv/config';
import path from 'node:path';
import { FileStore } from '../server/storage';
import { backfillUsageHistory } from '../server/usageHistory';

const store = new FileStore(path.resolve(process.env.DATA_DIR ?? 'data/studio')); await store.init();
const history = await backfillUsageHistory(store, { falKey: process.env.FAL_KEY });
console.log(JSON.stringify({ from: history.from, until: history.until, requests: history.rows.reduce((n, row) => n + row.requests, 0), providers: history.sources.map(source => ({ ...source, requests: history.rows.filter(row => row.provider === source.provider).reduce((n, row) => n + row.requests, 0) })) }, null, 2));
