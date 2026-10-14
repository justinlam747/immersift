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

struct CameraRecordingSettings: Decodable {
    let intervalFrames: Int
    let ease: String
    var isValid: Bool { (1...30).contains(intervalFrames) && ["linear", "smooth", "ease-in", "ease-out"].contains(ease) }
}

struct CameraPreviewSettings: Decodable {
    let mode: String
    let quality: String
    let fps: Int
    var isValid: Bool { ["webrtc", "jpeg"].contains(mode) && ["low", "standard", "high"].contains(quality) && [30, 60].contains(fps) }
}

struct CameraLocomotionPlayback: Decodable, Equatable {
    var idle = 1.0
    var walk = 1.0
    var jog = 1.0
    var run = 1.0
    var isValid: Bool { [idle, walk, jog, run].allSatisfy { $0.isFinite && (0.25...2).contains($0) } }
}

struct CameraLocomotionSettings: Decodable, Equatable {
    var idleThreshold = 0.08
    var jogThreshold = 1.8
    var runThreshold = 3.3
    var stride = 0.85
    var playback = CameraLocomotionPlayback()
    var isValid: Bool {
        idleThreshold.isFinite && (0.03...0.5).contains(idleThreshold)
            && jogThreshold.isFinite && (0.3...4).contains(jogThreshold)
            && runThreshold.isFinite && (0.6...8).contains(runThreshold)
            && stride.isFinite && (0.4...1.4).contains(stride) && playback.isValid
            && idleThreshold + 0.1 < jogThreshold && jogThreshold + 0.2 < runThreshold
    }
}

// ARSession delegates run on the main queue; network completions return there explicitly.
final class MotionController: NSObject, ObservableObject, ARSessionDelegate, WKNavigationDelegate {
    @Published private(set) var active = false
    @Published private(set) var connectionReady = false
    @Published private(set) var connecting = false
    @Published private(set) var hasPairing = false
    @Published private(set) var tracking = "Waiting for tracking"
    @Published private(set) var trackingReady = false
    @Published private(set) var aligned = false
    @Published private(set) var recording = false
    @Published private(set) var paused = false
    @Published private(set) var povMode = false
    @Published private(set) var translationScale = 5.0
    @Published private(set) var rotationResponse = 0.7
    @Published private(set) var horizontalAssist = true
    @Published private(set) var recordingIntervalFrames = 1
    @Published private(set) var recordingEase = "linear"
    @Published private(set) var previewMode = "webrtc"
    @Published private(set) var previewQuality = "standard"
    @Published private(set) var previewFPS = 60
    @Published private(set) var trackedHand = "Left"
    @Published private(set) var handInput = "mediapipe"
    @Published private(set) var handPreview: UIImage?
    @Published private(set) var handPreviewLandmarks: [[[Double]]] = []
    @Published var showHandOverlay = true
    @Published private(set) var locomotion = CameraLocomotionSettings()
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
    private var receiverView: WKWebView?
    var webView: WKWebView {
        if let receiverView { return receiverView }
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(ReceiverBridge(self, generation: generation), name: "receiver")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.isOpaque = false; view.backgroundColor = .white
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        receiverView = view
        return view
    }

