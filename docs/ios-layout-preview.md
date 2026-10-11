# Edit the iOS camera flow on desktop

Run `npm run dev:web` and open <http://127.0.0.1:5173/ios-layout.html>.
If the development server is already running, just open the URL. You can also
open `public/ios-layout.html` directly in a browser without a server.

The interactive prototype has three pages:

1. **Pair phone** — a camera scanning preview fills the left half, with immersift
   and Scan code in a white sidebar on the right. Scan code connects the sample
   studio directly; Enter manually opens the address and eight-digit code form.
   Both routes enter camera mode. The scanner image and connection are simulated.
   Later steps stay disabled until their prerequisites are complete.
2. **Camera** — a full-height viewfinder and a separate padded settings sidebar.
   The viewfinder and composition grid fit the space beside the sidebar. The
   sidebar starts with Motion speed, a 24–70 mm Zoom slider, Depth of field,
   and Set starting pose. Camera settings below holds exposure, focus distance,
   the phone role, and the grid toggle. Settings visually affect the sample studio
   and scroll independently of the recording footer. Record and Pause stay pinned at the
   bottom; press Record again (now labeled Stop) to finish and open the review.
   Pause becomes Resume during a pause. Motion and role changes lock during a take.
3. **Review take** — a full-height take preview sits beside a white details sidebar.
   Inspect the captured settings and active recording duration in borderless rows,
   play/scrub a simulated camera move, keep a JSON summary, or try another take.
   Paused time is excluded from the duration. Keeping a take downloads prototype
   metadata; it does not save a native camera animation to the desktop editor.

Edit `public/ios-layout.html` for markup and copy, `public/ios-layout.css` for
layout and visual styling, and `public/ios-layout.js` for the local flow. Refresh
after saving. The toolbar switches between 852 × 393 and 932 × 430 landscape
phone sizes. On narrower desktop windows, the phone preview scrolls horizontally
so its layout remains at the selected device size.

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
