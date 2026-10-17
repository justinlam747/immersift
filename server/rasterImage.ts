import { spawn } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';

export async function decodeRasterImage(bytes: Buffer) {
  if (!ffmpeg) throw new Error('Image decoder is unavailable.');
  await new Promise<void>((resolve, reject) => {
    const process = spawn(ffmpeg!, ['-v', 'error', '-xerror', '-i', 'pipe:0', '-frames:v', '1', '-f', 'null', '-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => { process.kill(); reject(new Error('Image decoding timed out.')); }, 15000);
    process.on('error', error => { clearTimeout(timer); reject(error); });
    process.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('The image could not be decoded.')); });
    process.stdin.on('error', () => {}); process.stdin.end(bytes);
  });
}