    @Published private(set) var handTrackingEnabled = false
    @Published private(set) var handTrackingStatus = "Hand tracking off"
    private let previewEncoder = CameraPreviewEncoder()
    private let handTracker = HandTracker()
    private var handPreviewCaptureTime: TimeInterval = -.infinity
    private var exactHandPreviewCaptureTime: TimeInterval = -.infinity
    private var exactHandPreviewReceivedAt: TimeInterval = -.infinity
    private var handPreviewResetAt: TimeInterval = -.infinity
    private var handSequence = 0
    private var handSending = false
    private var sensorSocket: URLSessionWebSocketTask?
    private var sensorReady = false
    private var sensorSending = false
    private var sensorSequence = -1
    private var sensorAcknowledgement = "sensor-accepted"
    private var videoSequence = 0
    private var lastSensorWasAnalysis = false
    private var pendingSensor: (images: [String: Any], hands: [String: Any])?
    private var pendingVideo: (images: [String: Any], time: TimeInterval)?
    private var sensorDeadline: DispatchWorkItem?
    private let session = ARSession()
    private var socket: URLSessionWebSocketTask?
    // Pairing is kept only in memory. Suspension drops the transport, not the pairing.
    private var pairedEndpoint: URL?
    private var foreground = true
    private var awaitingCameraPermission = false
    private var trackingSessionRunning = false
    private var reconnect: DispatchWorkItem?
    private var reconnectAttempt = 0
    private var connectionDeadline: DispatchWorkItem?
    private var sequence = 0
    private var lastSent: TimeInterval = -1
    private var sending = false
    private var generation = 0
    private var positionReadoutAt: TimeInterval = -1
    private var outgoingPosition: SIMD3<Float>?
    private var filteredOrientation: simd_quatf?
    private var orientationTime: TimeInterval?
    private var settingsUpdate: DispatchWorkItem?
    private var pendingSettings: [String: Any] = [:]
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
        pairedEndpoint = endpoint; hasPairing = true
        connecting = true; awaitingCameraPermission = true
        let attempt = generation
        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt else { return }
                self.awaitingCameraPermission = false
                guard granted else {
                    self.disconnect(message: "Allow camera access in iPhone Settings to track movement.")
                    return
                }
                self.beginConnection()
            }
        }
    }

    func suspend() {
        foreground = false
        stopTransport(message: hasPairing ? "Connection paused. Return to reconnect automatically." : message)
    }

    func resume() {
        foreground = true
        guard hasPairing, !awaitingCameraPermission, !connectionReady, socket == nil, receiverDownload == nil else { return }
        reconnect?.cancel(); reconnect = nil
        beginConnection()
    }

    private func beginConnection() {
        guard foreground, !awaitingCameraPermission, socket == nil, receiverDownload == nil, let endpoint = pairedEndpoint else { return }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            disconnect(message: "Allow camera access in iPhone Settings to track movement.")
            return
        }
        connecting = true
        UIApplication.shared.isIdleTimerDisabled = true
        loadReceiver(endpoint)
    }

    private func recover(message: String) {
        guard hasPairing else { return }
        stopTransport(message: message)
        guard foreground else { return }
        // A stale relay socket can take a heartbeat cycle to clear. Keep trying,
        // with a bounded delay, until recovery or an explicit pairing revocation.
        let delay = min(15.0, pow(2.0, Double(reconnectAttempt)))
        reconnectAttempt = min(reconnectAttempt + 1, 4)
        let attempt = generation
        let update = DispatchWorkItem { [weak self] in
            guard let self, self.generation == attempt, self.foreground, self.hasPairing else { return }
            self.reconnect = nil
            self.beginConnection()
        }
        reconnect = update
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: update)
    }

    private func loadReceiver(_ endpoint: URL) {
        var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        url.scheme = "http"; url.path = "/receiver"
        let attempt = generation
        message = "Loading the latency receiver…"
        receiverDownload = URLSession.shared.dataTask(with: URLRequest(url: url.url!, timeoutInterval: 8)) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt else { return }
                self.receiverDownload = nil
                if (response as? HTTPURLResponse)?.statusCode == 404 {
                    self.disconnect(message: "This pairing ended. Pair again using the desktop editor.")
                    return
                }
                guard error == nil, (response as? HTTPURLResponse)?.statusCode == 200,
                      let data, data.count < 200_000, let html = String(data: data, encoding: .utf8) else {
                    self.recover(message: "Waiting for the desktop bridge. Reconnecting automatically…")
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

    fileprivate func receiverMessage(_ body: Any, generation attempt: Int) {
        guard generation == attempt, foreground, receiverVisible else { return }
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
                if case .failure = result { self.recover(message: "The preview receiver stopped. Reconnecting automatically…") }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        decisionHandler(url?.scheme == "about" || url?.host == "composition.invalid" ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard receiverView === webView else { return }
        recover(message: "The video receiver was interrupted. Reconnecting automatically…")
    }

    private func open(_ endpoint: URL) {
        let request = URLRequest(url: endpoint, timeoutInterval: 8)
        let task = URLSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = 300_000
        socket = task
        active = true
        message = "Connecting over Wi-Fi…"
        let attempt = generation
        let deadline = DispatchWorkItem { [weak self, weak task] in
            guard let self, let task, self.generation == attempt, self.socket === task, !self.connectionReady else { return }
            self.recover(message: "The desktop bridge did not respond. Reconnecting automatically…")
        }
        connectionDeadline = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: deadline)
        task.resume()
        receive(task)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            DispatchQueue.main.async {
                guard let self, let task, self.socket === task else { return }
                switch result {
                case .failure:
                    self.recover(message: "Connection lost. Reconnecting automatically when Wi-Fi is available…")
                    return
                case .success(.data(let data)):
                    self.deliver(["type": "jpeg", "data": data.base64EncodedString()])
                case .success(.string(let text)):
                    if let data = text.data(using: .utf8),
                       let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        if event["type"] as? String == "connected" {
                            self.connectionDeadline?.cancel(); self.connectionDeadline = nil
                            self.reconnectAttempt = 0
                            self.connectionReady = true; self.connecting = false
                            if self.receiverLoaded { self.send(["type": "preview-ready", "version": 1], through: task) }
                            self.sequence = 0; self.lastSent = -1
                            let configuration = ARWorldTrackingConfiguration()
                            configuration.worldAlignment = .gravity
                            if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
                                configuration.frameSemantics.insert(.sceneDepth)
                            }
                            self.trackingSessionRunning = true
                            self.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
                            self.updateSensorConnection()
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

    private var cameraGuidance: String {
        paused ? "Reposition your phone, then resume. Your pose stays here."
            : recording ? "Recording movement. Tap stop to pause."
            : aligned ? povMode ? "The phone is your eyes. Look and walk to perform." : "Move to frame your shot. Record when ready."
            : "Set your starting pose to begin."
    }

    var cameraNotice: String? {
        message.isEmpty || message == cameraGuidance ? nil : message
    }

    private func applyState(_ event: [String: Any]) {
        povMode = event["mode"] as? String == "pov"
        if let value = event["handInput"] as? String, ["mediapipe", "fused"].contains(value), value != handInput {
            handInput = value; handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks()
        }
        let enableHands = povMode && (pendingSettings["handTracking"] as? Bool ?? event["handTracking"] as? Bool ?? false)
        if handTrackingEnabled != enableHands {
            handTrackingEnabled = enableHands; handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks()
            handTrackingStatus = enableHands ? "Waiting for hand detection" : "Hand tracking off"
        }
        let wasAligned = aligned, wasPaused = paused
        aligned = event["aligned"] as? Bool ?? false
        recording = event["recording"] as? Bool ?? false
        paused = event["paused"] as? Bool ?? false
        if aligned != wasAligned || paused != wasPaused { handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks() }
        if let scale = event["translationScale"] as? Double, scale.isFinite,
           (0.5...10).contains(scale), settingsUpdate == nil { translationScale = scale }
        if settingsUpdate == nil {
            if let value = event["horizontalAssist"] as? Bool { horizontalAssist = value }
            if let value = event["trackedHand"] as? String, ["Both", "Left", "Right"].contains(value) {
                let selected = handInput == "mediapipe" && value == "Both" ? "Left" : value
                if trackedHand != selected { trackedHand = selected; handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks() }
            }
            if let settings = decode(CameraRecordingSettings.self, from: event["recordingOptions"]), settings.isValid {
                recordingIntervalFrames = settings.intervalFrames; recordingEase = settings.ease
            }
            if let settings = decode(CameraPreviewSettings.self, from: event["preview"]), settings.isValid {
                previewMode = settings.mode; previewQuality = settings.quality; previewFPS = settings.fps
            }
            if let settings = decode(CameraLocomotionSettings.self, from: event["locomotion"]), settings.isValid { locomotion = settings }
        }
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
            ?? cameraGuidance
        updateSensorConnection()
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
            sendPendingSettings(through: task)
        }
        if lensUpdate != nil {
            lensRevision += 1
            lensUpdate?.cancel(); lensUpdate = nil
            send(["type": "settings", "lens": lensSettings.payload], through: task)
        }
    }

    func control(_ action: String) {
        guard connectionReady, let task = socket else { return }
        if ["align", "pause", "stop"].contains(action) { clearHandPreviewLandmarks() }
        flushSettings(through: task)
        send(["type": "control", "action": action], through: task)
    }

    func setMode(_ value: String) {
        guard connectionReady, !recording, completedTake == nil,
              ["camera", "pov"].contains(value), let task = socket else { return }
        guard (value == "pov") != povMode else { return }
        // Flush settings for the current target before asking the desktop to change its mapping.
        // The picker follows the desktop's confirmed mode, including rejected requests.
        flushSettings(through: task)
        send(["type": "settings", "mode": value], through: task)
    }

    func setTranslationScale(_ value: Double) {
        guard value.isFinite, connectionReady, !recording else { return }
        translationScale = min(10, max(0.5, value))
        queueSettings(["translationScale": translationScale])
    }

    private func sendPendingSettings(through task: URLSessionWebSocketTask) {
        guard !pendingSettings.isEmpty else { return }
        var payload = pendingSettings
        pendingSettings.removeAll()
        payload["type"] = "settings"
        send(payload, through: task)
    }

    private func queueSettings(_ values: [String: Any]) {
        guard connectionReady else { return }
        for (key, value) in values {
            if let patch = value as? [String: Any], let previous = pendingSettings[key] as? [String: Any] {
                pendingSettings[key] = previous.merging(patch) { _, newest in newest }
            } else { pendingSettings[key] = value }
        }
        settingsUpdate?.cancel()
        settingsRevision += 1
        let attempt = generation
        let revision = settingsRevision
        let update = DispatchWorkItem { [weak self] in
            guard let self, self.generation == attempt, self.settingsRevision == revision else { return }
            self.settingsUpdate = nil
            guard self.connectionReady, let task = self.socket else { return }
            self.sendPendingSettings(through: task)
        }
        settingsUpdate = update
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: update)
    }

    func setHorizontalAssist(_ value: Bool) {
        guard connectionReady, !recording else { return }
        horizontalAssist = value; queueSettings(["horizontalAssist": value])
    }

    func setRecordingIntervalFrames(_ value: Int) {
        guard connectionReady, !recording, (1...30).contains(value) else { return }
        recordingIntervalFrames = value; queueSettings(["recordingOptions": ["intervalFrames": value]])
    }

    func setRecordingEase(_ value: String) {
        guard connectionReady, !recording, ["linear", "smooth", "ease-in", "ease-out"].contains(value) else { return }
        recordingEase = value; queueSettings(["recordingOptions": ["ease": value]])
    }

    func setPreviewMode(_ value: String) {
        guard connectionReady, ["webrtc", "jpeg"].contains(value) else { return }
        previewMode = value; queueSettings(["preview": ["mode": value]])
    }

    func setPreviewQuality(_ value: String) {
        guard connectionReady, ["low", "standard", "high"].contains(value) else { return }
        previewQuality = value; queueSettings(["preview": ["quality": value]])
    }

    func setPreviewFPS(_ value: Int) {
        guard connectionReady, [30, 60].contains(value) else { return }
        previewFPS = value; queueSettings(["preview": ["fps": value]])
    }

    func setHandTrackingEnabled(_ value: Bool) {
        guard connectionReady, povMode, !recording else { return }
        handTrackingEnabled = value; handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks()
        handTrackingStatus = value ? "Waiting for hand detection" : "Hand tracking off"
        updateSensorConnection()
        queueSettings(["handTracking": value])
    }

    func setTrackedHand(_ value: String) {
        guard connectionReady, povMode, !recording, ["Both", "Left", "Right"].contains(value), handInput != "mediapipe" || value != "Both" else { return }
        trackedHand = value; handTracker.reset(); pendingSensor = nil; clearHandPreviewLandmarks(); queueSettings(["trackedHand": value])
    }

    func setLocomotionValue(_ value: Double, at key: WritableKeyPath<CameraLocomotionSettings, Double>) {
        guard connectionReady, povMode, !recording, value.isFinite else { return }
        var settings = locomotion; settings[keyPath: key] = value
        guard settings.isValid else { return }
        locomotion = settings; queueLocomotion()
    }

    func setLocomotionPlayback(_ value: Double, mode: String) {
        guard connectionReady, povMode, !recording, value.isFinite, (0.25...2).contains(value) else { return }
        switch mode {
        case "idle": locomotion.playback.idle = value
        case "walk": locomotion.playback.walk = value
        case "jog": locomotion.playback.jog = value
        case "run": locomotion.playback.run = value
        default: return
        }
        queueLocomotion()
    }

    private func queueLocomotion() {
        queueSettings(["locomotion": ["idleThreshold": locomotion.idleThreshold, "jogThreshold": locomotion.jogThreshold,
            "runThreshold": locomotion.runThreshold, "stride": locomotion.stride,
            "playback": ["idle": locomotion.playback.idle, "walk": locomotion.playback.walk, "jog": locomotion.playback.jog, "run": locomotion.playback.run]]])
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
        guard foreground, trackingSessionRunning, connectionReady else { return }
        if sensorReady || povMode {
            let current = generation
            previewEncoder.submitVideo(frame) { [weak self] images in
                guard let self, current == self.generation else { return }
                if !self.handTrackingEnabled || !self.aligned || self.paused || !self.trackingReady
                    || ProcessInfo.processInfo.systemUptime - self.exactHandPreviewReceivedAt > 0.18 {
                    self.updateHandPreview(images, hands: [], captureTime: frame.timestamp, exact: false)
                }
                if self.sensorReady {
                    self.pendingVideo = (images, frame.timestamp)
                    self.flushSensor()
                }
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
        if (!ready && trackingReady) || (ProcessInfo.processInfo.systemUptime - exactHandPreviewReceivedAt > 0.18 && !handPreviewLandmarks.isEmpty) {
            clearHandPreviewLandmarks()
        }
        if trackingReady != ready { trackingReady = ready }
        if tracking != label { tracking = label }
        // Landmarks are continuous, independent of RGB encoding and the pose send slot.
        // Empty observations are sent too, so the desktop can lower a hand that leaves view.
        if handTrackingEnabled && povMode && aligned && !paused && ready && !handSending, let task = socket {
            let current = generation, selected = trackedHand, mediaPipeOnly = handInput == "mediapipe"
            let rawPose = frame.camera.viewMatrix(for: .landscapeRight).inverse
            let p = rawPose.columns.3, q = simd_normalize(simd_quatf(rawPose)).vector
            let intrinsics = frame.camera.intrinsics, size = frame.camera.imageResolution
            handTracker.submit(frame, captureSensors: true, mediaPipeOnly: mediaPipeOnly) { [weak self, weak task] hands, error, images in
                guard let self, let task, current == self.generation, self.socket === task,
                      self.handTrackingEnabled, self.povMode, self.aligned, !self.paused, self.trackingReady, !self.handSending,
                      ProcessInfo.processInfo.systemUptime - frame.timestamp < 0.25 else { return }
                // Preserve the classifier's physical side; the other hand never drives the selected arm.
                let selectedHands = hands.filter { selected == "Both" || $0["side"] as? String == selected }
                self.handSequence += 1; self.handSending = true
                let status = error ?? (selectedHands.isEmpty ? "Selected hand not visible" : "Tracking \(selected.lowercased()) hand")
                if self.handTrackingStatus != status { self.handTrackingStatus = status }
                var payload: [String: Any] = ["type": "hands", "version": 1, "seq": self.handSequence, "time": frame.timestamp,
                    "status": error == nil ? "tracking" : "unavailable", "hands": selectedHands,
                    "cameraPosition": [p.x, p.y, p.z], "cameraQuaternion": [q.x, q.y, q.z, q.w],
                    "intrinsics": [Double(intrinsics.columns.0.x) / Double(size.width), Double(intrinsics.columns.1.y) / Double(size.height),
                                   Double(intrinsics.columns.2.x) / Double(size.width), Double(intrinsics.columns.2.y) / Double(size.height)]]
                if let error { payload["message"] = error }
                self.send(payload, through: task, hands: true)
                if error != nil { self.clearHandPreviewLandmarks() }
                if let images {
                    self.updateHandPreview(images, hands: selectedHands, captureTime: frame.timestamp, exact: error == nil)
                    if self.sensorReady { self.sendSensor(images, hands: payload) }
                }
            }
        }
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

    private func clearHandPreviewLandmarks() {
        handPreviewLandmarks = []; exactHandPreviewReceivedAt = -.infinity
        handPreviewResetAt = ProcessInfo.processInfo.systemUptime
    }

    /// Exact inference images always keep their own landmarks. Live RGB replaces a stale inference preview without borrowing its skeleton.
    private func updateHandPreview(_ images: [String: Any], hands: [[String: Any]], captureTime: TimeInterval, exact: Bool) {
        guard captureTime.isFinite,
              (exact ? captureTime >= exactHandPreviewCaptureTime && captureTime >= handPreviewResetAt : captureTime >= handPreviewCaptureTime) else { return }
        guard let rgb = images["rgb"] as? [String: Any], let jpeg = rgb["jpeg"] as? String,
              let data = Data(base64Encoded: jpeg), let image = UIImage(data: data) else { return }
        handPreview = image; handPreviewCaptureTime = captureTime
        handPreviewLandmarks = exact ? hands.compactMap { $0["landmarks"] as? [[Double]] } : []
        if exact { exactHandPreviewCaptureTime = captureTime; exactHandPreviewReceivedAt = ProcessInfo.processInfo.systemUptime }
    }

    /// Separate socket and receiver acknowledgements bound image transport without delaying camera/hand metadata.
    private func updateSensorConnection() {
        guard connectionReady, let endpoint = socket?.originalRequest?.url else { closeSensorConnection(); return }
        guard sensorSocket == nil else { return }
        var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        components.path = "/sensors"
        guard let url = components.url else { return }
        let task = URLSession.shared.webSocketTask(with: URLRequest(url: url, timeoutInterval: 8))
        task.maximumMessageSize = 4096
        sensorSocket = task; sensorReady = false; sensorSending = false; sensorSequence = -1
        task.resume(); receiveSensor(task)
    }

    private func receiveSensor(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            DispatchQueue.main.async {
                guard let self, let task, self.sensorSocket === task else { return }
                switch result {
                case .failure:
                    self.retrySensorConnection()
                    return
                case .success(.string(let text)):
                    if let data = text.data(using: .utf8), let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        if message["type"] as? String == "sensor-connected" { self.sensorReady = true }
                        if message["type"] as? String == self.sensorAcknowledgement, message["seq"] as? Int == self.sensorSequence {
                            self.sensorSending = false
                            self.sensorDeadline?.cancel(); self.sensorDeadline = nil
                            self.flushSensor()
                        }
                    }
                default: break
                }
                self.receiveSensor(task)
            }
        }
    }

    private func sendSensor(_ images: [String: Any], hands: [String: Any]) {
        pendingSensor = (images, hands)
        flushSensor()
    }

    /// One acknowledged packet in flight, one latest tracking capture and one latest RGB capture.
    /// Alternate when both are pending so neither tracking nor live RGB can starve on a slow receiver.
    private func flushSensor() {
        guard sensorReady, !sensorSending, let task = sensorSocket else { return }
        var payload: [String: Any], acknowledgement: String
        if let pending = pendingSensor, pendingVideo == nil || !lastSensorWasAnalysis {
            pendingSensor = nil
            guard let time = pending.hands["time"] as? Double, ProcessInfo.processInfo.systemUptime - time < 0.25 else { flushSensor(); return }
            payload = pending.images
            payload["type"] = "sensor-frame"; payload["version"] = 1
            payload["seq"] = pending.hands["seq"]; payload["time"] = time; payload["hands"] = pending.hands
            acknowledgement = "sensor-accepted"
        } else if let pending = pendingVideo {
            pendingVideo = nil
            guard ProcessInfo.processInfo.systemUptime - pending.time < 0.25 else { flushSensor(); return }
            videoSequence += 1
            payload = pending.images
            payload["type"] = "sensor-video"; payload["version"] = 1; payload["seq"] = videoSequence; payload["time"] = pending.time
            acknowledgement = "video-accepted"
        } else { return }
        guard let data = try? JSONSerialization.data(withJSONObject: payload), data.count <= 700_000,
              let text = String(data: data, encoding: .utf8), let seq = payload["seq"] as? Int else { flushSensor(); return }
        sensorSending = true; sensorSequence = seq; sensorAcknowledgement = acknowledgement
        lastSensorWasAnalysis = acknowledgement == "sensor-accepted"
        let deadline = DispatchWorkItem { [weak self, weak task] in
            guard let self, let task, self.sensorSocket === task, self.sensorSending, self.sensorSequence == seq else { return }
            self.retrySensorConnection()
        }
        sensorDeadline = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: deadline)
        task.send(.string(text)) { [weak self, weak task] error in
            DispatchQueue.main.async {
                guard let self, let task, self.sensorSocket === task else { return }
                // Success waits for the desktop acknowledgement, rather than queuing another large image locally.
                if error != nil { self.retrySensorConnection() }
            }
        }
    }

    private func closeSensorConnection() {
        sensorDeadline?.cancel(); sensorDeadline = nil
        let previous = sensorSocket; sensorSocket = nil
        previous?.cancel(with: .goingAway, reason: nil)
        sensorReady = false; sensorSending = false; sensorSequence = -1
        pendingSensor = nil; pendingVideo = nil; lastSensorWasAnalysis = false
    }

    private func retrySensorConnection() {
        closeSensorConnection()
        let current = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, current == self.generation else { return }
            self.updateSensorConnection()
        }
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
                if error != nil { self.recover(message: "Connection lost. Reconnecting automatically…") }
            }
        }
    }

    func sessionWasInterrupted(_ session: ARSession) {
        guard trackingSessionRunning else { return }
        recover(message: "Tracking was interrupted. Reconnecting automatically; set the starting pose again.")
    }

    func session(_ session: ARSession, didFailWithError error: Error) {
        guard trackingSessionRunning else { return }
        recover(message: "Tracking stopped. Reconnecting automatically: \(error.localizedDescription)")
    }

    func disconnect(message: String = "Disconnected. Pair again when ready.") {
        pairedEndpoint = nil; hasPairing = false; reconnectAttempt = 0
        stopTransport(message: message)
        povMode = false; translationScale = 5; horizontalAssist = true
        recordingIntervalFrames = 1; recordingEase = "linear"
        previewMode = "webrtc"; previewQuality = "standard"; previewFPS = 60
        trackedHand = "Left"; handInput = "mediapipe"; locomotion = CameraLocomotionSettings()
        focalLength = 35; aperture = 4; exposure = 0; focusDistance = 3
        debugEnabled = false
    }

    private func stopTransport(message: String) {
        generation += 1
        awaitingCameraPermission = false
        reconnect?.cancel(); reconnect = nil
        connectionDeadline?.cancel(); connectionDeadline = nil
        closeSensorConnection()
        settingsUpdate?.cancel(); settingsUpdate = nil
        pendingSettings.removeAll()
        lensUpdate?.cancel(); lensUpdate = nil
        receiverDownload?.cancel(); receiverDownload = nil
        receiverView?.stopLoading()
        if receiverLoaded { receiverView?.evaluateJavaScript("window.receiver?.close()", completionHandler: nil) }
        receiverView?.configuration.userContentController.removeScriptMessageHandler(forName: "receiver")
        receiverView?.loadHTMLString("", baseURL: nil)
        receiverView?.navigationDelegate = nil
        receiverView = nil
        receiverLoaded = false; receiverVisible = false
        let previous = socket; socket = nil
        previous?.cancel(with: .goingAway, reason: nil)
        trackingSessionRunning = false; session.pause()
        handPreview = nil; clearHandPreviewLandmarks(); handPreviewCaptureTime = -.infinity; exactHandPreviewCaptureTime = -.infinity
        connectionReady = false; connecting = hasPairing; lensAvailable = false
        completedTake = nil
        reviewPlaying = false; reviewTime = 0; elapsed = 0; cameraName = "Camera A"
        previewEncoder.reset(); handTracker.reset(); handSending = false; handSequence = 0; videoSequence = 0; handTrackingEnabled = false; handTrackingStatus = "Hand tracking off"
        active = false; aligned = false; recording = false; paused = false; trackingReady = false; sending = false
        sequence = 0; lastSent = -1
        positionReadoutAt = -1; outgoingPosition = nil; positionReadout = "Waiting for ARKit position…"
        filteredOrientation = nil; orientationTime = nil
        tracking = "Waiting for tracking"; self.message = message
        UIApplication.shared.isIdleTimerDisabled = foreground && hasPairing
    }
}

private final class ReceiverBridge: NSObject, WKScriptMessageHandler {
    weak var owner: MotionController?
    private let generation: Int
    init(_ owner: MotionController, generation: Int) { self.owner = owner; self.generation = generation }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        owner?.receiverMessage(message.body, generation: generation)
    }
}
