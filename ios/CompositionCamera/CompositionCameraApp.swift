import SwiftUI
import WebKit
import AVFoundation
import VisionKit

@main
struct CompositionCameraApp: App {
    @StateObject private var controller = MotionController()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            CameraScreen(controller: controller)
                .preferredColorScheme(.light)
                .onChange(of: phase) { _, value in
                    if value == .background { controller.disconnect(message: "Connection paused. Pair again when ready.") }
                }
        }
    }
}

private struct CameraScreen: View {
    @ObservedObject var controller: MotionController
    @AppStorage("computerAddress") private var address = ""
    @State private var code = ""
    @Environment(\.scenePhase) private var phase
    @State private var scanning = false
    @State private var scanRequestPending = false
    @State private var scanRequestID = 0
    @State private var pendingScanStart = false
    @State private var scanMessage = ""
    @State private var pendingPairing: CameraPairingCode?
    @State private var manualPairing = false
    @State private var pendingManualConnection = false
    @State private var gridVisible = true
    @FocusState private var manualField: ManualField?
    private enum ManualField: Hashable { case address, code }

    var body: some View {
        // Read device insets before expanding the visual surface to the screen edges.
        GeometryReader { safeGeometry in
            GeometryReader { geometry in
                if controller.connectionReady {
                    HStack(spacing: 0) {
                        CameraMonitor(controller: controller, gridVisible: gridVisible, safeArea: safeGeometry.safeAreaInsets)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        Group {
                            if let take = controller.completedTake {
                                ReviewSidebar(controller: controller, take: take)
                            } else {
                                CameraSidebar(controller: controller, gridVisible: $gridVisible)
                            }
                        }
                        .padding(.top, safeGeometry.safeAreaInsets.top)
                        .padding(.bottom, safeGeometry.safeAreaInsets.bottom)
                        .padding(.trailing, safeGeometry.safeAreaInsets.trailing)
                        .frame(width: 280 + safeGeometry.safeAreaInsets.trailing)
                    }
                } else {
                    pairingScreen(size: geometry.size, safeArea: safeGeometry.safeAreaInsets)
                }
            }.ignoresSafeArea(.container)
        }
        .foregroundStyle(CameraPalette.text)
        .font(CameraFont.body(12))
        .tint(CameraPalette.accent)
        .background(CameraPalette.background.ignoresSafeArea())
        .sheet(isPresented: $manualPairing, onDismiss: connectManualPairing) { manualSheet }
        .onChange(of: phase) { _, value in
            if value == .background {
                scanRequestID += 1; scanRequestPending = false
                pendingScanStart = false
                pendingPairing = nil; pendingManualConnection = false; scanning = false
            } else if value == .active {
                startAuthorizedScanner()
            }
        }
    }

    private func pairingScreen(size: CGSize, safeArea: EdgeInsets) -> some View {
        let usableWidth = max(0, size.width - safeArea.leading - safeArea.trailing)
        let controlsWidth = max(76, usableWidth * 0.1)
        return HStack(spacing: 0) {
            ZStack {
                CameraPalette.preview
                if scanning {
                    PairingScanner(onScan: { pairing in
                        pendingPairing = pairing
                        scanning = false
                    }, onError: { scanMessage = $0 }, onStopped: connectScannedPairing)
                } else {
                    Image(systemName: "camera.viewfinder")
                        .font(.system(size: 64, weight: .ultraLight))
                        .foregroundStyle(CameraPalette.muted)
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            ScrollView {
                VStack(spacing: 20) {
                    Text("immersift").font(CameraFont.body(12, weight: .bold)).foregroundStyle(CameraPalette.accent)
                    VStack(spacing: 6) {
                        Button(action: scanPairingCode) {
                            VStack(spacing: 6) {
                                Image(systemName: "qrcode.viewfinder").font(.system(size: 18))
                                Text(scanning ? "Scanning…" : controller.connecting ? "Connecting…" : "Scan code")
                                    .multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                            }.padding(.vertical, 8)
                        }
                        .buttonStyle(CameraButtonStyle(primary: true))
                        .disabled(scanning || scanRequestPending || controller.connecting)
                        Button("Enter manually") {
                            scanRequestID += 1; scanRequestPending = false
                            pendingScanStart = false
                            pendingPairing = nil; scanning = false; manualPairing = true
                        }
                        .buttonStyle(CameraTextButtonStyle())
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .disabled(controller.connecting)
                        if scanning {
                            Button("Cancel scan") { pendingPairing = nil; scanning = false }
                                .buttonStyle(CameraTextButtonStyle())
                        }
                    }
                    if !scanMessage.isEmpty {
                        Text(scanMessage).font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted).multilineTextAlignment(.center)
                    } else if controller.connecting || controller.message != "Open Phone camera in the desktop editor and choose Pair iPhone." {
                        Text(controller.message).font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted).multilineTextAlignment(.center)
                    }
                }.frame(minHeight: max(0, size.height - safeArea.top - safeArea.bottom - 32))
            }
            .padding(.horizontal, 8)
            .padding(.top, 16 + safeArea.top)
            .padding(.bottom, 16 + safeArea.bottom)
            .padding(.trailing, safeArea.trailing)
            .frame(width: controlsWidth + safeArea.trailing, height: size.height)
            .background(CameraPalette.panel)
        }
    }

