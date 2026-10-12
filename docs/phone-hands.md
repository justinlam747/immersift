# POV hand tracking

Worktree branch: `codex/pov-hand-tracking`.

## Try it

1. Run `npm ci`, then `npm run dev:phone` in this worktree.
2. On a Mac, open `ios/CompositionCamera.xcodeproj`. Allow Xcode to resolve the pinned MediaPipe package, select your signing team, and install on a physical ARKit-capable iPhone. The hand model is already bundled.
3. Pair the phone in **Phone mapping**, select **POV** and your character, enable **Hand tracking**, select the **Free hand** (Left by default), and set the starting pose.
4. Open **Split view**. Its phone-image-space diagnostic panel shows green landmarks and a green reach marker while a hand is visible. Orange dashed markers show predicted/held targets, with arrows for movement and separate left/right states. The camera pane shows the character's arm pose.
5. Raise a hand into the rear camera. Move it up or sideways, then let it exit an image edge. Record a POV take to save the resulting arm rotations. Only the selected free hand drives arm tracking; incidental detections of the phone-holding hand are ignored.

## Behavior

The detector reuses ARKit's unmirrored landscape-right `capturedImage`, converts YUV to BGRA on a serial background queue, and runs MediaPipe video inference at up to 15 Hz with one frame in flight. No phone camera video is uploaded. AR pose updates retain their existing 30 Hz path and have independent network backpressure.

Hand packets carry 21 image landmarks, optional 21 hand-relative 3D landmarks, handedness confidence, image intrinsics, capture-time physical camera pose, sequence and timestamp. The relay validates bounds, unique identities, and independent hand sequence/time ordering. Late results are discarded. Older phone builds remain compatible without the optional 3D geometry. Rebuild and install the companion app to send the additional geometry. The desktop engine filters detections to the selected free hand before prediction, diagnostics and arm solving. Changing hands clears old targets and cancels an unfinished calibration while preserving saved per-hand profiles. Hand selection is locked during a take; authored idle or walking motion on the other arm still plays.

Without reach calibration, the desktop estimates a hand target at a fixed 45 cm radial distance from the phone. Capture-time camera rotation and translation reconstruct a persistent hand target in AR world space. A gravity-preserving mapping carries this target into the virtual character's space. The first observed reach aligns to the virtual gaze; subsequent physical height changes stay vertical even if the phone was tilted during alignment. Raising the phone and visible hand together at the same image position raises the character's arm, while a stationary hand remains approximately stationary when camera movement changes its image position. Accuracy depends on the reach estimate. The character root remains at floor height. Horizontal travel retains the head-steered locomotion mapping and movement multiplier; hand reach uses character scale.

World-space hand smoothing suppresses small jitter more strongly than deliberate movement. Reacquisition after missing observations does not create a velocity spike. Targets are solved against the loaded character's actual two-bone arm geometry, with reach limits and a persistent elbow bend plane to avoid sudden elbow flips. IK blends over authored/walking arm motion; the other joints retain their existing behavior. This reconstructs and briefly retains moving hand targets, rather than building a room mesh or measuring hidden shoulders and elbows.

## Calibrate POV reach

Enable Hand tracking and set the starting POV pose, then open **Calibrate reach** in Phone mapping. Select the free hand and enter approximate hand-to-phone distances for a relaxed bent elbow and a comfortable full reach (defaults: 30 and 65 cm). Hold the phone near your eyes and keep the open palm facing its rear camera. Hold each pose still for about one second, test bending/extending in the live character, then save or cancel. Recording is blocked until calibration is saved or cancelled.

Each capture requires a confident, fully visible palm, stable image position/size, and stable phone pose. Full reach must show a smaller apparent palm than rest. Focal-normalized palm width is corrected for foreshortening and off-center wrist rays before mapping reciprocal image size into the entered radial distance range. Hand-relative 3D geometry supplies the palm orientation when available; older builds use image-relative z. Nearly edge-on or collapsed palms hold the last usable distance. Temporal filtering and a bounded depth-change rate suppress one-frame reach jumps. This still estimates depth from apparent hand size, rather than measuring it; model errors and severe occlusion can affect it. Profiles are separate for each hand and stay in the current phone session. Cancellation preserves an earlier saved profile, while disconnection clears profiles. Recalibrate after changing the phone grip or position.

An outward-moving hand near an image edge can extrapolate for at most 250 ms with decaying velocity. Interior occlusion holds rather than extrapolates. After 850 ms without a confident observation, the arm blends back toward the underlying pose, reaching rest by 1.3 seconds. Reacquisition smoothly corrects the estimate. A missing detector also expires the held pose. Pause freezes the live pose; resume resets prediction history. Realignment, disconnect and role/target changes clear tracking state. During a take, hand tracking cannot be toggled.

The diagnostic panel shows phone image coordinates on a neutral background. It does not overlay the landmarks onto the virtual camera image, whose field of view can differ, and it does not stream the actual phone image. The engine derives bounded flexion for all three joints of each finger and a palm frame from the 21 landmarks. Finger curls and wrist orientation are smoothed, held through short occlusions, and blended back to the authored pose as tracking expires. The bundled humanoid and compatible DEF/Mixamo finger chains follow these poses; missing or incomplete finger chains remain unchanged. Finger and wrist rotations are saved in POV takes and replay after reloading the scene. This animates a grip but does not attach or pick up scene objects. Measured absolute depth is future work.

## Verification

`npm test` includes predictor/protocol/reach tests. The `POV hands` browser test in `tests/browser/phone-pov.spec.ts` covers synthetic native packets through the relay, the loaded rig, split visualization, pause/resume, independent hands, and recorded arm tracks. Existing POV and split-view browser tests cover compatibility.

A Mac/Xcode build and physical iPhone test are still required to validate native framework linking, rear-camera handedness, image orientation, detection latency, heat, partial-hand performance and the feel of assumed reach distance. Desktop automation does not establish native detection quality.
