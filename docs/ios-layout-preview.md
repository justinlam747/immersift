# Edit the iOS camera flow on desktop

Run `npm run dev:web` and open <http://127.0.0.1:5173/ios-layout.html>.
If the development server is already running, just open the URL. You can also
open `public/ios-layout.html` directly in a browser without a server.

The interactive prototype has three pages:

1. **Pair phone** — scan a simulated desktop code or enter an address and an
   eight-digit code. Connecting enters camera mode. Later steps stay disabled
   until their prerequisites are complete.
2. **Camera** — a landscape viewfinder with grid, 24/35/50 mm lens selection,
   depth of field (aperture), exposure compensation, and focus distance. These
   settings visually affect the sample studio. The right rail holds the phone
   role, motion multiplier, starting pose, record, pause/resume, and stop controls.
   Motion and role changes are locked during recording. Stop opens the review.
3. **Review take** — inspect the captured settings and active recording duration,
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
visual effects on an SVG studio. Native support will require implementing the
controls in SwiftUI and wiring them to the desktop scene renderer. Approved HTML
changes must be ported back to SwiftUI and checked on a physical iPhone.