    private var manualSheet: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text("Enter code").font(CameraFont.body(20, weight: .semibold))
                    Spacer()
                    Button { pendingManualConnection = false; manualPairing = false } label: {
                        Image(systemName: "xmark").frame(width: 32, height: 32)
                    }.accessibilityLabel("Close pairing")
                }
                TextField("Computer address:port", text: $address)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    .focused($manualField, equals: .address)
                    .accessibilityLabel("Computer address")
                TextField("8-digit pairing code", text: $code).keyboardType(.numberPad)
                    .focused($manualField, equals: .code)
                    .accessibilityLabel("Pairing code")
                Button("Connect") { pendingManualConnection = true; manualPairing = false }
                    .buttonStyle(CameraButtonStyle(primary: true))
                    .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || code.utf8.count != 8 || !code.utf8.allSatisfy { (48...57).contains($0) })
            }.padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { manualField = nil } } }
        .font(CameraFont.body(12)).textFieldStyle(.roundedBorder)
        .foregroundStyle(CameraPalette.text).tint(CameraPalette.accent).background(CameraPalette.background)
        .presentationDetents([.height(290), .large])
    }


    private func scanPairingCode() {
        guard !controller.connecting, phase == .active else { return }
        guard DataScannerViewController.isSupported else {
            scanMessage = "Scanning is unavailable on this iPhone. Enter the code manually."
            manualPairing = true; return
        }
        scanRequestID += 1
        let requestID = scanRequestID
        scanRequestPending = true
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                guard requestID == scanRequestID else { return }
                scanRequestPending = false
                guard phase != .background, !controller.connecting, !manualPairing else { return }
                guard granted else {
                    scanMessage = "Allow camera access in Settings, or enter the code manually."
                    manualPairing = true; return
                }
                pendingScanStart = true
                startAuthorizedScanner()
            }
        }
    }

    private func startAuthorizedScanner() {
        guard pendingScanStart, phase == .active, !controller.connecting, !manualPairing else { return }
        pendingScanStart = false
        guard DataScannerViewController.isAvailable else {
            scanMessage = "The camera is unavailable. Enter the code manually."
            manualPairing = true; return
        }
        pendingPairing = nil; scanMessage = ""; scanning = true
    }

    private func connectScannedPairing() {
        // Dismantling the inline scanner releases the camera before ARKit starts.
        DispatchQueue.main.async {
            guard let pairing = pendingPairing, phase == .active else { return }
            pendingPairing = nil
            address = pairing.address; code = pairing.code
            controller.connect(address: address, code: code)
        }
    }

    private func connectManualPairing() {
        guard pendingManualConnection, phase == .active else { return }
        pendingManualConnection = false
        scanMessage = ""
        controller.connect(address: address, code: code)
    }
}

private struct CameraMonitor: View {
    @ObservedObject var controller: MotionController
    let gridVisible: Bool
    let safeArea: EdgeInsets

