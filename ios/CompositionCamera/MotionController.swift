import ARKit
import AVFoundation
import Combine
import UIKit
import simd
import WebKit

struct CameraLensSettings: Codable, Equatable {
    let focalLength: Double
    let aperture: Double
    let exposure: Double
    let focusDistance: Double

    var isValid: Bool {
        focalLength.isFinite && (24...70).contains(focalLength)
            && aperture.isFinite && (1.4...16).contains(aperture)
            && exposure.isFinite && (-2...2).contains(exposure)
            && focusDistance.isFinite && (0.5...10).contains(focusDistance)
    }

    var payload: [String: Double] {
        ["focalLength": focalLength, "aperture": aperture, "exposure": exposure, "focusDistance": focusDistance]
    }
}

struct CameraTake: Decodable, Equatable {
    let id: String
    let duration: Double
    let lens: CameraLensSettings?
    let mode: String?
    let name: String?
    let translationScale: Double?

    var isValid: Bool {
        !id.isEmpty && id.utf8.count <= 128 && duration.isFinite && (1.0 / 30.0...10).contains(duration)
            && (lens?.isValid ?? true)
            && (translationScale.map { $0.isFinite && (0.5...10).contains($0) } ?? true)
    }
}

// ARSession delegates run on the main queue; network completions return there explicitly.
final class MotionController: NSObject, ObservableObject, ARSessionDelegate, WKNavigationDelegate {
    @Published private(set) var active = false
    @Published private(set) var connectionReady = false
    @Published private(set) var connecting = false
    @Published private(set) var tracking = "Waiting for tracking"
    @Published private(set) var trackingReady = false
    @Published private(set) var aligned = false
    @Published private(set) var recording = false
    @Published private(set) var paused = false
    @Published private(set) var povMode = false
    @Published private(set) var translationScale = 5.0
    @Published private(set) var rotationResponse = 0.7
    @Published private(set) var focalLength = 35.0
    @Published private(set) var aperture = 4.0
    @Published private(set) var exposure = 0.0
    @Published private(set) var focusDistance = 3.0
    @Published private(set) var lensAvailable = false
    @Published private(set) var elapsed = 0.0
    @Published private(set) var cameraName = "Camera A"
    @Published private(set) var completedTake: CameraTake?
    @Published private(set) var reviewPlaying = false
    @Published private(set) var reviewTime = 0.0
    @Published private(set) var debugEnabled = false
    @Published private(set) var positionReadout = "Waiting for ARKit position…"
    @Published private(set) var message = "Open Phone camera in the desktop editor and choose Pair iPhone."
    @Published private(set) var receiverVisible = false
    private var receiverLoaded = false
    private var receiverDownload: URLSessionDataTask?
    lazy var webView: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(ReceiverBridge(self), name: "receiver")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.isOpaque = false; view.backgroundColor = .white
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        return view
    }()

    @Published private(set) var handTrackingEnabled = false
    @Published private(set) var handTrackingStatus = "Hand tracking off"
    private let handTracker = HandTracker()
    private var handSequence = 0
    private var handSending = false
    private let session = ARSession()
    private var socket: URLSessionWebSocketTask?
    private var sequence = 0
    private var lastSent: TimeInterval = -1
    private var sending = false
    private var generation = 0
    private var positionReadoutAt: TimeInterval = -1
    private var outgoingPosition: SIMD3<Float>?
    private var filteredOrientation: simd_quatf?
    private var orientationTime: TimeInterval?
    private var settingsUpdate: DispatchWorkItem?
    private var lensUpdate: DispatchWorkItem?
    private var settingsRevision = 0
    private var lensRevision = 0

    override init() {
        super.init()
        if let saved = UserDefaults.standard.object(forKey: "cameraRotationResponse") as? Double,
           saved.isFinite, (0.1...1).contains(saved) { rotationResponse = saved }
        session.delegate = self
        session.delegateQueue = .main
    }

    func connect(address: String, code: String) {
        guard !connecting else { return }
        disconnect()
        guard ARWorldTrackingConfiguration.isSupported else {
            message = "This device does not support ARKit world tracking. Use a compatible physical iPhone."
            return
        }
        let host = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let pairing = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard pairing.count == 8, pairing.allSatisfy(\.isNumber),
              var url = URLComponents(string: "ws://\(host)/phone"), url.host != nil,
              url.user == nil, url.password == nil, url.path == "/phone" else {
            message = "Enter the computer address and 8-digit code shown by the editor."
            return
        }
        url.queryItems = [URLQueryItem(name: "code", value: pairing)]
        guard let endpoint = url.url else { return }
        connecting = true
        let attempt = generation
        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt else { return }
                guard granted else {
                    self.connecting = false
                    self.message = "Allow camera access in iPhone Settings to track movement."
                    return
                }
                self.loadReceiver(endpoint)
            }
        }
    }

    private func loadReceiver(_ endpoint: URL) {
        var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        url.scheme = "http"; url.path = "/receiver"
        let attempt = generation
        message = "Loading the latency receiver…"
        receiverDownload = URLSession.shared.dataTask(with: URLRequest(url: url.url!, timeoutInterval: 8)) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt else { return }
                guard error == nil, (response as? HTTPURLResponse)?.statusCode == 200,
                      let data, data.count < 200_000, let html = String(data: data, encoding: .utf8) else {
                    self.connecting = false
                    self.message = "Could not load the receiver. Check the address, code, and Wi-Fi; update and restart the desktop bridge."
                    return
                }
                // All signaling uses the native paired socket. The document has no
                // external resources; a secure origin enables the WebRTC APIs.
                self.webView.loadHTMLString(html, baseURL: URL(string: "https://composition.invalid"))
                self.receiverVisible = true
                self.open(endpoint)
            }
        }
        receiverDownload?.resume()
    }

    fileprivate func receiverMessage(_ body: Any) {
        guard receiverVisible else { return }
        guard let value = body as? [String: Any], let type = value["type"] as? String else { return }
        if type == "receiver-ready" {
            receiverLoaded = true
            deliver(["type": "debug", "enabled": debugEnabled])
            if connectionReady, let task = socket { send(["type": "preview-ready", "version": 1], through: task) }
        } else if ["signal", "pulse", "diagnostics"].contains(type), connectionReady, let task = socket {
            send(value, through: task)
        }
    }

    private func deliver(_ value: [String: Any]) {
        guard receiverLoaded else { return }
        let attempt = generation
        webView.callAsyncJavaScript("return window.receiver.accept(message)", arguments: ["message": value], in: nil, in: .page) { [weak self] result in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt else { return }
                if case .failure = result { self.message = "The preview receiver stopped. Reconnect to reload it." }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        decisionHandler(url?.scheme == "about" || url?.host == "composition.invalid" ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        disconnect(message: "The video receiver was interrupted. Reconnect to reload it.")
    }

    private func open(_ endpoint: URL) {
        let request = URLRequest(url: endpoint, timeoutInterval: 8)
        let task = URLSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = 300_000
        socket = task
        active = true
        message = "Connecting over Wi-Fi…"
        task.resume()
        receive(task)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            DispatchQueue.main.async {
                guard let self, let task, self.socket === task else { return }
                switch result {
                case .failure:
                    self.disconnect(message: "Connection ended. Check Wi-Fi, the pairing code, and the computer's private-network firewall access.")
                    return
                case .success(.data(let data)):
                    self.deliver(["type": "jpeg", "data": data.base64EncodedString()])
                case .success(.string(let text)):
                    if let data = text.data(using: .utf8),
                       let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        if event["type"] as? String == "connected" {
                            self.connectionReady = true; self.connecting = false
                            if self.receiverLoaded { self.send(["type": "preview-ready", "version": 1], through: task) }
                            self.sequence = 0; self.lastSent = -1
                            let configuration = ARWorldTrackingConfiguration()
                            configuration.worldAlignment = .gravity
                            self.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
                            UIApplication.shared.isIdleTimerDisabled = true
                            self.message = "Move slowly to find room features, then set your starting pose."
                        } else if ["preview-config", "signal", "render-stats"].contains(event["type"] as? String ?? "") {
                            self.deliver(event)
                        } else if event["type"] as? String == "state" {
                            self.applyState(event)
                        }
                    }
                @unknown default: break
                }
                self.receive(task)
            }
        }
    }

    private var lensSettings: CameraLensSettings {
        CameraLensSettings(focalLength: focalLength, aperture: aperture, exposure: exposure, focusDistance: focusDistance)
    }

    private func applyState(_ event: [String: Any]) {
        povMode = event["mode"] as? String == "pov"
        let enableHands = povMode && (event["handTracking"] as? Bool ?? false)
        if handTrackingEnabled != enableHands {
            handTrackingEnabled = enableHands; handTracker.reset()
            handTrackingStatus = enableHands ? "Waiting for hand detection" : "Hand tracking off"
        }
        aligned = event["aligned"] as? Bool ?? false
        recording = event["recording"] as? Bool ?? false
        paused = event["paused"] as? Bool ?? false
        if let scale = event["translationScale"] as? Double, scale.isFinite,
           (0.5...10).contains(scale), settingsUpdate == nil { translationScale = scale }
        if let value = event["elapsed"] as? Double, value.isFinite, (0...10).contains(value) { elapsed = value }
        if let name = event["cameraName"] as? String, !name.isEmpty { cameraName = String(name.prefix(120)) }
        let lens = decode(CameraLensSettings.self, from: event["lens"])
        lensAvailable = !povMode && lens?.isValid == true && (event["lensAvailable"] as? Bool ?? true)
        if let lens, lens.isValid, lensUpdate == nil {
            focalLength = lens.focalLength; aperture = lens.aperture
            exposure = lens.exposure; focusDistance = lens.focusDistance
        }
        reviewPlaying = event["reviewPlaying"] as? Bool ?? false
        if let value = event["reviewTime"] as? Double, value.isFinite, (0...10).contains(value) { reviewTime = value }
        if let take = decode(CameraTake.self, from: event["lastTake"]), take.isValid {
            if completedTake?.id != take.id {
                completedTake = take
            }
        } else if event["lastTake"] is NSNull {
            // Only the desktop's explicit null acknowledges Keep or Retake.
            completedTake = nil
            reviewPlaying = false; reviewTime = 0
        }
        message = (event["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? (paused ? "Reposition your phone, then resume. Your pose stays here."
                : recording ? "Recording movement. Stop to save it."
                : aligned ? povMode ? "The phone is your eyes. Look and walk to perform." : "Move to frame your shot. Record when ready."
                : "Set your starting pose to begin.")
    }

    private func decode<Value: Decodable>(_ type: Value.Type, from value: Any?) -> Value? {
        guard let value, JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func flushSettings(through task: URLSessionWebSocketTask) {
        if settingsUpdate != nil {
            settingsRevision += 1
            settingsUpdate?.cancel(); settingsUpdate = nil
            send(["type": "settings", "translationScale": translationScale], through: task)
        }
        if lensUpdate != nil {
            lensRevision += 1
            lensUpdate?.cancel(); lensUpdate = nil
            send(["type": "settings", "lens": lensSettings.payload], through: task)
        }
    }

    func control(_ action: String) {
        guard connectionReady, let task = socket else { return }
        flushSettings(through: task)
        send(["type": "control", "action": action], through: task)
    }

    func setTranslationScale(_ value: Double) {
        guard value.isFinite, connectionReady, !recording else { return }
        translationScale = min(10, max(0.5, value))
        settingsUpdate?.cancel()
        settingsRevision += 1
        let attempt = generation
        let revision = settingsRevision
        let update = DispatchWorkItem { [weak self] in
            guard let self, self.generation == attempt, self.settingsRevision == revision else { return }
            self.settingsUpdate = nil
            guard self.connectionReady, let task = self.socket else { return }
            self.send(["type": "settings", "translationScale": self.translationScale], through: task)
        }
        settingsUpdate = update
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: update)
    }

    func setRotationResponse(_ value: Double) {
        guard value.isFinite, !recording else { return }
        rotationResponse = min(1, max(0.1, value))
        UserDefaults.standard.set(rotationResponse, forKey: "cameraRotationResponse")
    }

    func setFocalLength(_ value: Double) { setLensValue(value, in: 24...70, at: \.focalLength) }
    func setAperture(_ value: Double) { setLensValue(value, in: 1.4...16, at: \.aperture) }
    func setExposure(_ value: Double) { setLensValue(value, in: -2...2, at: \.exposure) }
    func setFocusDistance(_ value: Double) { setLensValue(value, in: 0.5...10, at: \.focusDistance) }

    private func setLensValue(_ value: Double, in range: ClosedRange<Double>, at key: ReferenceWritableKeyPath<MotionController, Double>) {
        guard value.isFinite, connectionReady, lensAvailable, !povMode, !recording else { return }
        self[keyPath: key] = min(range.upperBound, max(range.lowerBound, value))
        lensUpdate?.cancel()
        lensRevision += 1
        let attempt = generation
        let revision = lensRevision
        let update = DispatchWorkItem { [weak self] in
            guard let self, self.generation == attempt, self.lensRevision == revision else { return }
            self.lensUpdate = nil
            guard self.connectionReady, let task = self.socket else { return }
            self.send(["type": "settings", "lens": self.lensSettings.payload], through: task)
        }
        lensUpdate = update
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: update)
    }

    private func reviewControl(_ action: String, time: Double? = nil) {
        guard connectionReady, !recording, let take = completedTake, let task = socket else { return }
        var payload: [String: Any] = ["type": "control", "action": action, "takeId": take.id]
        if let time {
            guard time.isFinite else { return }
            payload["time"] = min(take.duration, max(0, time))
        }
        send(payload, through: task)
    }

    func toggleReviewPlayback() { reviewControl(reviewPlaying ? "review-pause" : "review-play") }
    func seekReview(to time: Double) { reviewControl("review-seek", time: time) }
    func keepTake() { reviewControl("review-keep") }
    func retake() { reviewControl("review-retake") }

    func setDebugEnabled(_ enabled: Bool) {
        debugEnabled = enabled
        deliver(["type": "debug", "enabled": enabled])
    }

    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        if handTrackingEnabled && povMode && aligned && !paused && trackingReady && !handSending, let task = socket {
            let current = generation
            let rawPose = frame.camera.viewMatrix(for: .landscapeRight).inverse
            let p = rawPose.columns.3, q = simd_normalize(simd_quatf(rawPose)).vector
            let intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
            handTracker.submit(frame) { [weak self, weak task] hands, error in
                guard let self, let task, current == self.generation, self.socket === task,
                      self.handTrackingEnabled, self.aligned, !self.paused, !self.handSending else { return }
                self.handSequence += 1; self.handSending = true
                let status = error ?? (hands.isEmpty ? "No hands visible" : "Tracking \(hands.count) hand(s)")
                if self.handTrackingStatus != status { self.handTrackingStatus = status }
                var payload: [String: Any] = ["type": "hands", "version": 1, "seq": self.handSequence, "time": frame.timestamp,
                    "status": error == nil ? "tracking" : "unavailable", "hands": hands,
                    "cameraPosition": [p.x, p.y, p.z], "cameraQuaternion": [q.x, q.y, q.z, q.w],
                    "intrinsics": [Double(intrinsics.columns.0.x) / Double(size.width), Double(intrinsics.columns.1.y) / Double(size.height),
                                   Double(intrinsics.columns.2.x) / Double(size.width), Double(intrinsics.columns.2.y) / Double(size.height)]]
                if let error { payload["message"] = error }
                self.send(payload, through: task, hands: true)
            }
        }
        let quality: String
        let label: String
        switch frame.camera.trackingState {
        case .normal:
            quality = "normal"; label = "Tracking ready"
        case .limited(let reason):
            quality = "limited"
            switch reason {
            case .initializing: label = "Tracking limited · initializing"
            case .insufficientFeatures: label = "Tracking limited · too few room features"
            case .excessiveMotion: label = "Tracking limited · move more slowly"
            case .relocalizing: label = "Tracking limited · finding the room again"
            @unknown default: label = "Tracking limited"
            }
        case .notAvailable:
            quality = "unavailable"; label = "Tracking unavailable"
        }
        let ready = quality == "normal"
        if trackingReady != ready { trackingReady = ready }
        if tracking != label { tracking = label }
        // Observe ARKit independently of socket backpressure. A frozen outgoing
        // position must not look like a frozen sensor, or vice versa.
        if frame.timestamp - positionReadoutAt >= 0.25 {
            positionReadoutAt = frame.timestamp
            let world = frame.camera.transform.columns.3
            let raw = SIMD3<Float>(world.x, world.y, world.z)
            let outgoing = outgoingPosition.map(positionText) ?? "Waiting for pose send…"
            positionReadout = "AR XYZ (m)\n\(positionText(raw))\nOutgoing XYZ (m)\n\(outgoing)\nAR frame: \(String(format: "%.2f", frame.timestamp)) s"
        }
        // Invert the landscape view matrix to get camera-to-world. Y is up, meters,
        // camera looks along -Z, quaternion order is x/y/z/w (matching Three.js).
        let pose = frame.camera.viewMatrix(for: .landscapeRight).inverse
        let position = pose.columns.3
        let rawQ = simd_normalize(simd_quatf(pose)).vector
        // Filter at the AR frame rate, independently of network backpressure.
        let q = smoothOrientation(simd_normalize(simd_quatf(pose)), at: frame.timestamp, tracking: ready).vector
        guard let task = socket, !sending, frame.timestamp - lastSent >= 1.0 / 30.0 else { return }
        outgoingPosition = SIMD3<Float>(position.x, position.y, position.z)
        sequence += 1; lastSent = frame.timestamp; sending = true
        send(["type": "pose", "version": 1, "seq": sequence, "time": frame.timestamp,
              "tracking": quality, "position": [position.x, position.y, position.z],
              "quaternion": [q.x, q.y, q.z, q.w], "rawQuaternion": [rawQ.x, rawQ.y, rawQ.z, rawQ.w]], through: task, pose: true)
    }

    private func smoothOrientation(_ target: simd_quatf, at time: TimeInterval, tracking: Bool) -> simd_quatf {
        guard tracking else {
            filteredOrientation = nil; orientationTime = nil
            return target
        }
        let previousTime = orientationTime
        orientationTime = time
        // Alignment and resume must use a settled physical orientation as their origin.
        guard aligned, !paused, let previous = filteredOrientation, let previousTime,
              time > previousTime, time - previousTime < 0.5, rotationResponse < 1 else {
            filteredOrientation = target
            return target
        }
        // Lower response rejects rapid shake while still settling on the exact heading.
        let timeConstant = 0.35 * (1 - rotationResponse)
        let alpha = Float(1 - exp(-(time - previousTime) / timeConstant))
        let result = simd_normalize(simd_slerp(previous, target, alpha))
        filteredOrientation = result
        return result
    }

    private func positionText(_ position: SIMD3<Float>) -> String {
        String(format: "%.3f, %.3f, %.3f", position.x, position.y, position.z)
    }

    private func send(_ object: [String: Any], through task: URLSessionWebSocketTask, pose: Bool = false, hands: Bool = false) {
        guard let data = try? JSONSerialization.data(withJSONObject: object), let text = String(data: data, encoding: .utf8) else {
            if pose { sending = false }; if hands { handSending = false }; return
        }
        task.send(.string(text)) { [weak self, weak task] error in
            DispatchQueue.main.async {
                guard let self, let task, self.socket === task else { return }
                if pose { self.sending = false }; if hands { self.handSending = false }
                if error != nil { self.disconnect(message: "Connection lost. Reconnect and set the starting pose again.") }
            }
        }
    }

    func sessionWasInterrupted(_ session: ARSession) {
        disconnect(message: "Tracking was interrupted. Reconnect and set the starting pose again.")
    }

    func session(_ session: ARSession, didFailWithError error: Error) {
        disconnect(message: "Tracking stopped: \(error.localizedDescription)")
    }

    func disconnect(message: String = "Disconnected. Pair again when ready.") {
        generation += 1
        settingsUpdate?.cancel(); settingsUpdate = nil
        lensUpdate?.cancel(); lensUpdate = nil
        receiverDownload?.cancel(); receiverDownload = nil
        webView.stopLoading()
        if receiverLoaded { webView.evaluateJavaScript("window.receiver?.close()", completionHandler: nil) }
        receiverLoaded = false; receiverVisible = false
        let previous = socket; socket = nil
        previous?.cancel(with: .goingAway, reason: nil)
        session.pause()
        connectionReady = false; connecting = false; lensAvailable = false
        completedTake = nil
        reviewPlaying = false; reviewTime = 0; elapsed = 0; cameraName = "Camera A"
        handTracker.reset(); handSending = false; handSequence = 0; handTrackingEnabled = false; handTrackingStatus = "Hand tracking off"
        active = false; aligned = false; recording = false; paused = false; trackingReady = false; sending = false
        positionReadoutAt = -1; outgoingPosition = nil; positionReadout = "Waiting for ARKit position…"
        filteredOrientation = nil; orientationTime = nil
        tracking = "Waiting for tracking"; self.message = message
        UIApplication.shared.isIdleTimerDisabled = false
    }
}

private final class ReceiverBridge: NSObject, WKScriptMessageHandler {
    weak var owner: MotionController?
    init(_ owner: MotionController) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        owner?.receiverMessage(message.body)
    }
}
