# Native camera flow

The landscape iPhone app in `ios/CompositionCamera.xcodeproj` implements the
pairing, camera, and review layout developed in `public/ios-layout.html`.
The HTML remains a simulated design sandbox; the native app uses the real
phone bridge, ARKit tracking, and desktop-rendered scene preview.

## Pair

The QR camera starts scanning on arrival and fills the available height. The
white sidebar has the same 280-point total width as Camera and Review. The
device's trailing safe inset stays inside that width. It holds immersift, scanning status, and
Enter manually. First use requests camera permission automatically. The scanner
reads the desktop Phone mapping QR and releases the camera before ARKit starts. Manual
entry accepts the computer address and eight-digit pairing code. Camera mode
opens after the desktop confirms pairing, and connection errors remain visible.

## Camera

Selecting Camera or POV immediately updates the mode field and shows switching
feedback. Capture controls stay locked until the desktop confirms the request.
Mode requests carry a UUID that is echoed with their success or rejection; these
results are queued separately from coalesced preview/progress state so a slow
earlier update cannot erase them. Rejection restores the confirmed selection,
and an eight-second deadline clears a request that receives no confirmation.
Disconnecting also clears pending selection. Update the desktop bridge and iOS
app together for this protocol change. Routine phone-control release messages
are omitted from the recording notice; actionable errors remain visible.

The camera pane fills the height beside a separate 280-point white sidebar. Back, the
camera name, and LIVE/REC share one row. Paused capture has no badge or center label.
The composition grid stays within
the preview and is toggled under Camera settings. Both live and recorded images
fill the full-height pane with a centered aspect-fill crop. The displayed grid
follows that visible viewport. Captured clips and exports retain their original
16:9 framing; changing the pane size only changes the phone's view of it.

Minimize sidebar expands the scanner, camera, or review preview to the screen.
Show sidebar restores its original width. In camera mode, the record circle and
paused Finish action remain pinned above the home indicator when the sidebar is minimized. A new
take opens Review with its details sidebar restored.

Safe-area insets are measured before expanding the camera surface to the full
screen. Headers, bottom readouts, review scrubbing, sidebar settings, and fixed
recording/review actions add 2 points of horizontal and 12 points of vertical padding inside those insets. WebKit
does not apply a second automatic content inset. Insets come from the device
rather than a hardcoded phone model. The app retains its landscape orientation.

The **Phone mode** picker at the top of the sidebar switches between **Camera**
and **POV** without reconnecting or rescanning the QR code. The desktop confirms
the selected mode and chooses an available scene camera or visible humanoid,
remembering the previous target for each mode. A successful switch releases the
old starting pose; tap **Set starting pose** to begin controlling the new target.
The picker locks during a take, including pauses, and while reviewing a saved
take. Keep or retry the take before switching. If no suitable target is available,
the current mode remains active and the phone shows the desktop's explanation.
An existing secondary scene camera is presented as Camera in the phone picker.

Controls are Motion speed (0.5–10× translation gain), Turn response (10–100%), Zoom (24–70 mm equivalent),
Depth of field (ƒ/1.4–16), and Set starting pose. Exposure (−2–2 EV), focus
distance (0.5–10 m), grid, and debug information live in Camera settings.
Swipe across the camera preview to reveal a circular zoom dial at its right
edge, or tap the compact zoom badge. The transparent white arc has moving
1 mm ticks, major 5 mm ticks and a fixed orange pointer. The badge shows the
selected multiplier (35 mm is 1×), with focal length beneath it while open.
The dial centers between the header and bottom controls, shrinking to the
available height and respecting the device's trailing safe inset. It remains
reachable with the sidebar minimized. The initial swipe direction locks the
gesture to horizontal or vertical: right or up zooms in, left or down zooms
out. Every 6 points changes focal length by 1 mm, clamped to 24–70 mm; the
dial closes after 1.2 seconds without interaction. VoiceOver can adjust the
same control in 1 mm steps.
Accepted user adjustments produce native selection haptics; desktop updates
do not. Zoom hides in POV and review and locks during recording, pauses,
pending mode changes or an unavailable lens. These transitions cancel an
active gesture and its dismissal timer. Haptics and native gesture routing
require verification on a physical iPhone.
Zoom, aperture, exposure, and focus are saved on the selected scene camera,
applied to desktop/phone rendering, and captured with each camera take. The
shared optics renderer also applies them to guide export and saved thumbnails.
Mesh depth of field uses a depth-buffer approximation with a bounded blur radius;
Gaussian splats use the splat renderer's lens model.
These lens controls are unavailable in character POV and lock during recording.
Motion speed scales translation, rather than playback speed or rotation.
Turn response uses the app's existing quaternion smoothing: lower values soften
hand shake, higher values follow turns faster. It is stored locally on the phone.

