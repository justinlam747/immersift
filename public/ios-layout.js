// Local design prototype: no relay, camera permissions, or native state changes.
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
let paired = false;
let aligned = false;
let page = 1;
let recording = false;
let paused = false;
let elapsed = 0;
let startedAt = 0;
let take = null;
let takeNumber = 0;
let playback = false;
let playhead = 0;
let playbackStartedAt = 0;
let sidebarMinimized = false;
let recordedSettings = null;
let zoomGesture = null;
let zoomDismissTimer = null;
let renderedZoomLens = null;
const zoomMultiplier = lens => `${Number((lens / 35).toFixed(1))}×`;

// The wheel rotates beneath a stationary pointer; each millimeter spans three degrees.
const svgNamespace = 'http://www.w3.org/2000/svg';
for (let lens = 24; lens <= 70; lens++) {
  const group = document.createElementNS(svgNamespace, 'g');
  group.dataset.focal = String(lens);
  group.setAttribute('transform', `rotate(${-(lens - 35) * 3} 172 140)`);
  const tick = document.createElementNS(svgNamespace, 'line');
  const major = lens % 5 === 0 || lens === 24;
  tick.setAttribute('class', `zoom-tick${major ? ' major' : ''}`);
  tick.setAttribute('x1', '42'); tick.setAttribute('x2', major ? '54' : '49');
  tick.setAttribute('y1', '140'); tick.setAttribute('y2', '140');
  group.append(tick);
  if ([24, 35, 50, 70].includes(lens)) {
    const label = document.createElementNS(svgNamespace, 'text');
    label.setAttribute('class', 'zoom-tick-label');
    label.setAttribute('x', '76'); label.setAttribute('y', '140');
    label.textContent = zoomMultiplier(lens);
    group.append(label);
  }
  $('#zoom-ticks').append(group);
}
function cancelZoomGesture() {
  const gesture = zoomGesture;
  zoomGesture = null;
  if (gesture && $('.camera-main').hasPointerCapture(gesture.id)) $('.camera-main').releasePointerCapture(gesture.id);
}
function closeZoomDial() {
  clearTimeout(zoomDismissTimer);
  zoomDismissTimer = null;
  cancelZoomGesture();
  $('#zoom-control').classList.remove('open');
  $('#zoom-toggle').setAttribute('aria-expanded', 'false');
  $('#zoom').tabIndex = -1;
}
function openZoomDial() {
  if (page !== 2 || recording || $('#role').value !== 'camera') return;
  clearTimeout(zoomDismissTimer);
  $('#zoom-control').classList.add('open');
  $('#zoom-toggle').setAttribute('aria-expanded', 'true');
  $('#zoom').tabIndex = 0;
}
function scheduleZoomDismiss() {
  clearTimeout(zoomDismissTimer);
  zoomDismissTimer = setTimeout(() => {
    // Keyboard users keep a visible dial while its adjustment control is focused.
    if (!zoomGesture && !$('#zoom').matches(':focus') && !$('#zoom-toggle').matches(':focus-visible')) closeZoomDial();
  }, 1200);
}
function renderZoomDial(lens) {
  if (lens === renderedZoomLens) return;
  renderedZoomLens = lens;
  const multiplier = zoomMultiplier(lens);
  $('#zoom-multiplier').textContent = multiplier;
  $('#zoom').setAttribute('aria-valuetext', `${lens} millimeters, ${Number((lens / 35).toFixed(1))} times`);
  $('#zoom-ticks').setAttribute('transform', `rotate(${(lens - 35) * 3} 172 140)`);
  $$('#zoom-ticks > g').forEach(group => {
    const focal = Number(group.dataset.focal);
    group.querySelector('line').style.stroke = focal === lens ? 'var(--accent)' : '';
    const label = group.querySelector('text');
    if (label) {
      label.style.opacity = Math.abs(focal - lens) < 8 ? '0' : '1';
      label.setAttribute('transform', `rotate(${(focal - lens) * 3} 76 140)`);
    }
  });
}
const locomotionFields = ['idle-threshold', 'jog-threshold', 'run-threshold', 'stride', 'idle-speed', 'walk-speed', 'jog-speed', 'run-speed'];
const values = () => ({
  lens: Number($('#zoom').value), aperture: Number($('#aperture').value), exposure: Number($('#exposure').value),
  focus: Number($('#focus').value), speed: Number($('#speed').value), turnResponse: Number($('#turn-response').value),
  role: $('#role').value, horizontalAssist: $('#horizontal-assist').value === 'on',
  recordingIntervalFrames: Number($('#key-interval').value), recordingEase: $('#interpolation').value,
  previewMode: 'webrtc', previewQuality: 'standard', previewFPS: 30,
  handTracking: $('#hand-tracking').checked, trackedHand: $('#tracked-hand').value,
  locomotion: Object.fromEntries(locomotionFields.map(id => [id, Number($(`#${id}`).value)])),
});
const timecode = seconds => {
  const tenths = Math.round(seconds * 10);
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
};
const canOpenPage = next => !recording && (next === 1 || paired) && (next !== 3 || take !== null);
const currentDuration = () => elapsed + (recording && !paused ? (performance.now() - startedAt) / 1000 : 0);
function showPage(next) {
  if (!canOpenPage(next)) return;
  closeZoomDial();
  stopPlayback();
  if (next === 1) { paired = false; aligned = false; renderTransport(); }
  page = next;
  $$('.screen').forEach((screen, index) => { screen.hidden = index + 1 !== page; });
  $$('[data-page]').forEach(button => {
    button.disabled = !canOpenPage(Number(button.dataset.page));
    if (Number(button.dataset.page) === page) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  $(`#page-${page}`).focus({ preventScroll: true });
  $('#page-description').textContent = ['Start with a simple connection.', 'Your scene, through a camera interface.', 'A moment to review before the next take.'][page - 1];
}
function connectPreview() {
  paired = true;
  $('#pair-dialog').close();
  showPage(2);
}
function syncSidebar() {
  closeZoomDial();
  $('.phone').classList.toggle('sidebar-minimized', sidebarMinimized);
  ['.pairing-content', '.record-rail', '.review-copy'].forEach(selector => { $(selector).hidden = sidebarMinimized; });
  const toggle = $('#sidebar-toggle');
  toggle.setAttribute('aria-label', sidebarMinimized ? 'Restore sidebar' : 'Minimize sidebar');
  toggle.setAttribute('aria-expanded', String(!sidebarMinimized));
  const transport = $('.recording-controls');
  transport.classList.toggle('compact', sidebarMinimized);
  (sidebarMinimized ? $('.camera-main') : $('.record-rail')).append(transport);
}
function fitDevice() {
  const dimensions = { standard: [852, 393], large: [932, 430], 'extra-large': [956, 440] }[$('#size').value];
  const stage = $('.device-stage');
  const style = getComputedStyle(stage);
  const available = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const scale = Math.min(1, available / dimensions[0]);
  $('.device-fit').style.width = `${dimensions[0] * scale}px`;
  $('.device-fit').style.height = `${dimensions[1] * scale}px`;
  $('.phone').style.transform = `scale(${scale})`;
}
function applyCameraSettings() {
  const v = values();
  $('#aperture-value').textContent = `ƒ / ${v.aperture.toFixed(1)}`;
  $('#exposure-value').textContent = `${v.exposure > 0 ? '+' : ''}${v.exposure.toFixed(1)} EV`;
  $('#focus-value').textContent = `${v.focus.toFixed(1)} m`;
  $('#speed-value').textContent = `${v.speed}×`;
  $('#turn-response-value').textContent = `${Math.round(v.turnResponse * 100)}%`;
  $('#lens-readout').textContent = $('#zoom-value').textContent = `${v.lens} mm`;
  renderZoomDial(v.lens);
  const scene = $('#scene');
  const camera = v.role === 'camera';
  if (!camera) closeZoomDial();
  scene.style.setProperty('--brightness', camera ? Math.pow(2, v.exposure * .5) : 1);
  scene.style.setProperty('--zoom', camera ? v.lens / 35 : 1);
  scene.style.setProperty('--background-blur', `${camera ? Math.max(0, (16 - v.aperture) / 3 * (1 - Math.min(v.focus / 10, 1))) : 0}px`);
  scene.style.setProperty('--subject-blur', `${camera ? Math.abs(v.focus - 3) / v.aperture * 1.5 : 0}px`);
  ['zoom-control','depth-control','exposure-control','focus-control','lens-readout'].forEach(id => { $(`#${id}`).hidden = !camera; });
  $('#mode-readout').textContent = camera ? 'Camera A' : 'Character POV';
  $('#pov-settings').hidden = camera;
  $('#tracked-hand-control').hidden = !v.handTracking;
  $('#fps-readout').textContent = `${v.previewMode === 'webrtc' ? v.previewFPS : 6} fps`;
  locomotionFields.forEach(id => { $(`#${id}-value`).textContent = `${Number($(`#${id}`).value).toFixed(2)}${id.endsWith('-speed') || id === 'stride' ? '×' : ''}`; });
}
function renderTransport() {
  if (recording) closeZoomDial();
  $('#timecode').textContent = timecode(currentDuration());
  $('#record').setAttribute('aria-label', recording ? paused ? 'Resume take' : 'Stop take' : 'Record take');
  $('#record').setAttribute('title', recording ? paused ? 'Resume recording' : 'Stop recording (pause take)' : 'Record take');
  $('#record').classList.toggle('recording', recording && !paused);
  $('#finish').hidden = !recording || !paused;
  $('#take-status').hidden = paused;
  $('#take-status').classList.toggle('recording', recording);
  $('#take-status').replaceChildren();
  $('#take-status').append(document.createElement('i'), document.createTextNode(recording ? 'REC' : 'LIVE'));
  ['speed','turn-response','zoom','aperture','exposure','focus','align','role','back-pair','horizontal-assist','key-interval','interpolation','hand-tracking','tracked-hand', ...locomotionFields].forEach(id => { $(`#${id}`).disabled = recording; });
  $('#zoom-toggle').disabled = recording;
  $('#record').disabled = !recording && (!paired || !aligned);
  $('#alignment-note').hidden = aligned || recording;
  $$('[data-page]').forEach(button => { button.disabled = !canOpenPage(Number(button.dataset.page)); });
  $('#rail-note').textContent = recording ? paused ? 'Reposition, then resume.' : 'Move your phone to frame the shot.' : '';
}
function startRecording() {
  if (recording || !paired || !aligned) return;
  recording = true;
  paused = false;
  elapsed = 0;
  startedAt = performance.now();
  recordedSettings = values();
  renderTransport();
}
function pauseRecording() {
  if (!recording) return;
  if (!paused) elapsed = currentDuration();
  else startedAt = performance.now();
  paused = !paused;
  renderTransport();
}
function stopRecording() {
  if (!recording) return;
  elapsed = currentDuration();
  recording = false;
  paused = false;
  takeNumber++;
  take = { number: takeNumber, duration: elapsed, settings: recordedSettings };
  // Snapshot the visual and settings when the take ends; playback is a simulated camera move.
  const shot = $('#scene').cloneNode(true);
  shot.removeAttribute('id');
  shot.querySelectorAll('[id]').forEach(node => {
    if (node.id === 'scene-background') node.style.filter = 'blur(var(--background-blur))';
    if (node.id === 'scene-subject') node.style.filter = 'blur(var(--subject-blur))';
    if (['scene-background','scene-subject'].includes(node.id)) node.removeAttribute('id');
    else node.id = 'review-' + node.id;
  });
  shot.querySelectorAll('[fill],[filter]').forEach(node => {
    ['fill','filter'].forEach(attr => {
      const value = node.getAttribute(attr);
      if (value?.startsWith('url(#')) node.setAttribute(attr, value.replace('url(#', 'url(#review-'));
    });
  });
  $('#review-shot').replaceChildren(shot);
  $('#take-title').textContent = `Take ${String(takeNumber).padStart(2,'0')} · ${take.settings.role === 'pov' ? 'Character POV' : 'Scene camera'}`;
  $('#summary-duration').textContent = `${elapsed.toFixed(1)} s`;
  $('#summary-lens').textContent = `${take.settings.lens} mm / ƒ ${take.settings.aperture.toFixed(1)}`;
  $('#summary-lens-row').hidden = take.settings.role === 'pov';
  $('#summary-motion-label').textContent = take.settings.role === 'pov' ? 'Motion' : 'Exposure / motion';
  $('#summary-motion').textContent = take.settings.role === 'pov' ? `${take.settings.speed}×` : `${take.settings.exposure.toFixed(1)} EV / ${take.settings.speed}×`;
  $('#keep').disabled = false;
  $('#keep').lastChild.textContent = ' Keep take';
  $('#save-status').textContent = '';
  playhead = 0;
  updatePlayhead();
  renderTransport();
  sidebarMinimized = false;
  syncSidebar();
  showPage(3);
}
function stopPlayback() {
  playback = false;
  $('#play use').setAttribute('href', '#i-play');
  $('#play').setAttribute('aria-label', 'Play take preview');
}
function updatePlayhead() {
  $('#scrub').value = take?.duration ? playhead / take.duration * 100 : 0;
  $('#review-time').textContent = timecode(playhead);
  const scene = $('#review-shot .scene');
  if (scene && take) scene.querySelector('svg').style.transform = `scale(${(take.settings.role === 'camera' ? take.settings.lens / 35 : 1) * (1 + .04 * (take.duration ? playhead / take.duration : 0))})`;
}
$('#sample-qr').onclick = connectPreview;
$('#sidebar-toggle').onclick = () => { sidebarMinimized = !sidebarMinimized; syncSidebar(); };
$('#manual').onclick = () => $('#pair-dialog').showModal();
$('#close-dialog').onclick = () => $('#pair-dialog').close();
$('#pair-form').onsubmit = event => {
  event.preventDefault();
  connectPreview();
};
$$('[data-page]').forEach(button => { button.onclick = () => showPage(Number(button.dataset.page)); });
$('#back-pair').onclick = () => showPage(1);
$('#size').onchange = () => { $('.phone').dataset.size = $('#size').value; fitDevice(); };
['aperture','exposure','focus','speed','turn-response','horizontal-assist','key-interval','interpolation','hand-tracking','tracked-hand', ...locomotionFields].forEach(id => { $(`#${id}`).oninput = applyCameraSettings; });
$('#zoom').oninput = () => { applyCameraSettings(); openZoomDial(); scheduleZoomDismiss(); };
$('#zoom-toggle').onclick = () => {
  if ($('#zoom-control').classList.contains('open')) closeZoomDial();
  else { openZoomDial(); scheduleZoomDismiss(); }
};
$('#zoom-control').addEventListener('focusin', event => {
  if (event.target.id === 'zoom' || event.target.matches(':focus-visible')) openZoomDial();
});
$('#zoom-control').addEventListener('focusout', scheduleZoomDismiss);
$('#zoom-control').addEventListener('keydown', event => {
  // A badge focused after a pointer click can enter keyboard mode without a new focus event.
  if (event.target.id === 'zoom-toggle' && event.key === 'Tab' && !event.shiftKey) openZoomDial();
  if (event.key === 'Escape') { $('#zoom-toggle').focus(); closeZoomDial(); }
});
$('.camera-main').addEventListener('pointerdown', event => {
  if (page !== 2 || recording || $('#role').value !== 'camera' || !event.isPrimary || event.button !== 0 || event.target.closest('button,input,select,a')) return;
  cancelZoomGesture();
  clearTimeout(zoomDismissTimer);
  const scene = $('.camera-main');
  zoomGesture = { id:event.pointerId, x:event.clientX, y:event.clientY, lens:Number($('#zoom').value), scale:scene.getBoundingClientRect().width / scene.offsetWidth, axis:null };
  scene.setPointerCapture(event.pointerId);
});
$('.camera-main').addEventListener('pointermove', event => {
  if (!zoomGesture || zoomGesture.id !== event.pointerId) return;
  const x = (event.clientX - zoomGesture.x) / zoomGesture.scale;
  const y = (event.clientY - zoomGesture.y) / zoomGesture.scale;
  if (!zoomGesture.axis) {
    if (Math.max(Math.abs(x), Math.abs(y)) < 6) return;
    zoomGesture.axis = Math.abs(y) > Math.abs(x) ? 'vertical' : 'horizontal';
    openZoomDial();
  }
  event.preventDefault();
  const distance = zoomGesture.axis === 'vertical' ? -y : x;
  const lens = Math.max(24, Math.min(70, Math.round(zoomGesture.lens + distance / 6)));
  if (lens !== Number($('#zoom').value)) {
    $('#zoom').value = String(lens);
    $('#zoom').dispatchEvent(new Event('input', { bubbles:true }));
  }
});
$('.camera-main').addEventListener('pointerup', event => {
  if (!zoomGesture || zoomGesture.id !== event.pointerId) return;
  cancelZoomGesture();
  scheduleZoomDismiss();
});
$('.camera-main').addEventListener('pointercancel', closeZoomDial);
$('.camera-main').addEventListener('lostpointercapture', event => {
  if (zoomGesture?.id === event.pointerId) closeZoomDial();
});
window.addEventListener('blur', closeZoomDial);
$('#role').onchange = () => {
  aligned = false;
  elapsed = 0;
  applyCameraSettings();
  renderTransport();
};
['idle-threshold','jog-threshold','run-threshold'].forEach(id => {
  $(`#${id}`).oninput = () => {
    // Keep the simulated locomotion thresholds ordered, as the native settings require.
    const idle = Number($('#idle-threshold').value);
    const jog = Math.max(Number($('#jog-threshold').value), idle + .2);
    $('#jog-threshold').value = String(jog);
    $('#run-threshold').value = String(Math.max(Number($('#run-threshold').value), jog + .3));
    applyCameraSettings();
  };
});
$('#grid').onclick = () => {
  const enabled = $('#grid').getAttribute('aria-pressed') !== 'true';
  $('#grid').setAttribute('aria-pressed', String(enabled));
  $('.grid-overlay').hidden = !enabled;
};
$('#align').onclick = () => { aligned = true; renderTransport(); $('#rail-note').textContent = 'Starting pose set. You’re ready to move.'; };
$('#record').onclick = () => recording ? pauseRecording() : startRecording();
$('#finish').onclick = stopRecording;
$('#retake').onclick = () => { elapsed = 0; $('#timecode').textContent = timecode(0); showPage(2); };
$('#keep').onclick = () => {
  if (!take) return;
  // Export only a prototype summary, never claim a real camera take was saved.
  const blob = new Blob([JSON.stringify({ type:'immersift-camera-layout-preview', simulated:true, ...take }, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `camera-preview-take-${take.number}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#keep').disabled = true;
  $('#keep').lastChild.textContent = ' Take kept';
  $('#save-status').textContent = 'Prototype take settings downloaded as JSON.';
};
$('#play').onclick = () => {
  if (!take) return;
  if (playback) { stopPlayback(); return; }
  if (playhead >= take.duration) playhead = 0;
  playbackStartedAt = performance.now() - playhead * 1000;
  playback = true;
  $('#play use').setAttribute('href', '#i-pause');
  $('#play').setAttribute('aria-label', 'Pause take preview');
};
$('#scrub').oninput = () => {
  stopPlayback();
  playhead = Number($('#scrub').value) / 100 * (take?.duration || 0);
  updatePlayhead();
};
// The clock advances only during recording or user-started review playback.
setInterval(() => {
  if (recording) $('#timecode').textContent = timecode(currentDuration());
  if (playback && take) {
    playhead = Math.min(take.duration, (performance.now() - playbackStartedAt) / 1000);
    if (playhead >= take.duration) stopPlayback();
    updatePlayhead();
  }
}, 100);
applyCameraSettings();
renderTransport();
syncSidebar();
new ResizeObserver(fitDevice).observe($('.device-stage'));
fitDevice();
showPage(1);
