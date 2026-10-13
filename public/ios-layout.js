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
const locomotionFields = ['idle-threshold', 'jog-threshold', 'run-threshold', 'stride', 'idle-speed', 'walk-speed', 'jog-speed', 'run-speed'];
const values = () => ({
  lens: Number($('#zoom').value), aperture: Number($('#aperture').value), exposure: Number($('#exposure').value),
  focus: Number($('#focus').value), speed: Number($('#speed').value), turnResponse: Number($('#turn-response').value),
  role: $('#role').value, horizontalAssist: $('#horizontal-assist').value === 'on',
  recordingIntervalFrames: Number($('#key-interval').value), recordingEase: $('#interpolation').value,
  previewMode: $('#preview-mode').value, previewQuality: $('#preview-quality').value, previewFPS: Number($('#preview-fps').value),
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
  const scene = $('#scene');
  const camera = v.role === 'camera';
  scene.style.setProperty('--brightness', camera ? Math.pow(2, v.exposure * .5) : 1);
  scene.style.setProperty('--zoom', camera ? v.lens / 35 : 1);
  scene.style.setProperty('--background-blur', `${camera ? Math.max(0, (16 - v.aperture) / 3 * (1 - Math.min(v.focus / 10, 1))) : 0}px`);
  scene.style.setProperty('--subject-blur', `${camera ? Math.abs(v.focus - 3) / v.aperture * 1.5 : 0}px`);
  ['zoom-control','depth-control','exposure-control','focus-control','lens-readout'].forEach(id => { $(`#${id}`).hidden = !camera; });
  $('#mode-readout').textContent = camera ? 'Camera A' : 'Character POV';
  $('#pov-settings').hidden = camera;
  $('#tracked-hand-control').hidden = !v.handTracking;
  $('#preview-fps-control').hidden = v.previewMode !== 'webrtc';
  $('#fps-readout').textContent = `${v.previewMode === 'webrtc' ? v.previewFPS : 6} fps`;
  locomotionFields.forEach(id => { $(`#${id}-value`).textContent = `${Number($(`#${id}`).value).toFixed(2)}${id.endsWith('-speed') || id === 'stride' ? '×' : ''}`; });
}
function renderTransport() {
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
['zoom','aperture','exposure','focus','speed','turn-response','horizontal-assist','key-interval','interpolation','preview-mode','preview-quality','preview-fps','hand-tracking','tracked-hand', ...locomotionFields].forEach(id => { $(`#${id}`).oninput = applyCameraSettings; });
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
