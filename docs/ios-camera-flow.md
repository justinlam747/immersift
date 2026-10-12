# Native camera flow

The landscape iPhone app in `ios/CompositionCamera.xcodeproj` implements the
pairing, camera, and review layout developed in `public/ios-layout.html`.
The HTML remains a simulated design sandbox; the native app uses the real
phone bridge, ARKit tracking, and desktop-rendered scene preview.

## Pair

The QR scanner fills 90% of the usable landscape width. A narrow white rail
holds immersift, Scan code, and Enter manually, clear of the device's unsafe
edges. Scan code requests camera permission, then scans the desktop
Phone mapping QR. The scanner releases the camera before ARKit starts. Manual
entry accepts the computer address and eight-digit pairing code. Camera mode
opens after the desktop confirms pairing, and connection errors remain visible.

## Camera

The camera pane fills the height beside a separate 280-point white sidebar. Back, the
camera name, and LIVE/REC/PAUSED share one row. The composition grid stays within
the preview and is toggled under Camera settings. The receiver fits the complete
16:9 shot inside the full-height pane without cropping. A neutral matte fills
any space above and below the image when the sidebar makes the pane narrower.
Live and recorded previews retain the same framing as exported frames.

Safe-area insets are measured before expanding the camera surface to the full
screen. Headers, bottom readouts, review scrubbing, sidebar settings, and fixed
recording/review actions add their normal padding inside those insets. WebKit
does not apply a second automatic content inset. Insets come from the device
rather than a hardcoded phone model. The app retains its landscape orientation.

Controls are Motion speed (0.5–10× translation gain), Zoom (24–70 mm equivalent),
Depth of field (ƒ/1.4–16), and Set starting pose. Exposure (−2–2 EV), focus
distance (0.5–10 m), grid, and debug information live in Camera settings.
Zoom, aperture, exposure, and focus are saved on the selected scene camera,
applied to desktop/phone rendering, and captured with each camera take. The
shared optics renderer also applies them to guide export and saved thumbnails.
Mesh depth of field uses a depth-buffer approximation with a bounded blur radius;
Gaussian splats use the splat renderer's lens model.
These lens controls are unavailable in character POV and lock during recording.
Motion speed scales translation, rather than playback speed or rotation.

Record and Pause remain at the bottom while settings scroll. Record becomes
Stop during a take; pressing it again finishes capture. Pause becomes Resume.
The elapsed time comes from the desktop and excludes pauses. Set the starting
pose again after finishing or retrying a take.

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
