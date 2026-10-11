# Edit the iOS layout on desktop

Run `npm run dev:web` and open <http://127.0.0.1:5173/ios-layout.html>.
If the development server is already running, just open the URL.
You can also open `public/ios-layout.html` directly in a browser without a server.

Edit `public/ios-layout.html` to change the HTML, CSS, and simulated interactions.
Refresh the preview after saving. The toolbar switches between two landscape
iPhone sizes, connection/recording states, and character POV. The camera options
menu reveals debug information; the pairing, alignment, recording, pause, and
sensitivity controls work locally with simulated data.

The preview mirrors `CameraScreen`, `CameraPalette`, and `CameraButtonStyle` in
`ios/CompositionCamera/CompositionCameraApp.swift`. It approximates native fonts
and symbols using desktop system fonts and browser icons. The shot monitor is a
placeholder; this preview does not run ARKit, scan real QR codes, or connect to
the phone relay. Port approved layout changes back to SwiftUI and verify them
on an iPhone. Editing HTML does not automatically change the native app.