    var body: some View {
        ZStack {
            CameraPalette.preview
            if controller.receiverVisible {
                ReceiverView(webView: controller.webView)
            } else {
                ProgressView("Loading preview…").font(CameraFont.body(12)).tint(CameraPalette.muted)
            }
            if controller.completedTake != nil {
                Button {
                    controller.toggleReviewPlayback()
                } label: {
                    Image(systemName: controller.reviewPlaying ? "pause" : "play")
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(CameraOverlayButtonStyle())
                .accessibilityLabel(controller.reviewPlaying ? "Pause take preview" : "Play take preview")
                VStack {
                    Spacer()
                    HStack(spacing: 10) {
                        Slider(value: Binding(get: { controller.reviewTime }, set: {
                            controller.seekReview(to: $0)
                        }), in: 0...max(controller.completedTake?.duration ?? 0, 0.001))
                        .accessibilityLabel("Preview playhead")
                        Text(cameraTimecode(controller.reviewTime)).font(CameraFont.body(10, weight: .semibold)).monospacedDigit()
                    }
                    .padding(.leading, 16 + safeArea.leading).padding(.trailing, 16)
                    .padding(.bottom, 16 + safeArea.bottom)
                }.foregroundStyle(.white)
            } else {
                if gridVisible { CompositionGrid().allowsHitTesting(false) }
                VStack {
                    HStack(spacing: 12) {
                        Button { controller.disconnect() } label: {
                            Image(systemName: "chevron.left").frame(width: 32, height: 32)
                        }
                        .buttonStyle(CameraOverlayButtonStyle(round: true))
                        .disabled(controller.recording)
                        .accessibilityLabel("Back to pairing")
                        Text(controller.cameraName).lineLimit(1).truncationMode(.tail)
                        Spacer()
                        HStack(spacing: 6) {
                            Circle().fill(controller.recording ? CameraPalette.accent : .white).frame(width: 5, height: 5)
                            Text(controller.paused ? "PAUSED" : controller.recording ? "REC" : "LIVE")
                        }
                    }
                    .font(CameraFont.body(10, weight: .semibold))
                    .padding(.leading, 16 + safeArea.leading).padding(.trailing, 16).padding(.top, 16 + safeArea.top)
                    Spacer()
                    HStack {
                        Text(String(format: "%g mm", controller.focalLength))
                        Spacer()
                        Text("16:9 · 30 fps")
                        Spacer()
                        Text(cameraTimecode(controller.elapsed)).monospacedDigit()
                    }
                    .font(CameraFont.body(10, weight: .semibold))
                    .padding(.leading, 16 + safeArea.leading).padding(.trailing, 16).padding(.bottom, 16 + safeArea.bottom)
                }.foregroundStyle(.white).shadow(color: .black.opacity(0.25), radius: 2, y: 1)
                if controller.paused {
                    Text("Take paused").font(CameraFont.body(11)).padding(12)
                        .background(CameraPalette.panel, in: RoundedRectangle(cornerRadius: 12))
                        .allowsHitTesting(false)
                }
            }
        }.clipped()
    }
}

private struct CameraSidebar: View {
    @ObservedObject var controller: MotionController
    @Binding var gridVisible: Bool

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 10) {
                    VStack(spacing: 4) {
                        CameraSlider(title: "Motion speed", value: Binding(get: { controller.translationScale }, set: controller.setTranslationScale), range: 0.5...10, step: 0.5, readout: String(format: "%g×", controller.translationScale))
                            .disabled(controller.recording)
                        HStack { Text("0.5×"); Spacer(); Text("10×") }.font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    }
                    VStack(spacing: 4) {
                        CameraSlider(title: "Turn response", value: Binding(get: { controller.rotationResponse }, set: controller.setRotationResponse), range: 0.1...1, step: 0.05, readout: String(format: "%.0f%%", controller.rotationResponse * 100))
                            .disabled(controller.recording)
                            .accessibilityHint("Lower values soften hand shake. Higher values follow turns faster.")
                        HStack { Text("Smooth"); Spacer(); Text("Direct") }.font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    }
                    CameraSlider(title: "Zoom", value: Binding(get: { controller.focalLength }, set: controller.setFocalLength), range: 24...70, step: 1, readout: String(format: "%g mm", controller.focalLength))
                        .disabled(!controller.lensAvailable || controller.recording)
                    CameraSlider(title: "Depth of field", value: Binding(get: { controller.aperture }, set: controller.setAperture), range: 1.4...16, step: 0.1, readout: String(format: "ƒ / %.1f", controller.aperture))
                        .disabled(!controller.lensAvailable || controller.recording)
                    Button { controller.control("align") } label: { Label("Set starting pose", systemImage: "viewfinder") }
                        .buttonStyle(CameraButtonStyle())
                        .disabled(!controller.trackingReady || controller.recording)
                    DisclosureGroup("Camera settings") {
                        VStack(spacing: 16) {
                            CameraSlider(title: "Exposure", value: Binding(get: { controller.exposure }, set: controller.setExposure), range: -2...2, step: 0.1, readout: String(format: "%+.1f EV", controller.exposure))
                                .disabled(!controller.lensAvailable || controller.recording)
                            CameraSlider(title: "Focus distance", value: Binding(get: { controller.focusDistance }, set: controller.setFocusDistance), range: 0.5...10, step: 0.1, readout: String(format: "%.1f m", controller.focusDistance))
                                .disabled(!controller.lensAvailable || controller.recording)
                            Toggle("Composition grid", isOn: $gridVisible)
                            if controller.povMode && controller.handTrackingEnabled {
                                Text(controller.handTrackingStatus).frame(maxWidth: .infinity, alignment: .leading)
                            }
                            Toggle("Debug information", isOn: Binding(get: { controller.debugEnabled }, set: controller.setDebugEnabled))
                            if controller.debugEnabled {
                                Text(controller.tracking).frame(maxWidth: .infinity, alignment: .leading)
                                Text(controller.positionReadout).monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }.padding(.top, 16)
                    }
                    .font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted)
                    .padding(12).overlay(RoundedRectangle(cornerRadius: 12).stroke(CameraPalette.line, lineWidth: 1))
                }.padding(.horizontal, 20).padding(.vertical, 16)
            }
            VStack(spacing: 8) {
                HStack(spacing: 10) {
                    Button { controller.control(controller.recording ? "stop" : "record") } label: {
                        Label(controller.recording ? "Stop" : "Record", systemImage: controller.recording ? "stop.fill" : "record.circle")
                    }
                    .buttonStyle(CameraButtonStyle(primary: true))
                    .disabled(!controller.aligned || controller.paused && !controller.recording)
                    Button { controller.control(controller.paused ? "resume" : "pause") } label: {
                        Label(controller.paused ? "Resume" : "Pause", systemImage: controller.paused ? "play" : "pause")
                    }
                    .buttonStyle(CameraButtonStyle())
                    .disabled(!controller.recording)
                }
                Text(controller.message).font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    .multilineTextAlignment(.center).lineLimit(2).frame(height: 28, alignment: .top)
            }.padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 12)
                .overlay(alignment: .top) { CameraPalette.line.frame(height: 1) }
        }.background(CameraPalette.panel)
    }
}

