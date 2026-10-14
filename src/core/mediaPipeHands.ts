import { Quaternion, Vector3 } from 'three';
import { palmProjection } from './handGeometry';
import { HAND_RECEIPT_TIMEOUT, isHandCaptureFresh } from './handTrackingPolicy';
import { handArticulation, type HandArticulation } from './handPose';
import { createOneEuroFilter, createOneEuroPoseFilter, handFilterModes, type HandFilterMode } from './handSmoothing';
import { createHandPoseConstraints } from './handConstraints';
import { ASSUMED_HAND_DEPTH, handCameraPoint, measuredHandRange, smoothArticulation, type PhoneHands, type HandSide, type HandSnapshot } from './phoneHands';
import type { MotionSample } from './phoneMotion';
import { handReachScaleSchema } from './phoneSettings';
import type { Vec3 } from './project';

type HandCamera = Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion'>;
type HandReference = { cameraPosition: Vector3; rotation: Quaternion; eyePosition: Vector3; bodyPosition: Vector3; scale: number };
function finitePosition(value: Vec3) { return value.length === 3 && value.every(Number.isFinite); }
function validRotation(value: HandCamera['cameraQuaternion']) { return value.length === 4 && value.every(Number.isFinite) && Math.hypot(...value) > 1e-6; }

/** One position/velocity Kalman state. Predictions advance only on a new camera capture. */
function wristAxis() {
  let position = 0, velocity = 0, p00 = .0009, p01 = 0, p11 = .04, initialized = false;
  return {
    observe(value: number, dt: number, confidence: number, restart: boolean) {
      if (!initialized || restart) {
        position = value; velocity = 0; p00 = .0009; p01 = 0; p11 = .04; initialized = true;
        return position;
      }
      const accelerationVariance = 1.2 ** 2;
      position += velocity * dt;
      p00 += 2 * dt * p01 + dt * dt * p11 + accelerationVariance * dt ** 4 / 4;
      p01 += dt * p11 + accelerationVariance * dt ** 3 / 2;
      p11 += accelerationVariance * dt * dt;
      const variance = (.012 + (1 - confidence) * .025) ** 2;
      const residual = Math.max(-.1, Math.min(.1, value - position));
      const gain = p00 / (p00 + variance), velocityGain = p01 / (p00 + variance);
      position += gain * residual;
      velocity = Math.max(-1, Math.min(1, velocity + velocityGain * residual));
      const before00 = p00, before01 = p01;
      p00 -= gain * before00; p01 -= gain * before01; p11 -= velocityGain * before01;
      return position;
    },
  };
}

