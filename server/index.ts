import 'dotenv/config';
import { createApp } from './app';
import { PhoneRelay } from './phoneRelay';
import { attachDirectorLive } from './directorLive';
const phone = process.argv.includes('--phone') ? new PhoneRelay() : undefined;
if (phone) { await phone.listen(Number(process.env.PHONE_PORT || 3003)); console.log('Phone tracking bridge enabled. Pair from the editor.'); }
const { app, jobs, usage } = await createApp({ phone });
const port = Number(process.env.PORT || 3001);
const server = app.listen(port, '127.0.0.1', () => console.log(`Immersive server: http://127.0.0.1:${port}`));
const closeDirectorLive = attachDirectorLive(server, { usage });
const timer = setInterval(() => usage.run(async () => { try { await jobs.tick(); } catch { console.error('Could not update saved generation jobs.'); } }), 5000);
timer.unref();
function stop() { clearInterval(timer); closeDirectorLive(); server.close(); void phone?.close(); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
