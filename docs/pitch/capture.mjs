import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createRequire } from 'node:module';
import { spawnSync, spawn } from 'node:child_process';
const root = process.cwd();
const out = path.join(root, 'docs/pitch/assets');
const server = spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','5194'],{cwd:root,windowsHide:true,stdio:'ignore'});
await new Promise(resolve=>setTimeout(resolve,1800));
const browser = await chromium.launch({channel:'msedge',headless:true});
const page = await browser.newPage({viewport:{width:1600,height:1000},deviceScaleFactor:1});
await page.route('**/api/**', async route => {
  const url = new URL(route.request().url());
  const match = url.pathname.match(/^\/api\/assets\/([a-f0-9]{64})/);
  if (match) {
    const base = path.join(root,'data/studio/assets',match[1]);
    try { const meta = JSON.parse(await fs.readFile(base+'.json','utf8')); await route.fulfill({status:200,contentType:meta.mimeType,body:await fs.readFile(base+'.bin')}); return; } catch {}
  }
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(url.pathname.includes('projects')?{projects:[]}:{})});
});
await page.goto('http://127.0.0.1:5194/#editor');
await page.getByRole('region',{name:'Scene editor',exact:true}).waitFor();
await page.waitForTimeout(2500);
const file = 'd05d62f4-2c95-44f4-96df-e92b347d7c01.json';
const saved = JSON.parse(await fs.readFile(path.join(root,'data/studio/projects',file),'utf8'));
await page.evaluate(async project => {
 const {studio} = await import('/src/core/store.ts');
 delete project.generation;
 studio.patch({project,preview:null,camera:project.camera?'shot':'orbit',time:0,showRig:false,showGrid:false});
},saved.project);
await page.waitForTimeout(3000);
await page.screenshot({path:path.join(out,'editor.png')});
await page.getByRole('button',{name:'Phone mapping',exact:true}).click();
await page.waitForTimeout(600);
await page.screenshot({path:path.join(out,'phone-controls.png')});
const gen = saved.project.generation;
const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
for (const [label,id] of [['output',gen?.outputAssetId],['guide',gen?.guideAssetId]]) {
 if (!id) continue;
 const result=spawnSync(ffmpeg,['-y','-ss','0.2','-i',path.join(root,'data/studio/assets',id+'.bin'),'-frames:v','1',path.join(out,label+'.png')],{encoding:'utf8'});
 console.log(label,result.status);
}
await browser.close();
server.kill();
console.log('Captured existing prototype project; no provider requests or server saves.');
