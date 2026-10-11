# POV hand tracking

Worktree branch: `codex/pov-hand-tracking`.

## Try it

1. Run `npm ci`, then `npm run dev:phone` in this worktree.
2. On a Mac, open `ios/CompositionCamera.xcodeproj`. Allow Xcode to resolve the pinned MediaPipe package, select your signing team, and install on a physical ARKit-capable iPhone. The hand model is already bundled.
3. Pair the phone in **Phone mapping**, select **POV** and your character, enable **Hand tracking**, and set the starting pose.
4. Open **Split view**. Its phone-image-space diagnostic panel shows green landmarks and a green reach marker while a hand is visible. Orange dashed markers show predicted/held targets, with arrows for movement and separate left/right states. The camera pane shows the character's arm pose.
5. Raise a hand into the rear camera. Move it up or sideways, then let it exit an image edge. Record a POV take to save the resulting arm rotations.

## Behavior

The detector reuses ARKit's unmirrored landscape-right `capturedImage`, converts YUV to BGRA on a serial background queue, and runs MediaPipe video inference at up to 15 Hz with one frame in flight. No phone camera video is uploaded. AR pose updates retain their existing 30 Hz path and have independent network backpressure.

Hand packets carry 21 landmarks, handedness confidence, image intrinsics, capture-time physical camera pose, sequence and timestamp. The relay validates bounds, unique identities, and independent hand sequence/time ordering. Late results are discarded. Original camera-only clients remain compatible.

The desktop estimates a hand target at a fixed 45 cm radial distance from the phone; image coordinates guide direction rather than absolute depth. Capture-time camera rotation compensates velocity estimation. Targets are mapped into the calibrated virtual POV and solved against the loaded character's actual two-bone arm geometry, with natural elbow poles and reach limits. IK blends over authored/walking arm motion; the other joints retain their existing behavior.

An outward-moving hand near an image edge can extrapolate for at most 250 ms with decaying velocity. Interior occlusion holds rather than extrapolates. After 850 ms without a confident observation, the arm blends back toward the underlying pose, reaching rest by 1.3 seconds. Reacquisition smoothly corrects the estimate. A missing detector also expires the held pose. Pause freezes the live pose; resume resets prediction history. Realignment, disconnect and role/target changes clear tracking state. During a take, hand tracking cannot be toggled.

The diagnostic panel shows phone image coordinates on a neutral background. It does not overlay the landmarks onto the virtual camera image, whose field of view can differ, and it does not stream the actual phone image. Finger articulation and measured absolute depth are future work.

## Verification

`npm test` includes predictor/protocol/reach tests. The `POV hands` browser test in `tests/browser/phone-pov.spec.ts` covers synthetic native packets through the relay, the loaded rig, split visualization, pause/resume, independent hands, and recorded arm tracks. Existing POV and split-view browser tests cover compatibility.

A Mac/Xcode build and physical iPhone test are still required to validate native framework linking, rear-camera handedness, image orientation, detection latency, heat, partial-hand performance and the feel of assumed reach distance. Desktop automation does not establish native detection quality.