private struct ReviewSidebar: View {
    @ObservedObject var controller: MotionController
    let take: CameraTake

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    HStack {
                        Text("immersift").font(CameraFont.body(16, weight: .bold)).foregroundStyle(CameraPalette.accent)
                        Spacer()
                        Label("Take captured", systemImage: "checkmark").font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Review take").font(CameraFont.body(22, weight: .semibold))
                        Text(take.name ?? (take.mode == "pov" ? "Character POV" : "Scene camera"))
                            .font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted)
                        VStack(spacing: 16) {
                            ReviewStat(title: "Duration", value: String(format: "%.1f s", take.duration))
                            if let lens = take.lens {
                                ReviewStat(title: "Lens / aperture", value: String(format: "%g mm / ƒ %.1f", lens.focalLength, lens.aperture))
                                ReviewStat(title: "Exposure / motion", value: String(format: "%+.1f EV / %g×", lens.exposure, take.translationScale ?? controller.translationScale))
                            } else if let speed = take.translationScale {
                                ReviewStat(title: "Motion speed", value: String(format: "%g×", speed))
                            }
                        }.padding(.top, 12)
                    }
                }.padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 16)
            }
            VStack(spacing: 6) {
                Button { controller.keepTake() } label: { Label("Keep take", systemImage: "checkmark") }
                    .buttonStyle(CameraButtonStyle(primary: true))
                Button { controller.retake() } label: { Label("Try another take", systemImage: "arrow.right") }
                    .buttonStyle(CameraTextButtonStyle())
                Text(controller.message).font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    .multilineTextAlignment(.center).lineLimit(2)
            }.padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 20)
        }.background(CameraPalette.panel)
    }
}


