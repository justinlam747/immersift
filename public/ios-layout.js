// Local design prototype: no relay, camera permissions, or native state changes.
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
let paired = false;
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
let lens = 35;
const values = () => ({ lens, aperture: Number($('#aperture').value), exposure: Number($('#exposure').value), focus: Number($('#focus').value), speed: Number($('#speed').value), role: $('#role').value });
const timecode = seconds => {
  const tenths = Math.round(seconds * 10);
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
};
const canOpenPage = next => !recording && (next === 1 || paired) && (next !== 3 || take !== null);
const currentDuration = () => elapsed + (recording && !paused ? (performance.now() - startedAt) / 1000 : 0);
function showPage(next) {
  if (!canOpenPage(next)) return;
  stopPlayback();
  if (next === 1) paired = false;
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
function openPairing(manual) {
  $('#scanner').hidden = manual;
  $('#manual-fields').hidden = !manual;
  $('#address').required = $('#code').required = manual;
  $('#address').disabled = $('#code').disabled = !manual;
  $('#dialog-title').textContent = manual ? 'Enter pairing code' : 'Scan desktop code';
  $('#manual').hidden = manual;
  if (!$('#pair-dialog').open) $('#pair-dialog').showModal();
}
function applyCameraSettings() {
  const v = values();
  $('#aperture-value').textContent = `ƒ / ${v.aperture.toFixed(1)}`;
  $('#exposure-value').textContent = `${v.exposure > 0 ? '+' : ''}${v.exposure.toFixed(1)} EV`;
  $('#focus-value').textContent = `${v.focus.toFixed(1)} m`;
  $('#speed-value').textContent = `${v.speed}×`;
  $('#lens-readout').textContent = `${v.lens} mm`;
  const scene = $('#scene');
  scene.style.setProperty('--brightness', Math.pow(2, v.exposure * .5));
  scene.style.setProperty('--zoom', v.lens / 24);
  scene.style.setProperty('--background-blur', `${Math.max(0, (16 - v.aperture) / 3 * (1 - Math.min(v.focus / 10, 1)))}px`);
  scene.style.setProperty('--subject-blur', `${Math.abs(v.focus - 3) / v.aperture * 1.5}px`);
}
function renderTransport() {
  $('#timecode').textContent = timecode(currentDuration());
  $('#record').disabled = recording;
  $('#record').classList.toggle('recording', recording);
  $('#record-label').textContent = recording ? paused ? 'Take paused' : 'Recording' : 'Record take';
  $('#pause').disabled = $('#stop').disabled = !recording;
  $('#pause span').textContent = paused ? 'Resume' : 'Pause';
  $('#pause use').setAttribute('href', paused ? '#i-play' : '#i-pause');
  $('.pause-overlay').hidden = !paused;
  $('#take-status').classList.toggle('recording', recording);
  $('#take-status').replaceChildren();
  $('#take-status').append(document.createElement('i'), document.createTextNode(recording ? paused ? 'PAUSED' : 'REC' : 'LIVE'));
  ['#speed','#align','#role','#back-pair'].forEach(selector => { $(selector).disabled = recording; });
  $$('[data-page]').forEach(button => { button.disabled = !canOpenPage(Number(button.dataset.page)); });
  $('#rail-note').textContent = recording ? paused ? 'Reposition, then resume.' : 'Move your phone to frame the shot.' : 'Ready when you are.';
}
function startRecording() {
  if (recording) return;
  recording = true;
  paused = false;
  elapsed = 0;
  startedAt = performance.now();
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
  take = { number: takeNumber, duration: elapsed, settings: values() };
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
  $('#summary-lens').textContent = `${lens} mm / ƒ ${take.settings.aperture.toFixed(1)}`;
  $('#summary-motion').textContent = `${take.settings.exposure.toFixed(1)} EV / ${take.settings.speed}×`;
  $('#keep').disabled = false;
  $('#keep').lastChild.textContent = ' Keep take';
  $('#save-status').textContent = '';
  playhead = 0;
  updatePlayhead();
  renderTransport();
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
  if (scene && take) scene.querySelector('svg').style.transform = `scale(${take.settings.lens / 24 * (1 + .04 * (take.duration ? playhead / take.duration : 0))})`;
}
$('#scan').onclick = () => openPairing(false);
$('#manual').onclick = () => openPairing(true);
$('#close-dialog').onclick = () => $('#pair-dialog').close();
$('#pair-form').onsubmit = event => {
  event.preventDefault();
  paired = true;
  $('#pair-dialog').close();
  showPage(2);
};
$$('[data-page]').forEach(button => { button.onclick = () => showPage(Number(button.dataset.page)); });
$('#back-pair').onclick = () => showPage(1);
$('#size').onchange = () => $('.phone').classList.toggle('large', $('#size').value === 'large');
$$('[data-tool]').forEach(button => {
  button.onclick = () => {
    $$('[data-tool]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)));
    ['depth','exposure','focus'].forEach(tool => { $(`#${tool}-control`).hidden = tool !== button.dataset.tool; });
  };
});
$$('[data-lens]').forEach(button => {
  button.onclick = () => {
    lens = Number(button.dataset.lens);
    $$('[data-lens]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    applyCameraSettings();
  };
});
['aperture','exposure','focus','speed'].forEach(id => { $(`#${id}`).oninput = applyCameraSettings; });
$('#grid').onclick = () => {
  const enabled = $('#grid').getAttribute('aria-pressed') !== 'true';
  $('#grid').setAttribute('aria-pressed', String(enabled));
  $('.grid-overlay').hidden = !enabled;
};
$('#align').onclick = () => { $('#rail-note').textContent = 'Starting pose set. You’re ready to move.'; };
$('#record').onclick = startRecording;
$('#pause').onclick = pauseRecording;
$('#stop').onclick = stopRecording;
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
showPage(1);