Camera settings includes horizontal assist. Recording exposes key spacing
(1–30 frames) and linear, smooth, ease-in, or ease-out interpolation.
Preview transport, quality and frame rate use the desktop configuration and
are not exposed in the phone sidebar.
Character POV adds hand tracking and left/right hand selection, plus stride,
idle/jog/run speed thresholds, and idle/walk/jog/run playback multipliers.
The phone sends validated partial settings updates to the desktop and reads
back the confirmed state. Walking thresholds must stay ordered with the same
gaps as the desktop controls. Capture and motion settings lock during recording.
Hand calibration still uses the desktop flow.

A red record circle remains at the bottom while settings scroll. During capture
it becomes a red square; tapping it pauses the same take. Tapping the circle
again resumes. Finish appears only while paused and completes capture for review.
The elapsed time comes from the desktop and excludes pauses. Set the starting
pose again after finishing or retrying a take.

The native controls follow the HTML preview: camera settings use 20-point padding,
pairing and review use 12 points, and the sidebar keeps 280 total points.
Trailing padding is the greater of that ordinary padding and the device's safe
inset, keeping controls reachable without an additional blank strip. Camera and
Recording settings cards have 16-point inner padding. Menus have full-width bordered fields, sliders
have thin neutral tracks and outlined thumbs, and the footer holds a centered
64-point red record circle without an empty status row. Actionable notices appear
above the footer without moving it. Scroll indicators stay hidden. Camera/POV,
alignment, mode-specific settings and capture locks continue using confirmed
desktop state. Rebuild `ios/CompositionCamera.xcodeproj` in Xcode to install changes;
the HTML preview does not update an installed native app.

## Review

A successful saved take opens a full-height preview with a white details
sidebar and borderless stats. Play and scrub control the actual recorded
animation in the desktop renderer. Keep take closes review and retains the
already saved animation. Try another take removes only that exact, unchanged
captured clip, restores its starting time, and returns to camera controls;
the removal is undoable in the desktop editor. Edited or stale clips are not
silently removed. Interrupted capture retains the existing save-on-stop behavior.

The app bundles Manrope regular, semibold, and bold under the included SIL Open
Font License. It keeps the lookbook's white surfaces, orange actions, warm dark
text, and rounded controls.

## Build and verify

On a Mac, open the Xcode project, select a signing team and bundle identifier,
and build for an iPhone with iOS 17 or later. Run `npm run dev:phone` on the
desktop and follow `docs/phone-camera.md` for network setup. A physical iPhone
is required to validate QR camera handoff, ARKit, permissions, landscape safe
areas, keyboard reachability, WebKit video, and touch controls. Swift syntax
parsing on Windows does not substitute for an Xcode build or device acceptance.

Automated desktop checks cover optics validation/persistence, real GPU lens
effects, recorded-take review, guarded retake, state backpressure, and existing
phone transport. Run `npm test`, `npm run build`, and the relevant phone and
camera browser tests before installing an updated companion.