private struct ReviewStat: View {
    let title: String
    let value: String
    var body: some View {
        HStack(spacing: 12) {
            Text(title).foregroundStyle(CameraPalette.muted)
            Spacer(minLength: 0)
            Text(value).fontWeight(.semibold).monospacedDigit()
        }.font(CameraFont.body(11))
    }
}

private struct CameraSlider: View {
    let title: String
    @Binding var value: Double
    let range: ClosedRange<Double>
    let step: Double
    let readout: String

    var body: some View {
        VStack(spacing: 6) {
            HStack {
                Text(title).foregroundStyle(CameraPalette.muted)
                Spacer()
                Text(readout).fontWeight(.semibold).monospacedDigit()
            }.font(CameraFont.body(12))
            Slider(value: $value, in: range, step: step).accessibilityLabel(title).accessibilityValue(readout)
        }
    }
}

private struct CompositionGrid: View {
    var body: some View {
        GeometryReader { geometry in
            let imageHeight = min(geometry.size.height, geometry.size.width * 9 / 16)
            let imageWidth = imageHeight * 16 / 9
            let left = (geometry.size.width - imageWidth) / 2
            let top = (geometry.size.height - imageHeight) / 2
            Path { path in
                for fraction in [CGFloat(1) / 3, CGFloat(2) / 3] {
                    let x = left + imageWidth * fraction, y = top + imageHeight * fraction
                    path.move(to: CGPoint(x: x, y: top)); path.addLine(to: CGPoint(x: x, y: top + imageHeight))
                    path.move(to: CGPoint(x: left, y: y)); path.addLine(to: CGPoint(x: left + imageWidth, y: y))
                }
            }.stroke(.white.opacity(0.22), lineWidth: 1)
        }.accessibilityHidden(true)
    }
}

private enum CameraPalette {
    static let background = Color.white
    static let panel = Color.white
    static let preview = Color(red: 0.95, green: 0.94, blue: 0.92)
    static let line = Color(red: 224 / 255, green: 224 / 255, blue: 219 / 255)
    static let text = Color(red: 51 / 255, green: 45 / 255, blue: 35 / 255)
    static let muted = Color(red: 117 / 255, green: 104 / 255, blue: 84 / 255)
    static let accent = Color(red: 180 / 255, green: 81 / 255, blue: 34 / 255)
}

private enum CameraFont {
    static func body(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .custom(weight == .bold ? "Manrope-Bold" : weight == .semibold ? "Manrope-SemiBold" : "Manrope-Regular", size: size)
    }
}

private struct CameraButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(CameraFont.body(12, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(primary ? CameraPalette.panel : CameraPalette.text)
            .background(primary ? CameraPalette.accent : CameraPalette.panel, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(primary ? CameraPalette.accent : CameraPalette.line, lineWidth: 1))
            .opacity(enabled ? configuration.isPressed ? 0.75 : 1 : 0.34)
    }
}

private struct CameraTextButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted)
            .frame(maxWidth: .infinity, minHeight: 36).opacity(configuration.isPressed ? 0.6 : 1)
    }
}

private struct CameraOverlayButtonStyle: ButtonStyle {
    var round = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(CameraFont.body(12, weight: .semibold)).foregroundStyle(CameraPalette.text)
            .background(CameraPalette.panel, in: RoundedRectangle(cornerRadius: round ? 16 : 12))
            .opacity(enabled ? configuration.isPressed ? 0.75 : 1 : 0.34)
    }
}

private func cameraTimecode(_ seconds: Double) -> String {
    let tenths = Int((max(0, seconds) * 10).rounded())
    return String(format: "%02d:%02d.%d", tenths / 600, tenths % 600 / 10, tenths % 10)
}

