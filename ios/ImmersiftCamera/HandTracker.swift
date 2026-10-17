import ARKit
import CoreImage
import ImageIO
import MediaPipeTasksVision
import UIKit
import Vision
import simd

/// Shares ARKit's rear-camera frames; inference and YUV conversion never block POV updates.
final class HandTracker {
    private let queue = DispatchQueue(label: "composition.hand-tracker", qos: .userInitiated)
    private let videoQueue = DispatchQueue(label: "composition.sensor-video", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let videoContext = CIContext(options: [.cacheIntermediates: false])
    private var detector: HandLandmarker?
    // Submission and lifecycle bookkeeping belongs to the main queue.
    private var busy = false
    private var lastSubmitted: TimeInterval = -1
    private var lastSensorSubmitted: TimeInterval = -1
    private var videoBusy = false
    private var lastVideoSubmitted: TimeInterval = -1
    private var revision = 0
    private var processingSeconds: TimeInterval = 1.0 / 20
    // Detector, recyclable buffers, and identity history belong to the serial inference queue.
    private var pixelPool: CVPixelBufferPool?
    private var poolWidth = 0, poolHeight = 0
    private var identityTracks: [String: IdentityTrack] = [:]
    private var lastForearmAt: TimeInterval = -1

    private struct DepthMeasurement {
        let value: Double
        let support: Int
        let spread: Double
    }

    private struct HandCandidate {
        let rawSide: String
        let confidence: Double
        let points: [[Double]]
        let geometry: [[Double]]?
        let depth: DepthMeasurement?
        let localRay: SIMD3<Float>
        let worldRay: SIMD3<Float>
        let shape: [Double]
    }

    private struct IdentityTrack {
        let position: SIMD3<Float>
        let velocity: SIMD3<Float>
        let time: TimeInterval
        let shape: [Double]
        let depthTime: TimeInterval?
    }

    func reset() {
        dispatchPrecondition(condition: .onQueue(.main))
        revision += 1; lastSubmitted = -1; lastSensorSubmitted = -1; lastVideoSubmitted = -1; processingSeconds = 1.0 / 20
        // An old inference keeps its slot until it finishes; resets cannot build a frame backlog.
        queue.async {
            self.detector = nil; self.pixelPool = nil; self.poolWidth = 0; self.poolHeight = 0
            self.identityTracks.removeAll(); self.lastForearmAt = -1
        }
    }

    /// RGB preview has its own encoder slot and cadence; MediaPipe and SAM never gate its captures.
    func submitVideo(_ frame: ARFrame, mediaPipeOnly: Bool = false, completion: @escaping ([String: Any]) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        let thermal = ProcessInfo.processInfo.thermalState
        let cadence: Double = thermal == .nominal ? 30 : thermal == .fair ? 22 : 15
        // AR timestamps can straddle a nominal 30 Hz boundary by fractions of a millisecond.
        guard !videoBusy, frame.timestamp - lastVideoSubmitted >= 1.0 / cadence - 0.001 else { return }
        videoBusy = true; lastVideoSubmitted = frame.timestamp
        let current = revision, pixels = frame.capturedImage
        videoQueue.async {
            let sourceWidth = CVPixelBufferGetWidth(pixels), sourceHeight = CVPixelBufferGetHeight(pixels)
            let scale = min(1.0, 640.0 / Double(sourceWidth))
            let image = CIImage(cvPixelBuffer: pixels).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            let compression = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
            let jpeg = self.videoContext.jpegRepresentation(of: image, colorSpace: CGColorSpaceCreateDeviceRGB(), options: [compression: 0.6])
            let rawPose = frame.camera.viewMatrix(for: .landscapeRight).inverse
            let p = rawPose.columns.3, q = simd_normalize(simd_quatf(rawPose)).vector
            let intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
            var images: [String: Any] = ["rgb": ["width": Int(Double(sourceWidth) * scale), "height": Int(Double(sourceHeight) * scale),
                "jpeg": jpeg?.base64EncodedString() ?? ""],
                "camera": ["cameraPosition": [p.x, p.y, p.z], "cameraQuaternion": [q.x, q.y, q.z, q.w],
                    "intrinsics": [Double(intrinsics.columns.0.x) / Double(size.width), Double(intrinsics.columns.1.y) / Double(size.height),
                                   Double(intrinsics.columns.2.x) / Double(size.width), Double(intrinsics.columns.2.y) / Double(size.height)]]]
            if !mediaPipeOnly, let depth = self.sensorDepth(frame) { images["depth"] = depth }
            let captured = images
            DispatchQueue.main.async {
                self.videoBusy = false
                guard current == self.revision, let jpeg, jpeg.count < 400_000 else { return }
                completion(captured)
            }
        }
    }

    func submit(_ frame: ARFrame, captureSensors: Bool = false, mediaPipeOnly: Bool = false,
                completion: @escaping ([[String: Any]], String?, [String: Any]?) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        let thermal = ProcessInfo.processInfo.thermalState
        let thermalLimit: Double = thermal == .nominal ? 30 : thermal == .fair ? 22 : 15
        let cadence = min(thermalLimit, max(15, 1.0 / max(1.0 / 30, processingSeconds * 1.35)))
        guard !busy, frame.timestamp - lastSubmitted >= 1.0 / cadence - 0.001 else { return }
        busy = true; lastSubmitted = frame.timestamp
        let capture = captureSensors && frame.timestamp - lastSensorSubmitted >= 1.0 / 15
        if capture { lastSensorSubmitted = frame.timestamp }
        let current = revision, pixels = frame.capturedImage, timestamp = Int(frame.timestamp * 1000)
        let allowForearm = !mediaPipeOnly && thermal == .nominal && processingSeconds < 0.04
        queue.async {
            let started = ProcessInfo.processInfo.systemUptime
            var hands: [[String: Any]] = [], failure: String?, sensorImages: [String: Any]?
            do {
                if self.detector == nil {
                    guard let path = Bundle.main.path(forResource: "hand_landmarker", ofType: "task") else {
                        throw NSError(domain: "HandTracker", code: 1, userInfo: [NSLocalizedDescriptionKey: "Hand model missing from app bundle."])
                    }
                    let options = HandLandmarkerOptions()
                    options.baseOptions.modelAssetPath = path
                    options.runningMode = .video
                    options.numHands = mediaPipeOnly ? 1 : 2
                    options.minHandDetectionConfidence = 0.65
                    options.minHandPresenceConfidence = 0.65
                    options.minTrackingConfidence = 0.6
                    self.detector = try HandLandmarker(options: options)
                }
                // ARKit supplies bi-planar YUV; MediaPipe's pixel-buffer input needs BGRA.
                let sourceWidth = CVPixelBufferGetWidth(pixels), sourceHeight = CVPixelBufferGetHeight(pixels)
                let scale = min(1.0, 640.0 / Double(sourceWidth))
                let width = Int(Double(sourceWidth) * scale), height = Int(Double(sourceHeight) * scale)
                let output = try self.cameraBuffer(width: width, height: height)
                self.context.render(CIImage(cvPixelBuffer: pixels).transformed(by: CGAffineTransform(scaleX: scale, y: scale)), to: output)
                // Native ARKit pixels are unmirrored landscape-right, matching the POV view matrix.
                let image = try MPImage(pixelBuffer: output, orientation: .up)
                let result = try self.detector!.detect(videoFrame: image, timestampInMilliseconds: timestamp)
                let camera = frame.camera.viewMatrix(for: .landscapeRight).inverse
                let origin = SIMD3<Float>(camera.columns.3.x, camera.columns.3.y, camera.columns.3.z)
                let rotation = simd_quatf(camera)
                let intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
                let fx = Double(intrinsics.columns.0.x) / Double(size.width), fy = Double(intrinsics.columns.1.y) / Double(size.height)
                let cx = Double(intrinsics.columns.2.x) / Double(size.width), cy = Double(intrinsics.columns.2.y) / Double(size.height)
                var candidates: [HandCandidate] = []
                for (index, landmarks) in result.landmarks.prefix(2).enumerated() {
                    guard landmarks.count == 21, index < result.handedness.count,
                          let category = result.handedness[index].first,
                          let side = category.categoryName, ["Left", "Right"].contains(side),
                          category.score.isFinite, category.score >= 0.5 else { continue }
                    let points = landmarks.map { landmark -> [Double] in
                        [Double(landmark.x), Double(landmark.y), Double(landmark.z)].map(self.rounded)
                    }
                    guard points.allSatisfy({ $0.allSatisfy(\.isFinite) }) else { continue }
                    var geometry: [[Double]]?
                    if index < result.worldLandmarks.count, result.worldLandmarks[index].count == 21 {
                        let values = result.worldLandmarks[index].map { landmark -> [Double] in
                            [Double(landmark.x), Double(landmark.y), Double(landmark.z)].map(self.rounded)
                        }
                        if values.allSatisfy({ $0.allSatisfy(\.isFinite) }) { geometry = values }
                    }
                    if mediaPipeOnly {
                        var hand: [String: Any] = ["side": side, "confidence": Double(category.score), "landmarks": points]
                        if let geometry { hand["worldLandmarks"] = geometry }
                        if let depth = self.handDepth(frame, landmarks: points, worldLandmarks: geometry) {
                            hand["depth"] = self.rounded(depth.value)
                            hand["depthQuality"] = ["support": depth.support, "spread": self.rounded(depth.spread)]
                        }
                        hands.append(hand)
                        continue
                    }
                    let wrist = points[0]
                    let ray = simd_normalize(SIMD3<Float>(Float((wrist[0] - cx) / fx), Float(-(wrist[1] - cy) / fy), -1))
                    candidates.append(HandCandidate(rawSide: side, confidence: Double(category.score), points: points,
                        geometry: geometry, depth: self.handDepth(frame, landmarks: points, worldLandmarks: geometry),
                        localRay: ray, worldRay: rotation.act(ray), shape: self.palmShape(geometry ?? points)))
                }
                let assigned = mediaPipeOnly ? [] : self.assignIdentities(candidates, origin: origin, time: frame.timestamp)
                for (index, candidate) in candidates.enumerated() {
                    let side = assigned[index], previous = self.identityTracks[side]
                    let distance = candidate.depth.map { Float($0.value) / -candidate.localRay.z }
                        ?? previous.map { min(2, max(0.15, simd_distance($0.position, origin))) } ?? 0.45
                    let position = origin + candidate.worldRay * distance
                    var velocity = SIMD3<Float>(repeating: 0)
                    if let previous, frame.timestamp > previous.time, frame.timestamp - previous.time <= 0.35 {
                        let movement = (position - previous.position) / Float(frame.timestamp - previous.time)
                        let speed = simd_length(movement)
                        velocity = previous.velocity * 0.5 + movement * min(1, 2 / max(0.001, speed)) * 0.5
                    }
                    self.identityTracks[side] = IdentityTrack(position: position, velocity: velocity, time: frame.timestamp, shape: candidate.shape,
                        depthTime: candidate.depth == nil ? previous?.depthTime : frame.timestamp)
                    // Classifier certainty is side evidence; the desktop evaluates wrist/finger quality independently.
                    var hand: [String: Any] = ["side": side, "confidence": candidate.confidence, "landmarks": candidate.points,
                        "handedness": ["side": candidate.rawSide, "confidence": candidate.confidence]]
                    if let geometry = candidate.geometry { hand["worldLandmarks"] = geometry }
                    if let depth = candidate.depth {
                        hand["depth"] = self.rounded(depth.value)
                        hand["depthQuality"] = ["support": depth.support, "spread": self.rounded(depth.spread)]
                    }
                    hands.append(hand)
                }
                // Body-pose detection needs enough body in view. Missing/ambiguous elbows contribute no evidence.
                if allowForearm, !hands.isEmpty, frame.timestamp - self.lastForearmAt >= 0.5 {
                    self.lastForearmAt = frame.timestamp
                    self.attachForearms(to: &hands, pixels: output)
                }
                if capture { sensorImages = self.sensorImages(frame, pixels: output) }
            } catch { failure = String(error.localizedDescription.prefix(200)) }
            let elapsed = ProcessInfo.processInfo.systemUptime - started
            DispatchQueue.main.async {
                self.busy = false
                guard current == self.revision else { return }
                self.processingSeconds += (min(0.25, max(0.001, elapsed)) - self.processingSeconds) * 0.15
                completion(hands, failure, sensorImages)
            }
        }
    }

    /// Encode the exact frame used for landmarks, on the serial inference queue. No rotated or mirrored preview pixels.
    private func sensorImages(_ frame: ARFrame, pixels: CVPixelBuffer) -> [String: Any]? {
        let compression = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard let jpeg = context.jpegRepresentation(of: CIImage(cvPixelBuffer: pixels), colorSpace: CGColorSpaceCreateDeviceRGB(),
            options: [compression: 0.6]), jpeg.count < 400_000 else { return nil }
        var images: [String: Any] = ["rgb": ["width": CVPixelBufferGetWidth(pixels), "height": CVPixelBufferGetHeight(pixels),
            "jpeg": jpeg.base64EncodedString()]]
        if let depth = sensorDepth(frame) { images["depth"] = depth }
        return images
    }

    /// Zero is an invalid depth sentinel; every other sample is finite metres with its ARKit confidence.
    private func sensorDepth(_ frame: ARFrame) -> [String: Any]? {
        guard let data = frame.sceneDepth, let confidence = data.confidenceMap else { return nil }
        let depth = data.depthMap, sourceWidth = CVPixelBufferGetWidth(depth), sourceHeight = CVPixelBufferGetHeight(depth)
        guard sourceWidth > 0, sourceHeight > 0, CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
              CVPixelBufferGetWidth(confidence) == sourceWidth, CVPixelBufferGetHeight(confidence) == sourceHeight,
              CVPixelBufferLockBaseAddress(depth, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        guard CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) }
        guard let depthBase = CVPixelBufferGetBaseAddress(depth), let confidenceBase = CVPixelBufferGetBaseAddress(confidence) else { return nil }
        let scale = min(1, min(96.0 / Double(sourceWidth), 72.0 / Double(sourceHeight)))
        let width = max(1, Int(Double(sourceWidth) * scale)), height = max(1, Int(Double(sourceHeight) * scale))
        let depthStride = CVPixelBufferGetBytesPerRow(depth), confidenceStride = CVPixelBufferGetBytesPerRow(confidence)
        var distances = Data(capacity: width * height * 4), levels = Data(capacity: width * height)
        for row in 0..<height {
            let sourceRow = min(sourceHeight - 1, Int((Double(row) + 0.5) * Double(sourceHeight) / Double(height)))
            let values = depthBase.advanced(by: sourceRow * depthStride).assumingMemoryBound(to: Float.self)
            let confidences = confidenceBase.advanced(by: sourceRow * confidenceStride).assumingMemoryBound(to: UInt8.self)
            for column in 0..<width {
                let sourceColumn = min(sourceWidth - 1, Int((Double(column) + 0.5) * Double(sourceWidth) / Double(width)))
                let value = values[sourceColumn], confidence = min(2, confidences[sourceColumn])
                let valid = value.isFinite && value > 0 && value <= 20 && confidence > 0
                var bits = (valid ? value : Float(0)).bitPattern.littleEndian
                withUnsafeBytes(of: &bits) { distances.append(contentsOf: $0) }
                levels.append(valid ? confidence : 0)
            }
        }
        return ["width": width, "height": height, "metres": distances.base64EncodedString(), "confidence": levels.base64EncodedString()]
    }