/** One chosen hand: RGB geometry, optional reliable capture-time LiDAR range, no SAM or occlusion extrapolation. */
export function createMediaPipeHands() {
  let reference: HandReference | undefined;
  let selectedSide: HandSide = 'Left', lastSeq = -1, lastTime = -1;
  let filterMode: HandFilterMode = 'kalman';
  let reachScale = 1, displayedReachScale = 1;
  let observed = false, seenAt = -Infinity, captureTime = -Infinity, sampledAt: number | undefined;
  let captureAgeAtReceipt = 0, geometryQuality = 0, learnedWidth: number | undefined, widthLearningStarted = -Infinity;
  const widths: number[] = [];
  let packet: PhoneHands | undefined, hand: PhoneHands['hands'][number] | undefined;
  let axes = [wristAxis(), wristAxis(), wristAxis()], position: Vector3 | undefined, displayed: Vector3 | undefined;
  const euroAxes = [createOneEuroFilter({ beta: 8 }), createOneEuroFilter({ beta: 8 }), createOneEuroFilter({ beta: 8 })];
  const euroPose = createOneEuroPoseFilter();
  const poseConstraints = createHandPoseConstraints();
  let depthSource: 'sensor' | 'assumed' = 'assumed', rangeBefore: number | undefined, depthPending: number | undefined;
  let articulation: HandArticulation | undefined, displayedPose: HandArticulation | undefined, weight = 0;
  function clear() {
    displayedReachScale = reachScale;
    observed = false; seenAt = captureTime = -Infinity; sampledAt = undefined; packet = undefined; hand = undefined;
    axes = [wristAxis(), wristAxis(), wristAxis()]; position = displayed = undefined;
    euroAxes.forEach(axis => axis.reset()); euroPose.reset();
    poseConstraints.reset(); depthSource = 'assumed'; rangeBefore = depthPending = undefined;
    articulation = displayedPose = undefined; weight = 0;
    captureAgeAtReceipt = geometryQuality = 0; learnedWidth = undefined; widthLearningStarted = -Infinity; widths.length = 0;
  }
  return {
    /** Amplify the estimated reach without changing physical depth or estimator state. */
    setReachScale(value: number) {
      if (!handReachScaleSchema.safeParse(value).success) return false;
      reachScale = value;
      if (!displayed) displayedReachScale = value;
      return true;
    },
    /** Calibrate ARKit's fixed world into the humanoid's starting eye/body frame. */
    setReference(camera: HandCamera, view: MotionSample, scale: number, bodyPosition: Vec3) {
      if (!finitePosition(camera.cameraPosition) || !validRotation(camera.cameraQuaternion)
        || !finitePosition(view.position) || !validRotation(view.quaternion)
        || !finitePosition(bodyPosition) || !Number.isFinite(scale) || scale <= 0) return false;
      reference = { cameraPosition: new Vector3(...camera.cameraPosition), eyePosition: new Vector3(...view.position),
        bodyPosition: new Vector3(...bodyPosition), scale,
        rotation: new Quaternion(...view.quaternion).normalize().multiply(new Quaternion(...camera.cameraQuaternion).normalize().invert()) };
      clear(); lastSeq = lastTime = -1;
      return true;
    },
    clearReference() { reference = undefined; clear(); lastSeq = lastTime = -1; },
    setFilter(mode: HandFilterMode) {
      if (!handFilterModes.includes(mode) || mode === filterMode) return;
      filterMode = mode;
      // Change only estimator state. Identity, size learning and observation freshness survive a live swap.
      axes = [wristAxis(), wristAxis(), wristAxis()];
      const seed = displayed ?? position;
      if (seed) {
        position = seed.clone();
        seed.toArray().forEach((value, axis) => {
          axes[axis].observe(value, 0, geometryQuality, true); euroAxes[axis].reset(value, captureTime);
        });
      } else euroAxes.forEach(axis => axis.reset());
      articulation = articulation ? displayedPose ?? articulation : undefined;
      euroPose.reset(articulation, captureTime);
    },
    resolve(input: PhoneHands, side: HandSide): PhoneHands {
      if (side !== selectedSide) { selectedSide = side; clear(); }
      // Never borrow the other hand when the chosen hand is out of frame.
      const chosen = input.hands.find(candidate => candidate.side === side);
      return { ...input, hands: chosen ? [{ side, confidence: chosen.confidence, landmarks: chosen.landmarks,
        ...(chosen.depth !== undefined ? { depth: chosen.depth, depthQuality: chosen.depthQuality } : {}),
        ...(chosen.handedness ? { handedness: chosen.handedness } : {}),
        ...(chosen.worldLandmarks ? { worldLandmarks: chosen.worldLandmarks } : {}) }] : [] };
    },
    ingest(input: PhoneHands, now: number, options: { captureAge?: number; resolved?: boolean } = {}) {
      const age = options.captureAge ?? 0;
      if (!Number.isFinite(now) || !Number.isFinite(input.seq) || !Number.isFinite(input.time)
        || reference && (!finitePosition(input.cameraPosition) || !validRotation(input.cameraQuaternion))
        || !isHandCaptureFresh(age) || input.seq <= lastSeq || input.time <= lastTime) return false;
      lastSeq = input.seq; lastTime = input.time; observed = false;
      const candidate = input.hands.find(value => value.side === selectedSide), wrist = candidate?.landmarks[0];
      if (input.status !== 'tracking' || !candidate || candidate.confidence < .5 || !wrist
        || candidate.landmarks.length !== 21 || candidate.landmarks.some(point => point.some(value => !Number.isFinite(value)))
        || wrist[0] < 0 || wrist[0] > 1 || wrist[1] < 0 || wrist[1] > 1
        || candidate.handedness && candidate.handedness.confidence >= .5 && candidate.handedness.side !== selectedSide) return true;
      // Apparent palm size changes with reach. This is a bounded monocular estimate, never measured depth.
      // Palm-base width is much less affected by making a fist than fingertip spread.
      const palm = palmProjection(candidate.landmarks, input.intrinsics, candidate.worldLandmarks);
      if (palm?.width !== undefined && palm.width >= .04 && palm.width <= .12) {
        if (learnedWidth === undefined) widthLearningStarted = input.time;
        // Hand size is constant. Bootstrap a robust width, then stop per-frame model-scale noise moving the wrist.
        if (input.time - widthLearningStarted <= 1) {
          if (widths.length === 61) widths.shift();
          widths.push(palm.width);
          const sorted = [...widths].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
          learnedWidth = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
        }
      }
      geometryQuality = palm?.quality ?? .55;
      // Reach is camera-relative even when the filter below stores a fixed world-space wrist.
      const estimated = palm ? Math.max(.25, Math.min(.85, (learnedWidth ?? .08) / palm.span)) : rangeBefore ?? ASSUMED_HAND_DEPTH;
      const measured = measuredHandRange(input, selectedSide), quality = candidate.depthQuality;
      const reliable = measured && quality && quality.support >= 4 && quality.spread <= .04
        && measured.distance >= .15 && measured.distance <= 1.2
        && (!palm || measured.distance >= estimated * .5 && measured.distance <= estimated * 1.8);
      let range = estimated; depthSource = 'assumed';
      if (reliable) {
        const sudden = rangeBefore !== undefined && input.time - captureTime < .15 && Math.abs(measured.distance - rangeBefore) > .18;
        const confirmed = depthPending !== undefined && Math.abs(depthPending - measured.distance) < .06;
        if (!sudden || confirmed) { range = measured.distance; depthSource = 'sensor'; depthPending = undefined; }
        else { depthPending = measured.distance; range = rangeBefore!; }
      } else depthPending = undefined;
      rangeBefore = range;
      const measurement = handCameraPoint([wrist[0], wrist[1]], input.intrinsics, range);
      const captureRotation = reference ? reference.rotation.clone().multiply(new Quaternion(...input.cameraQuaternion).normalize()) : undefined;
      if (reference && captureRotation) measurement.applyQuaternion(new Quaternion(...input.cameraQuaternion).normalize())
        .add(new Vector3(...input.cameraPosition).sub(reference.cameraPosition)).applyQuaternion(reference.rotation);
      const gap = input.time - captureTime, restart = gap > .3;
      const dt = Math.max(.001, Math.min(.1, gap));
      position = new Vector3(...measurement.toArray().map((value, axis) => {
        if (filterMode === 'kalman') return axes[axis].observe(value, dt, geometryQuality, restart);
        // Bound an isolated landmark jump before estimating adaptive speed, as the Kalman residual does.
        const previous = position?.getComponent(axis);
        const bounded = previous === undefined || restart ? value : previous
          + Math.max(-.1, Math.min(.1, value - previous)) * (.25 + .75 * geometryQuality);
        return euroAxes[axis].filter(bounded, input.time) ?? bounded;
      }));
      displayed ??= position.clone();
      articulation = handArticulation(candidate.landmarks, input.intrinsics, selectedSide, candidate.worldLandmarks);
      // Camera rotation is part of the observation, before temporal/anatomical filtering. Looking
      // away from a stationary palm must not rotate its world-space orientation at render time.
      if (articulation?.palmQuaternion && captureRotation) articulation.palmQuaternion = captureRotation
        .multiply(new Quaternion(...articulation.palmQuaternion)).normalize().toArray();
      if (articulation) articulation = poseConstraints.constrain(articulation, input.time);
      if (filterMode === 'one-euro') {
        if (articulation) articulation = euroPose.filter(articulation, input.time);
        else euroPose.reset();
      }
      packet = input; hand = candidate; captureTime = input.time; seenAt = now; captureAgeAtReceipt = age; observed = true;
      return true;
    },
    sample(now: number, view?: MotionSample, context?: { cameraPosition: Vec3; bodyPosition: Vec3 }): HandSnapshot[] {
      const elapsed = sampledAt === undefined ? 1 / 60 : Math.max(0, now - sampledAt);
      const dt = Math.min(.1, elapsed), receiptAge = Math.max(0, now - seenAt), age = captureAgeAtReceipt + receiptAge;
      sampledAt = now;
      displayedReachScale += (reachScale - displayedReachScale) * (1 - Math.exp(-elapsed / .12));
      const visible = observed && receiptAge < HAND_RECEIPT_TIMEOUT && isHandCaptureFresh(age) && !!view;
      // Arm IK blends from its body-side rest pose. Both loss and reacquisition deliberately take time.
      weight += ((visible ? 1 : 0) - weight) * (1 - Math.exp(-elapsed / (visible ? .32 : .45)));
      if (weight < .003) weight = 0;
      if (visible && position && displayed) {
        const delta = position.clone().sub(displayed).multiplyScalar(1 - Math.exp(-dt / .07));
        displayed.add(delta.clampLength(0, .8 * dt));
        // Euro already smooths captures adaptively; only short render interpolation remains in that mode.
        if (articulation) displayedPose = smoothArticulation(articulation, displayedPose, 1 - Math.exp(-dt / (filterMode === 'one-euro' ? .035 : .1)));
      }
      return (['Left', 'Right'] as const).map(side => {
        if (side !== selectedSide || !packet || !hand || !displayed || !view) return {
          side, phase: 'resting', weight: 0, target: [0, 0, 0], screen: [.5, 1], velocity: [0, 0], landmarks: [], confidence: 0,
        } as HandSnapshot;
        const rotation = new Quaternion(...view.quaternion), target = displayed.clone();
        if (reference) {
          // Estimator distances, variances and speed limits stay in physical meters at every rig scale.
          const effectiveScale = reference.scale * displayedReachScale;
          target.multiplyScalar(effectiveScale).add(reference.eyePosition);
          if (context && finitePosition(context.cameraPosition) && finitePosition(context.bodyPosition)) {
            // Walking may use head steering or a movement multiplier. Apply only the difference
            // from physical SLAM travel; vertical capture motion always remains world anchored.
            const correction = new Vector3(...context.bodyPosition).sub(reference.bodyPosition)
              .sub(new Vector3(...context.cameraPosition).sub(reference.cameraPosition).applyQuaternion(reference.rotation).multiplyScalar(effectiveScale));
            target.x += correction.x; target.z += correction.z;
          }
        } else target.multiplyScalar(displayedReachScale).applyQuaternion(rotation).add(new Vector3(...view.position));
        // A malformed current finger observation must not expose a cached fist as a fresh grip.
        const pose = displayedPose && (!visible || articulation) ? { ...displayedPose, ...(!reference && displayedPose.palmQuaternion ? { palmQuaternion: rotation.clone()
          .multiply(new Quaternion(...displayedPose.palmQuaternion)).normalize().toArray() as HandArticulation['palmQuaternion'] } : {}) } : undefined;
        return { side, phase: visible ? 'visible' : weight ? 'returning' : 'resting', weight, target: target.toArray(),
          screen: [hand.landmarks[0][0], hand.landmarks[0][1]], velocity: [0, 0], landmarks: hand.landmarks,
          confidence: geometryQuality, articulation: pose, depthSource, captureAge: age } as HandSnapshot;
      });
    },
    reset() { clear(); lastSeq = lastTime = -1; },
  };
}
