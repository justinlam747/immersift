import ARKit
import CoreImage
import MediaPipeTasksVision
import UIKit

/// Shares ARKit's rear-camera frames; inference and YUV conversion never block POV updates.
final class HandTracker {
    private let queue = DispatchQueue(label: "composition.hand-tracker", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var detector: HandLandmarker?
    // Submission and lifecycle bookkeeping belongs to the main queue.
    private var busy = false
    private var lastSubmitted: TimeInterval = -1
    private var revision = 0

    func reset() {
        dispatchPrecondition(condition: .onQueue(.main))
        revision += 1; busy = false; lastSubmitted = -1
        queue.async { self.detector = nil }
    }

    func submit(_ frame: ARFrame, completion: @escaping ([[String: Any]], String?) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !busy, frame.timestamp - lastSubmitted >= 1.0 / 15 else { return }
        busy = true; lastSubmitted = frame.timestamp
        let current = revision, pixels = frame.capturedImage, timestamp = Int(frame.timestamp * 1000)
        queue.async {
            var hands: [[String: Any]] = [], failure: String?
            do {
                if self.detector == nil {
                    guard let path = Bundle.main.path(forResource: "hand_landmarker", ofType: "task") else {
                        throw NSError(domain: "HandTracker", code: 1, userInfo: [NSLocalizedDescriptionKey: "Hand model missing from app bundle."])
                    }
                    let options = HandLandmarkerOptions()
                    options.baseOptions.modelAssetPath = path
                    options.runningMode = .video
                    options.numHands = 2
                    options.minHandDetectionConfidence = 0.65
                    options.minHandPresenceConfidence = 0.65
                    options.minTrackingConfidence = 0.6
                    self.detector = try HandLandmarker(options: options)
                }
                // ARKit supplies bi-planar YUV; MediaPipe's pixel-buffer input needs BGRA.
                var output: CVPixelBuffer?
                let sourceWidth = CVPixelBufferGetWidth(pixels), sourceHeight = CVPixelBufferGetHeight(pixels)
                let scale = min(1.0, 640.0 / Double(sourceWidth))
                let width = Int(Double(sourceWidth) * scale), height = Int(Double(sourceHeight) * scale)
                let attributes: [CFString: Any] = [kCVPixelBufferIOSurfacePropertiesKey: [:]]
                let code = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &output)
                guard code == kCVReturnSuccess, let output else {
                    throw NSError(domain: "HandTracker", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unable to prepare hand camera frame."])
                }
                self.context.render(CIImage(cvPixelBuffer: pixels).transformed(by: CGAffineTransform(scaleX: scale, y: scale)), to: output)
                // Native ARKit pixels are unmirrored landscape-right, matching the POV view matrix.
                let image = try MPImage(pixelBuffer: output, orientation: .up)
                let result = try self.detector!.detect(videoFrame: image, timestampInMilliseconds: timestamp)
                var sides = Set<String>()
                for (index, landmarks) in result.landmarks.enumerated() {
                    guard landmarks.count == 21, index < result.handedness.count,
                          let category = result.handedness[index].first,
                          let side = category.categoryName, ["Left", "Right"].contains(side),
                          category.score >= 0.65, !sides.contains(side) else { continue }
                    sides.insert(side)
                    let points = landmarks.map { landmark -> [Double] in
                        [Double(landmark.x), Double(landmark.y), Double(landmark.z)].map { ($0 * 10000).rounded() / 10000 }
                    }
                    var hand: [String: Any] = ["side": side, "confidence": Double(category.score), "landmarks": points]
                    // Hand-relative geometry improves articulation and palm foreshortening, not absolute camera depth.
                    if index < result.worldLandmarks.count, result.worldLandmarks[index].count == 21 {
                        hand["worldLandmarks"] = result.worldLandmarks[index].map { landmark -> [Double] in
                            [Double(landmark.x), Double(landmark.y), Double(landmark.z)].map { ($0 * 10000).rounded() / 10000 }
                        }
                    }
                    if let depth = self.handDepth(frame, landmarks: points, worldLandmarks: hand["worldLandmarks"] as? [[Double]]) {
                        hand["depth"] = (depth * 10000).rounded() / 10000
                    }
                    hands.append(hand)
                }
            } catch { failure = String(error.localizedDescription.prefix(200)) }
            DispatchQueue.main.async {
                guard current == self.revision else { return }
                self.busy = false
                completion(hands, failure)
            }
        }
    }

    /// Raw, capture-time LiDAR depth is axial meters from the camera plane, not radial reach.
    /// Missing or ambiguous foreground samples leave the desktop's reach estimate in charge.
    private func handDepth(_ frame: ARFrame, landmarks: [[Double]], worldLandmarks: [[Double]]?) -> Double? {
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
        return median
    }
}
