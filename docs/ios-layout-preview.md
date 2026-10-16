# Edit the iOS camera flow on desktop

Run `npm run dev:web` and open <http://127.0.0.1:5173/ios-layout.html>.
If the development server is already running, just open the URL. You can also
open `public/ios-layout.html` directly in a browser without a server.

The interactive prototype has three pages:

1. **Pair phone** — scanning is active as soon as the page loads. A full-height
   camera sits beside the same spacious sidebar used by the camera and review
   pages. It shows immersift, a short QR instruction and Enter manually, without
   a Scan code button. Click the QR target in the camera to simulate a detected
   code and connect the sample studio; Enter manually opens the address and
   eight-digit code form. Both routes enter camera mode. The scanner image and
   connection are simulated; the native app requests permission and scans real QR codes.
   Later steps stay disabled until their prerequisites are complete.
2. **Camera** — a full-height viewfinder and a separate padded settings sidebar.
   The viewfinder and composition grid fill the space beside the sidebar from
   top to bottom. The shot uses aspect fill, so a different pane aspect crops
   some of the displayed image; the saved shot and desktop export remain 16:9.
   Back, camera labels, timecode and sidebar actions sit inside safe-area padding.
   The sidebar starts with a **Camera / POV** mode selector and Set starting pose,
   followed by Motion speed, Turn response (10–100%, Smooth to Direct),
   and Depth of field. Swipe across the camera scene to reveal a circular zoom dial
   at the right edge: a translucent white arc, warm neutral millimeter ticks, and a
   fixed orange pointer. Drag right or up to zoom in, left or down to zoom out, in
   1 mm steps from 24–70 mm. A swipe keeps its initial horizontal or vertical axis.
   The wheel rotates beneath the pointer and shows both magnification (35 mm is 1×)
   and focal length. A small zoom badge also opens the dial; it closes after 1.2
   seconds without interaction. Keyboard focus keeps it open, and the Camera zoom
   range supports arrow keys for precise adjustment. The badge stays at the right
   edge when the sidebar is minimized; the dial remains between the top controls
   and compact recording controls. Camera settings
   holds exposure, focus distance, horizontal assist and the grid toggle. Lens controls
   appear only in Camera mode; horizontal assist and the grid toggle remain available
   in either mode. POV settings appear only in POV mode.
   Switching modes keeps the connection and settings, clears the starting pose, and
   requires Set starting pose before recording. The mode selector locks for both active
   and paused takes; finish the take before switching.
   Recording settings holds Save key every and Interpolation. Character POV adds
   hand tracking, tracked hand and locomotion thresholds, step length and playback rates.
   These settings are simulated; lens settings visually affect the sample studio
   and scroll independently of the recording footer. A red circular record button
   stays pinned at the bottom. Tap it to start; the red square stops movement capture by pausing the
   same take. Tap the circle again to resume. Finish appears only while paused
   and completes the take before opening review. Capture settings, including the
   scene's zoom dial, lock during a take. On iPhone, dragging zoom gives haptic
   feedback; the HTML preview demonstrates the dial without device haptics.
3. **Review take** — a full-height take preview sits beside a white details sidebar.
   Inspect the captured settings and active recording duration in borderless rows,
   play/scrub a simulated camera move, keep a JSON summary, or try another take.
   Paused time is excluded from the duration. Keeping a take downloads prototype
   metadata; it does not save a native camera animation to the desktop editor.

The sidebar keeps a fixed 280px total width on all three pages. The trailing
safe-area inset is contained inside this width instead of adding a blank outer
strip. Minimize sidebar expands the camera to the full phone width;
Restore sidebar returns the same settings and width. In camera mode, the record
circle and paused Finish action remain in a compact footer inside the camera's
safe area while minimized.
Finishing a take restores the review sidebar automatically, so Keep take and
Try another take are immediately available. Review can also be minimized and restored.

Edit `public/ios-layout.html` for markup and copy, `public/ios-layout.css` for
layout and visual styling, and `public/ios-layout.js` for the local flow. Refresh
after saving. The toolbar offers 852 × 393, 932 × 430 and 956 × 440 landscape
phone sizes. Desktop previews have no simulated hardware insets. Camera settings
have 20px inner padding; recording buttons share their horizontal alignment.
Camera and Recording settings cards have 16px padding on every side.
Camera overlays use 12px margins. The sidebar is 280px wide across Pair, Camera, and Review;
its controls use that available width without a reserved strip at the right edge.
On narrower desktop windows, the complete preview scales to fit its available
width so the sidebar remains visible. Its internal settings width and device
proportions stay fixed. On a touch device in landscape, it fills the browser
viewport and protects controls using the browser's actual safe-area insets.
The sidebar's trailing padding uses the greater of its ordinary padding and the
safe inset, rather than adding both. Native iOS continues to
measure the physical device's safe area, as described in the native camera flow.

This is a proposed camera interface, rather than an exact mirror of the current
`ios/CompositionCamera/CompositionCameraApp.swift`. Pairing, tracking, recording,
and playback are simulated. Depth, exposure, focus, and lens controls approximate
visual effects on an SVG studio. The approved flow is now implemented in the
native companion with real desktop lens controls and saved-take playback; see
[Native camera flow](ios-camera-flow.md) for build/device verification. Later HTML
changes still need to be ported to SwiftUI and checked on a physical iPhone.

The preview uses the Manrope typography, white surfaces, neutral focus and borders,
orange accent, and rounded control patterns in `.claude/brand-book.md`. Its UI
color tokens match `src/styles.css`; the standalone stylesheet keeps the prototype
usable directly from disk without loading the editor.
