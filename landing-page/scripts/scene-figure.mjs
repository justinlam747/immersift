import * as k from './anatomy/iso-kit.mjs';
import { TRAVEL } from '../public/rig-model.mjs';

// Anatomy Figure: a dolly moves a cinema camera across a miniature set.
// Parts: 4 feet, plate, 2 rail beds, 2 rails, 4 stops, ruler;
// 4 skid pads, carriage, mount, column, head, 2 camera shells,
// battery, handle/posts, finder/mount/screen, matte box/glass;
// 2 arch pads, 2 pillars, lintel, 2 prop plinths, 13 mannequin parts.
// Screws, rail ties, closed ventilation slots and inset seams finish the rig.
const W = 720, H = 540;
const floor = { x: -165, y: -90, w: 330, d: 215, r: 8 };
const P = k.fitProjection([...k.boxCorners(floor, -11, 0), [-30, -50, 140]], W, H, { pad: 50, azimuth: 38, elevation: 30 });
const baseItems = [], staticItems = [], cameraItems = [];
let parts = 0;
const slab = (list, plan, z, height, tone = 'mid', lit = false) => {
  const inner = height > 14 ? k.lineSvg(k.sideSeam(plan, z + height * .75, P, 4), { tone: 'faint' }) : '';
  list.push({ depth: k.depthOf([plan.x + plan.w / 2, plan.y + plan.d / 2, z + height / 2], P), svg: k.solidSvg(k.slabOf(plan, z, height, P, 4, .6), { tone, lit, inner }) });
  parts++;
};
const box = (list, x, y, w, d, z, h, tone = 'mid', lit = false, r = 1) => slab(list, { x, y, w, d, r }, z, h, tone, lit);
const render = list => list.sort((a, b) => a.depth - b.depth).map(item => item.svg).join('');

for (const [x, y] of k.corners(floor, 18)) box(baseItems, x - 5, y - 5, 10, 10, -11, 6, 'lo');
slab(baseItems, floor, -5, 5, 'lo');
// The set lives behind the dolly: the foreground camera never crosses it.
for (const x of [-75, 35]) {
  box(staticItems, x - 3, -52, 21, 24, 0, 4, 'lo');
  box(staticItems, x, -49, 15, 18, 4, 112, 'mid');
}
box(staticItems, -75, -49, 125, 18, 116, 15, 'hi');
box(staticItems, -129, -44, 28, 30, 0, 30, 'lo');
box(staticItems, 95, -13, 35, 35, 0, 22, 'lo');
// A block mannequin makes the filmed subject legible without a fake video result.
for (const [x,y,w,d,z,h] of [
  [-21,-6,10,17,0,5],[-1,-6,10,17,0,5],[-20,-2,7,8,5,31],[0,-2,7,8,5,31],
  [-21,-2,9,9,36,25],[-1,-2,9,9,36,25],[-22,-3,30,11,61,11],[-23,-4,32,13,72,30],
  [-29,-3,6,9,72,27],[8,-3,6,9,72,27],[-30,-3,7,9,65,7],[8,-3,7,9,65,7],[-14,-3,14,11,102,16],
]) box(staticItems, x, y, w, d, z, h, 'hi');

const rails = [];
for (const y of [72, 97]) {
  box(rails, -145, y - 5, 280, 10, 0, 3, 'lo');
  box(rails, -145, y - 2, 280, 4, 3, 5, 'mid');
  for (const x of [-151, 135]) box(rails, x, y - 5, 6, 10, 0, 13, 'mid');
}
for (const x of [-130, -84, -38, 8, 54, 100]) box(rails, x, 69, 5, 35, 0, 2, 'lo');
const strip = { x: -139, y: 109, w: 268, d: 8, r: 1 };
slab(rails, strip, 0, .6, 'lo');
const ticks = k.topTicks(-135, 125, 5, 5, 109, .6, [2, 4], P);
const railMarkup = render(rails) + k.lineSvg(ticks.minor, { tone: 'lo' }) + k.lineSvg(ticks.major, { tone: 'mid' });

// Carriage at its start. Its 160-unit travel stays entirely on the two rails.
for (const x of [-130, -101]) for (const y of [70, 95]) box(cameraItems, x, y, 9, 8, 8, 4, 'mid');
box(cameraItems, -134, 65, 46, 44, 12, 4, 'hi');
box(cameraItems, -121, 76, 20, 20, 16, 5, 'mid');
box(cameraItems, -115, 82, 8, 8, 21, 32, 'mid');
box(cameraItems, -122, 76, 22, 20, 53, 6, 'hi');
box(cameraItems, -129, 68, 35, 27, 59, 23, 'hi', true, 3);
box(cameraItems, -127, 72, 31, 23, 82, 5, 'hi', true, 2);
box(cameraItems, -126, 95, 28, 8, 61, 17, 'mid');
for (const x of [-123,-102]) box(cameraItems, x, 78, 3, 4, 87, 8, 'hi');
box(cameraItems, -123, 78, 24, 4, 95, 3, 'hi');
box(cameraItems, -129, 83, 6, 4, 87, 5, 'mid');
box(cameraItems, -137, 80, 14, 8, 92, 8, 'hi');
box(cameraItems, -136, 81, 12, 6, 100, .5, 'hi');
box(cameraItems, -124, 61, 25, 7, 62, 17, 'hi', true);
box(cameraItems, -127, 57, 31, 4, 60, 22, 'hi', true);
// Closed flat marks represent the lens glass, screws and ventilation openings.
const lens = k.lineSvg(k.sideRing([-111.5, 57, 71], 7, 'y', P), { tone: 'lit' });
const screws = k.dotsSvg(k.corners({x:-134,y:65,w:46,d:44,r:2}, 5).map(([x,y]) => k.iso([x,y,16],P)), { size: .6, tone: 'hi' });
const ventilation = Array.from({ length: 5 }, (_, i) => k.lineSvg(k.planOutline({ x: -123 + i * 4, y: 77, w: 1.8, d: 10, r: .6 }, 87, P), { tone: 'mid' })).join('');
const cameraMarkup = lens + render(cameraItems) + screws + ventilation;
const [dx, dy] = k.axisVector(P, [1,0,0]);
const caption = 'A miniature film set with an articulated subject and a cinema camera mounted on a calibrated dolly track. Move the camera to preview a five-second take.';

export const figure = k.figureSvg({ width: W, height: H, label: caption, body:
  `<g data-base>${render(baseItems)}</g><g data-set>${render(staticItems)}</g><g data-rails>${railMarkup}</g><g id="rig-camera" data-dx="${dx}" data-dy="${dy}" data-travel="${TRAVEL}">${cameraMarkup}</g>` });
export const figureParts = parts;
