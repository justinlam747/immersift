import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat, unlink } from 'node:fs/promises';
import ffmpeg from 'ffmpeg-static';
import { FilePathSource, Input, MP4 } from 'mediabunny';
import { z } from 'zod';
import { uid, validId } from '../src/core/project';
import { MAX_COMPOSITION_DURATION } from '../src/core/composition';
import { AppError, type FileStore } from './storage';

const execute = promisify(execFile);
const active = new WeakSet<FileStore>();
const MAX_VIDEO_BYTES = 100_000_000;
const MAX_INPUT_BYTES = 250_000_000;
const inputSchema = z.object({ assetIds: z.array(z.string().refine(validId)).min(1).max(16),
  fps: z.union([z.literal(24), z.literal(30)]), aspectRatio: z.enum(['16:9', '9:16']) }).strict();

async function videoDuration(file: string, timeout: number): Promise<number> {
  // Read precise video packet timestamps; FFmpeg's displayed duration rounds one 30-FPS frame down to .03s.
  const input = new Input({ source: new FilePathSource(file, { maxCacheSize: 4 * 1024 * 1024 }), formats: [MP4] });
  const timer = setTimeout(() => input.dispose(), timeout);
  try {
    const track = (await input.getVideoTracks())[0];
    const duration = track ? await track.computeDuration() - Math.max(0, await track.getFirstTimestamp()) : 0;
    if (!Number.isFinite(duration) || duration <= 0)
      throw new AppError(400, 'INVALID_WORKFLOW_VIDEO', 'A connected video could not be read. Render or generate that node again.');
    return duration;
  } finally { clearTimeout(timer); input.dispose(); }
}

/** Assemble immutable local node outputs in caller-specified order; never modify inputs. */
export async function assembleWorkflowVideo(store: FileStore, value: unknown) {
  const input = inputSchema.parse(value);
  if (!ffmpeg) throw new AppError(503, 'ENCODER_MISSING', 'The video encoder is unavailable. Reinstall server dependencies.');
  if (active.has(store)) throw new AppError(409, 'WORKFLOW_VIDEO_BUSY', 'Another output is being assembled. Wait for it to finish, then retry this node.');
  active.add(store);
  const output = store.file('tmp', uid(), 'mp4');
  const deadline = Date.now() + 120_000;
  try {
    const files: string[] = []; let duration = 0, inputBytes = 0;
    for (const id of input.assetIds) {
      const asset = await store.requireAsset(id);
      if (!['guide', 'output'].includes(asset.role) || asset.mimeType !== 'video/mp4')
        throw new AppError(400, 'INVALID_WORKFLOW_VIDEO', 'Connect rendered or generated MP4 video nodes to this output.');
      const file = store.file('assets', id, 'bin');
      const size = (await stat(file)).size; inputBytes += size;
      if (!size || size > MAX_VIDEO_BYTES || inputBytes > MAX_INPUT_BYTES)
        throw new AppError(400, 'WORKFLOW_VIDEO_SIZE', 'Each video must be under 100 MB and the connected videos under 250 MB in total.');
      duration += await videoDuration(file, Math.max(1, Math.min(10_000, deadline - Date.now())));
      if (duration > MAX_COMPOSITION_DURATION + .001)
        throw new AppError(400, 'WORKFLOW_VIDEO_DURATION', 'The joined output must be 60 seconds or shorter. Remove a clip or use shorter takes.');
      files.push(file);
    }
    const width = input.aspectRatio === '9:16' ? 720 : 1280, height = input.aspectRatio === '9:16' ? 1280 : 720;
    const filters = files.map((_, index) => `[${index}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${input.fps},setpts=PTS-STARTPTS[v${index}]`);
    filters.push(`${files.map((_, index) => `[v${index}]`).join('')}concat=n=${files.length}:v=1:a=0[video]`);
    await execute(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      ...files.flatMap(file => ['-protocol_whitelist', 'file,pipe', '-threads', '1', '-f', 'mov', '-i', file]),
      '-filter_complex_threads', '1', '-filter_complex', filters.join(';'), '-map', '[video]', '-an',
      '-t', String(MAX_COMPOSITION_DURATION), '-fs', String(MAX_VIDEO_BYTES + 1), '-c:v', 'libx264', '-threads', '2',
      '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output],
    { timeout: Math.max(1, Math.min(90_000, deadline - Date.now())), windowsHide: true, maxBuffer: 1024 * 1024 });
    const size = (await stat(output)).size;
    if (!size || size > MAX_VIDEO_BYTES) throw new AppError(400, 'WORKFLOW_VIDEO_SIZE', 'The joined output exceeds 100 MB. Use shorter takes.');
    const actualDuration = await videoDuration(output, Math.max(1, Math.min(10_000, deadline - Date.now())));
    // FPS normalization can round each clip by one frame; larger differences mean an incomplete encode.
    if (Math.abs(actualDuration - duration) > Math.max(.25, files.length / input.fps) || actualDuration > MAX_COMPOSITION_DURATION)
      throw new AppError(400, 'INCOMPLETE_WORKFLOW_VIDEO', 'The output is incomplete. Check the connected videos and retry this node.');
    return await store.asset(await readFile(output), 'video/mp4', 'output', { duration: actualDuration, width, height });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, 'INVALID_WORKFLOW_VIDEO', 'The connected videos could not be joined. Render or generate the affected node again.');
  } finally {
    try { await unlink(output).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    finally { active.delete(store); }
  }
}
