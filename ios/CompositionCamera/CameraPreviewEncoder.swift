import ARKit
import CoreImage
import ImageIO
import UIKit
import simd

/// The existing independent RGB preview path, without landmark inference.
final class CameraPreviewEncoder {
    private let queue = DispatchQueue(label: "composition.sensor-video", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var busy = false
    private var lastSubmitted: TimeInterval = -1
    private var revision = 0

    func reset() {
        dispatchPrecondition(condition: .onQueue(.main))
        revision += 1; lastSubmitted = -1
    }

    func submitVideo(_ frame: ARFrame, completion: @escaping ([String: Any]) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        let thermal = ProcessInfo.processInfo.thermalState
        let cadence: Double = thermal == .nominal ? 30 : thermal == .fair ? 22 : 15
        guard !busy, frame.timestamp - lastSubmitted >= 1.0 / cadence - 0.001 else { return }
        busy = true; lastSubmitted = frame.timestamp
        let current = revision, pixels = frame.capturedImage
        queue.async {
            let sourceWidth = CVPixelBufferGetWidth(pixels), sourceHeight = CVPixelBufferGetHeight(pixels)
            let scale = min(1.0, 640.0 / Double(sourceWidth))
            let image = CIImage(cvPixelBuffer: pixels).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            let compression = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
            let jpeg = self.context.jpegRepresentation(of: image, colorSpace: CGColorSpaceCreateDeviceRGB(), options: [compression: 0.6])
            let rawPose = frame.camera.viewMatrix(for: .landscapeRight).inverse
            let p = rawPose.columns.3, q = simd_normalize(simd_quatf(rawPose)).vector
            let intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
            let images: [String: Any] = ["rgb": ["width": Int(Double(sourceWidth) * scale), "height": Int(Double(sourceHeight) * scale),
                "jpeg": jpeg?.base64EncodedString() ?? ""],
                "camera": ["cameraPosition": [p.x, p.y, p.z], "cameraQuaternion": [q.x, q.y, q.z, q.w],
                    "intrinsics": [Double(intrinsics.columns.0.x) / Double(size.width), Double(intrinsics.columns.1.y) / Double(size.height),
                                   Double(intrinsics.columns.2.x) / Double(size.width), Double(intrinsics.columns.2.y) / Double(size.height)]]]
            DispatchQueue.main.async {
                self.busy = false
                guard current == self.revision, let jpeg, jpeg.count < 400_000 else { return }
                completion(images)
            }
        }
    }
}