private struct ReceiverView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

private struct CameraPairingCode: Decodable {
    let type: String
    let version: Int
    let address: String
    let code: String
    let expiresAt: Double

    static func parse(_ text: String) throws -> CameraPairingCode {
        guard text.utf8.count <= 1024, let data = text.data(using: .utf8),
              let value = try? JSONDecoder().decode(Self.self, from: data),
              value.type == "composition-camera", value.version == 1,
              value.code.utf8.count == 8, value.code.utf8.allSatisfy({ (48...57).contains($0) }),
              value.expiresAt.isFinite, value.expiresAt > 0, value.expiresAt <= 9_007_199_254_740_991,
              value.expiresAt.rounded() == value.expiresAt,
              isLocalAddress(value.address) else { throw PairingError.invalid }
        guard value.expiresAt > Date().timeIntervalSince1970 * 1000 else { throw PairingError.expired }
        return value
    }

    private static func isLocalAddress(_ value: String) -> Bool {
        guard value.utf8.count <= 21 else { return false }
        let parts = value.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, let port = Int(parts[1]), (1...65535).contains(port), String(port) == parts[1] else { return false }
        let octets = parts[0].split(separator: ".", omittingEmptySubsequences: false)
        guard octets.count == 4 else { return false }
        let numbers = octets.compactMap { Int($0) }
        guard numbers.count == 4, zip(numbers, octets).allSatisfy({ (0...255).contains($0.0) && String($0.0) == $0.1 }) else { return false }
        let a = numbers[0], b = numbers[1]
        return a == 10 || a == 172 && (16...31).contains(b) || a == 192 && b == 168
            || a == 169 && b == 254 || a == 100 && (64...127).contains(b)
    }

    private enum PairingError: LocalizedError {
        case invalid, expired
        var errorDescription: String? {
            switch self {
            case .invalid: return "This isn't an immersift pairing code. Scan the QR shown by Phone mapping → Pair iPhone."
            case .expired: return "This pairing code expired. Choose New pairing code on your computer."
            }
        }
    }
}

private struct PairingScanner: UIViewControllerRepresentable {
    let onScan: (CameraPairingCode) -> Void
    let onError: (String) -> Void
    let onStopped: () -> Void
    func makeUIViewController(context: Context) -> PairingScannerController { PairingScannerController(onScan: onScan, onError: onError, onStopped: onStopped) }
    func updateUIViewController(_ controller: PairingScannerController, context: Context) {}
    static func dismantleUIViewController(_ controller: PairingScannerController, coordinator: ()) { controller.shutdown() }
}

private final class PairingScannerController: UIViewController, DataScannerViewControllerDelegate {
    private let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
        recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isPinchToZoomEnabled: true,
        isGuidanceEnabled: true, isHighlightingEnabled: true)
    private let onScan: (CameraPairingCode) -> Void
    private let onError: (String) -> Void
    private let onStopped: () -> Void
    private var accepted = false

    init(onScan: @escaping (CameraPairingCode) -> Void, onError: @escaping (String) -> Void, onStopped: @escaping () -> Void) {
        self.onScan = onScan; self.onError = onError; self.onStopped = onStopped
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        scanner.delegate = self; addChild(scanner)
        scanner.view.frame = view.bounds; scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scanner.view); scanner.didMove(toParent: self)
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !accepted else { return }
        do { try scanner.startScanning() }
        catch { onError("Couldn't start the scanner. Close it and try again, or use Enter manually.") }
    }
    override func viewWillDisappear(_ animated: Bool) { stop(); super.viewWillDisappear(animated) }
    func stop() { scanner.stopScanning() }
    func shutdown() { stop(); onStopped() }
    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
        addedItems.forEach(read)
    }
    func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) { read(item) }
    func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
        onError("The camera is unavailable. Close the scanner and try again, or use Enter manually.")
    }
    private func read(_ item: RecognizedItem) {
        guard !accepted, case .barcode(let barcode) = item, let text = barcode.payloadStringValue else { return }
        do {
            let pairing = try CameraPairingCode.parse(text)
            accepted = true; stop(); onScan(pairing)
        } catch { onError(error.localizedDescription) }
    }
}
