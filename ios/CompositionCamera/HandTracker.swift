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
}