    private func rounded(_ value: Double) -> Double { (value * 10000).rounded() / 10000 }

    private func cameraBuffer(width: Int, height: Int) throws -> CVPixelBuffer {
        if pixelPool == nil || poolWidth != width || poolHeight != height {
            let attributes: [CFString: Any] = [kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferIOSurfacePropertiesKey: [:]]
            let poolAttributes: [CFString: Any] = [kCVPixelBufferPoolMinimumBufferCountKey: 2,
                kCVPixelBufferPoolMaximumBufferAgeKey: 1.0]
            var pool: CVPixelBufferPool?
            let code = CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttributes as CFDictionary, attributes as CFDictionary, &pool)
            guard code == kCVReturnSuccess, let pool else { throw framePreparationError() }
            pixelPool = pool; poolWidth = width; poolHeight = height
        }
        var output: CVPixelBuffer?
        let auxiliary: [CFString: Any] = [kCVPixelBufferPoolAllocationThresholdKey: 3]
        guard let pool = pixelPool,
              CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(kCFAllocatorDefault, pool, auxiliary as CFDictionary, &output) == kCVReturnSuccess,
              let output else { throw framePreparationError() }
        return output
    }

    private func framePreparationError() -> NSError {
        NSError(domain: "HandTracker", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unable to prepare hand camera frame."])
    }

    private func palmShape(_ points: [[Double]]) -> [Double] {
        func length(_ a: Int, _ b: Int) -> Double {
            sqrt(zip(points[a], points[b]).reduce(0) { total, pair in total + pow(pair.0 - pair.1, 2) })
        }
        let fingers = [1, 5, 9, 13, 17].map { base in
            length(base, base + 1) + length(base + 1, base + 2) + length(base + 2, base + 3)
        }
        let scale = max(0.001, fingers.reduce(0, +) / Double(fingers.count))
        return (fingers + [5, 9, 13, 17].map { length(0, $0) }).map { $0 / scale }
    }

    /// At most two detections make exhaustive assignment cheap. Image ordering never determines identity.
    private func assignIdentities(_ candidates: [HandCandidate], origin: SIMD3<Float>, time: TimeInterval) -> [String] {
        identityTracks = identityTracks.filter { time >= $0.value.time && time - $0.value.time <= 1 }
        guard !candidates.isEmpty else { return [] }
        func cost(_ candidate: HandCandidate, side: String) -> Double {
            let labelCost = candidate.rawSide == side ? 0 : candidate.confidence * 0.18
            guard let track = identityTracks[side] else { return 0.55 + labelCost }
            let predicted = track.position + track.velocity * Float(min(0.15, max(0, time - track.time)))
            let direction = predicted - origin
            guard simd_length(direction) > 0.05 else { return 0.55 + labelCost }
            let cosine = min(1, max(-1, Double(simd_dot(simd_normalize(direction), candidate.worldRay))))
            let angle = acos(cosine)
            let shapeDifference = zip(track.shape, candidate.shape).reduce(0) { total, pair in total + abs(pair.0 - pair.1) }
                / Double(max(1, candidate.shape.count))
            var rangeCost = 0.0
            if let depth = candidate.depth, let measuredAt = track.depthTime, time - measuredAt < 0.5 {
                let range = depth.value / -Double(candidate.localRay.z)
                rangeCost = min(0.4, abs(range - Double(simd_length(direction))) * 1.5) / (1 + depth.spread * 20)
            }
            return angle * 3 + rangeCost + min(1, shapeDifference) * 0.1 + labelCost
        }
        if candidates.count == 1 {
            let side = candidates[0].rawSide, other = side == "Left" ? "Right" : "Left"
            if identityTracks[side] != nil, identityTracks[other] == nil { return [side] }
            return [cost(candidates[0], side: "Left") <= cost(candidates[0], side: "Right") ? "Left" : "Right"]
        }
        let normal = cost(candidates[0], side: "Left") + cost(candidates[1], side: "Right")
        let swapped = cost(candidates[0], side: "Right") + cost(candidates[1], side: "Left")
        return normal <= swapped ? ["Left", "Right"] : ["Right", "Left"]
    }

    /// Vision uses a bottom-left origin; outgoing elbows share MediaPipe's top-left image coordinates.
    /// Only this exact capture's confident wrist/elbow pair is used, and crowded matches are rejected.
    private func attachForearms(to hands: inout [[String: Any]], pixels: CVPixelBuffer) {
        let request = VNDetectHumanBodyPoseRequest()
        let handler = VNImageRequestHandler(cvPixelBuffer: pixels, orientation: .up, options: [:])
        do { try handler.perform([request]) } catch { return }
        let aspect = Double(CVPixelBufferGetHeight(pixels)) / Double(CVPixelBufferGetWidth(pixels))
        struct Forearm {
            let wrist: [Double]
            let elbow: [Double]
            let confidence: Double
        }
        var observations: [Forearm] = []
        let joints: [(VNHumanBodyPoseObservation.JointName, VNHumanBodyPoseObservation.JointName)] = [
            (.leftWrist, .leftElbow), (.rightWrist, .rightElbow)]
        for observation in request.results ?? [] {
            for (wristName, elbowName) in joints {
                guard let wrist = try? observation.recognizedPoint(wristName), let elbow = try? observation.recognizedPoint(elbowName),
                      wrist.confidence >= 0.8, elbow.confidence >= 0.8 else { continue }
                let w = [Double(wrist.location.x), 1 - Double(wrist.location.y)]
                let e = [Double(elbow.location.x), 1 - Double(elbow.location.y)]
                guard (w + e).allSatisfy({ $0.isFinite && (0...1).contains($0) }) else { continue }
                let length = hypot(w[0] - e[0], (w[1] - e[1]) * aspect)
                guard (0.04...0.8).contains(length) else { continue }
                observations.append(Forearm(wrist: w, elbow: e, confidence: Double(min(wrist.confidence, elbow.confidence))))
            }
        }
        var used = Set<Int>()
        for index in hands.indices {
            guard let points = hands[index]["landmarks"] as? [[Double]], points.count == 21 else { continue }
            let wrist = points[0], span = hypot(points[5][0] - points[17][0], (points[5][1] - points[17][1]) * aspect)
            let tolerance = min(0.06, max(0.025, span * 0.45))
            let matches = observations.enumerated().map { candidate in
                (index: candidate.offset, distance: hypot(wrist[0] - candidate.element.wrist[0], (wrist[1] - candidate.element.wrist[1]) * aspect))
            }.sorted { $0.distance < $1.distance }
            guard let match = matches.first, match.distance <= tolerance, !used.contains(match.index),
                  matches.count < 2 || matches[1].distance > match.distance * 1.5 + 0.01 else { continue }
            let observation = observations[match.index]
            // A body wrist must also belong clearly to this hand rather than the neighboring hand.
            let otherDistances = hands.indices.filter { $0 != index }.compactMap { other -> Double? in
                guard let landmarks = hands[other]["landmarks"] as? [[Double]], !landmarks.isEmpty else { return nil }
                return hypot(landmarks[0][0] - observation.wrist[0], (landmarks[0][1] - observation.wrist[1]) * aspect)
            }
            guard otherDistances.allSatisfy({ $0 > match.distance * 1.5 + 0.01 }) else { continue }
            used.insert(match.index)
            hands[index]["forearm"] = ["elbow": observation.elbow.map(rounded),
                "confidence": observation.confidence * (1 - match.distance / tolerance * 0.2)]
        }
    }

    /// Raw, capture-time LiDAR depth is axial meters from the camera plane, not radial reach.
    /// Missing or ambiguous foreground samples leave the desktop's reach estimate in charge.
    private func handDepth(_ frame: ARFrame, landmarks: [[Double]], worldLandmarks: [[Double]]?) -> DepthMeasurement? {
        guard let data = frame.sceneDepth, let confidence = data.confidenceMap else { return nil }
        let depth = data.depthMap, width = CVPixelBufferGetWidth(depth), height = CVPixelBufferGetHeight(depth)
        guard width > 0, height > 0, CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
              CVPixelBufferGetWidth(confidence) == width, CVPixelBufferGetHeight(confidence) == height,
              CVPixelBufferLockBaseAddress(depth, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        guard CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) }
        guard let depthBase = CVPixelBufferGetBaseAddress(depth), let confidenceBase = CVPixelBufferGetBaseAddress(confidence) else { return nil }
        let depthStride = CVPixelBufferGetBytesPerRow(depth), confidenceStride = CVPixelBufferGetBytesPerRow(confidence)
        let wrist = landmarks[0], index = landmarks[5], pinky = landmarks[17]
        guard [wrist, index, pinky].allSatisfy({ $0.allSatisfy(\.isFinite) }) else { return nil }
        let palmWidth = hypot((index[0] - pinky[0]) * Double(width), (index[1] - pinky[1]) * Double(height))
        // Tiny palms cannot reliably distinguish skin from the wall behind it in a low-resolution depth map.
        guard palmWidth >= 5 else { return nil }
        let radius = min(2, max(1, Int((palmWidth * 0.08).rounded())))
        var samples: [Double] = [], visited = Set<Int>()
        // Stay close to the wrist, moving inward along the palm rather than sampling its background-facing edges.
        let centers = [wrist] + [5, 9, 13, 17].map { joint in
            zip(wrist, landmarks[joint]).map { pair in pair.0 * 0.65 + pair.1 * 0.35 }
        }
        for center in centers {
            guard center.allSatisfy(\.isFinite), (0..<1).contains(center[0]), (0..<1).contains(center[1]) else { continue }
            let x = Int(center[0] * Double(width)), y = Int(center[1] * Double(height))
            for row in max(0, y - radius)...min(height - 1, y + radius) {
                let values = depthBase.advanced(by: row * depthStride).assumingMemoryBound(to: Float.self)
                let levels = confidenceBase.advanced(by: row * confidenceStride).assumingMemoryBound(to: UInt8.self)
                for column in max(0, x - radius)...min(width - 1, x + radius) {
                    guard visited.insert(row * width + column).inserted,
                          levels[column] >= UInt8(ARConfidenceLevel.high.rawValue) else { continue }
                    let value = Double(values[column])
                    if value.isFinite, (0.15...2).contains(value) { samples.append(value) }
                }
            }
        }
        guard samples.count >= 5 else { return nil }
        samples.sort()
        let median = samples[samples.count / 2], tolerance = max(0.035, median * 0.08)
        let inliers = samples.filter { abs($0 - median) <= tolerance }
        guard inliers.count >= 5, Double(inliers.count) / Double(samples.count) >= 0.65 else { return nil }

        if let geometry = worldLandmarks, geometry.count == 21 {
            let a = geometry[5], b = geometry[17], intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
            let fx = Double(intrinsics.columns.0.x) / Double(size.width), fy = Double(intrinsics.columns.1.y) / Double(size.height)
            let cx = Double(intrinsics.columns.2.x) / Double(size.width), cy = Double(intrinsics.columns.2.y) / Double(size.height)
            let dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2]
            let metricWidth = sqrt(dx * dx + dy * dy + dz * dz)
            let rayX = ((index[0] + pinky[0]) * 0.5 - cx) / fx, rayY = ((index[1] + pinky[1]) * 0.5 - cy) / fy
            let projectedWidth = hypot(dx - rayX * dz, dy - rayY * dz)
            let imageSpan = hypot((index[0] - pinky[0]) / fx, (index[1] - pinky[1]) / fy)
            let expected = projectedWidth / imageSpan
            // MediaPipe's metric scale is approximate. Only reject large mismatches that suggest background leakage.
            if (0.025...0.15).contains(metricWidth), projectedWidth > metricWidth * 0.3, (0.15...2).contains(expected),
               median < expected * 0.45 - 0.05 || median > expected * 1.65 + 0.1 { return nil }
        }
        let value = inliers[inliers.count / 2]
        let deviations = inliers.map { abs($0 - value) }.sorted()
        return DepthMeasurement(value: value, support: inliers.count, spread: deviations[deviations.count / 2] * 1.4826)
    }
}
