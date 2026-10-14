import { clamp, DURATION, sampleShot } from './rig-model.mjs';

const stage = document.querySelector('#rig-stage');
const figure = document.querySelector('.hero-figure');
const camera = document.querySelector('#rig-camera');
const slider = document.querySelector('#rig-position');
const play = document.querySelector('#rig-play');
const playLabel = document.querySelector('#rig-play-label');
const time = document.querySelector('#rig-time');
const announcement = document.querySelector('#rig-announcement');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const dx = Number(camera.dataset.dx), dy = Number(camera.dataset.dy);
let position = .35, target = .35, frame = 0, last = 0, visible = false;
let playing = false, automatic = false, direction = 1, interacting = false;
let idleTimer = 0, pausedByUser = false;

function draw() {
  const shot = sampleShot(position);
  camera.setAttribute('transform', `translate(${dx * shot.offset} ${dy * shot.offset})`);
  // A manual selection is a target, not the easing camera's intermediate value.
  // Preserve it so dragging and successive arrow keys never lose input.
  const control = sampleShot(playing ? Math.round(position * 100) / 100 : target);
  slider.value = String(Math.round(control.position * 100));
  const valueText = `Camera ${control.meters.toFixed(1)} meters along the track, ${control.time.toFixed(2)} seconds into the take`;
  if (slider.getAttribute('aria-valuetext') !== valueText) slider.setAttribute('aria-valuetext', valueText);
  time.textContent = `${shot.time.toFixed(2).padStart(5, '0')} / ${DURATION.toFixed(2).padStart(5, '0')} s`;
  stage.dataset.position = shot.position.toFixed(4);
  stage.dataset.state = !visible || document.hidden || still.matches ? 'still' : playing ? 'playing' : Math.abs(position - target) > .0001 ? 'settling' : 'still';
}
function controls() {
  play.setAttribute('aria-pressed', String(playing));
  play.setAttribute('aria-label', playing ? 'Pause camera move' : 'Play camera move');
  playLabel.textContent = playing ? 'Pause take' : 'Play take';
  figure.querySelector('.play-glyph').textContent = playing ? 'Ⅱ' : '▶';
}
function stopFrame() { cancelAnimationFrame(frame); frame = 0; last = 0; }
function run() { if (!frame && visible && !document.hidden && !still.matches) frame = requestAnimationFrame(tick); }
function tick(now) {
  frame = 0;
  if (!visible || document.hidden || still.matches) return;
  const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 0;
  last = now;
  if (playing && (!automatic || !interacting)) {
    target = clamp(target + direction * dt / DURATION);
    if (target === 0 || target === 1) direction *= -1;
  }
  position += (target - position) * (1 - Math.exp(-dt / .15));
  if (Math.abs(target - position) < .0001) position = target;
  draw();
  if (playing && (!automatic || !interacting) || position !== target) run();
  else last = 0;
}
function scheduleTour(delay = 3600) {
  clearTimeout(idleTimer);
  if (pausedByUser || still.matches || !visible || interacting) return;
  idleTimer = setTimeout(() => {
    if (!visible || still.matches || interacting || pausedByUser) return;
    playing = true; automatic = true; controls(); run();
  }, delay);
}
function choose(value) {
  clearTimeout(idleTimer); playing = false; automatic = false; pausedByUser = true;
  target = clamp(value);
  if (still.matches) position = target;
  controls(); draw();
  if (!still.matches) run();
}
slider.addEventListener('input', () => choose(Number(slider.value) / 100));
slider.addEventListener('change', () => { announcement.textContent = slider.getAttribute('aria-valuetext'); });
play.addEventListener('click', () => {
  clearTimeout(idleTimer);
  if (still.matches) {
    // Reduced motion keeps input useful without starting an animation.
    choose(target < .5 ? 1 : 0);
    announcement.textContent = slider.getAttribute('aria-valuetext');
    return;
  }
  playing = !playing; automatic = false; pausedByUser = !playing;
  if (playing) { direction = target >= 1 ? -1 : 1; run(); }
  controls(); draw(); announcement.textContent = playing ? 'Camera move playing.' : 'Camera move paused.';
});
figure.addEventListener('pointerenter', () => { interacting = true; if (automatic) { playing = false; controls(); } clearTimeout(idleTimer); });
figure.addEventListener('pointerleave', () => { interacting = figure.contains(document.activeElement); scheduleTour(); });
figure.addEventListener('focusin', () => { interacting = true; if (automatic) { playing = false; controls(); } clearTimeout(idleTimer); });
figure.addEventListener('focusout', () => { interacting = figure.matches(':hover'); scheduleTour(); });
figure.addEventListener('keydown', event => { if (event.key === 'Escape') { choose(position); announcement.textContent = 'Camera move paused.'; } });
new IntersectionObserver(entries => {
  visible = entries[entries.length - 1].isIntersecting;
  if (visible) { run(); scheduleTour(1400); }
  else { stopFrame(); clearTimeout(idleTimer); }
  draw();
}, { threshold: .15 }).observe(stage);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopFrame(); else run(); });
still.addEventListener('change', () => {
  stopFrame(); clearTimeout(idleTimer);
  if (still.matches) { playing = false; automatic = false; position = target; controls(); draw(); }
  else { run(); scheduleTour(); }
});
window.addEventListener('pagehide', () => { stopFrame(); clearTimeout(idleTimer); });
window.addEventListener('pageshow', () => { run(); scheduleTour(); });
draw();
