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
    @State private var sidebarCollapsed = false
    @FocusState private var manualField: ManualField?
    private enum ManualField: Hashable { case address, code }

    var body: some View {
        // Read device insets before expanding the visual surface to the screen edges.
        GeometryReader { safeGeometry in
            GeometryReader { geometry in
                if controller.connectionReady {
                    HStack(spacing: 0) {
                        CameraMonitor(controller: controller, gridVisible: gridVisible,
                            safeArea: EdgeInsets(top: safeGeometry.safeAreaInsets.top, leading: safeGeometry.safeAreaInsets.leading,
                                bottom: safeGeometry.safeAreaInsets.bottom, trailing: sidebarCollapsed ? safeGeometry.safeAreaInsets.trailing : 0),
                            sidebarCollapsed: $sidebarCollapsed)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        if !sidebarCollapsed {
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
        .task { scanPairingCode() }
        .onChange(of: controller.connectionReady) { _, ready in
            if !ready { scanPairingCode() }
        }
        .onChange(of: controller.connecting) { _, connecting in
            if !connecting { scanPairingCode() }
        }
        .onChange(of: controller.completedTake?.id) { _, takeID in
            if takeID != nil { sidebarCollapsed = false }
        }
        .onChange(of: phase) { _, value in
            if value == .background {
                scanRequestID += 1; scanRequestPending = false
                pendingScanStart = false
                pendingPairing = nil; pendingManualConnection = false; scanning = false
            } else if value == .active {
                startAuthorizedScanner()
                scanPairingCode()
            }
        }
    }

    private func pairingScreen(size: CGSize, safeArea: EdgeInsets) -> some View {
        return HStack(spacing: 0) {
            ZStack {
                CameraPalette.preview
                if scanning {
                    PairingScanner(onScan: { pairing in
                        pendingPairing = pairing
                        scanning = false
                    }, onError: { message, unavailable in
                        scanMessage = message
                        if unavailable { scanning = false }
                    }, onStopped: connectScannedPairing)
                } else {
                    Image(systemName: "camera.viewfinder")
                        .font(.system(size: 64, weight: .ultraLight))
                        .foregroundStyle(CameraPalette.muted)
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if !sidebarCollapsed { ScrollView {
                VStack(spacing: 20) {
                    Text("immersift").font(CameraFont.body(24, weight: .bold)).foregroundStyle(CameraPalette.accent)
                    VStack(spacing: 8) {
                        Label(controller.connecting ? "Connecting…" : scanning ? "Scanning…" : "Camera scanner", systemImage: "qrcode.viewfinder")
                            .font(CameraFont.body(14, weight: .semibold))
                        Text("Point at the code on your desktop.")
                            .font(CameraFont.body(12)).foregroundStyle(CameraPalette.muted)
                    }
                    VStack(spacing: 6) {
                        if !scanning && !scanMessage.isEmpty && !controller.connecting {
                            Button("Retry camera", action: scanPairingCode)
                                .buttonStyle(CameraButtonStyle())
                        }
                        Button("Enter manually") {
                            scanRequestID += 1; scanRequestPending = false
                            pendingScanStart = false
                            pendingPairing = nil; scanning = false; manualPairing = true
                        }
                        .buttonStyle(CameraTextButtonStyle())
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .disabled(controller.connecting)
                    }
                    if !scanMessage.isEmpty {
                        Text(scanMessage).font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted).multilineTextAlignment(.center)
                    } else if controller.connecting || controller.message != "Open Phone camera in the desktop editor and choose Pair iPhone." {
                        Text(controller.message).font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted).multilineTextAlignment(.center)
                    }
                }.frame(minHeight: max(0, size.height - safeArea.top - safeArea.bottom - 24))
            }
            .padding(.horizontal, 2)
            .padding(.top, 12 + safeArea.top)
            .padding(.bottom, 12 + safeArea.bottom)
            .padding(.trailing, safeArea.trailing)
            .frame(width: 280 + safeArea.trailing, height: size.height)
            .background(CameraPalette.panel)
            }
        }
        .overlay(alignment: .topTrailing) {
            CameraSidebarToggle(collapsed: $sidebarCollapsed)
                .padding(.top, 12 + safeArea.top).padding(.trailing, 2 + safeArea.trailing)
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
        guard !controller.connectionReady, !controller.connecting, phase == .active,
              !scanning, !scanRequestPending, !pendingScanStart,
              pendingPairing == nil, !pendingManualConnection, !manualPairing else { return }
        guard DataScannerViewController.isSupported else {
            scanMessage = "Scanning is unavailable on this iPhone. Enter the code manually."
            return
        }
        let authorization = AVCaptureDevice.authorizationStatus(for: .video)
        guard authorization != .denied && authorization != .restricted else {
            scanMessage = "Allow camera access in Settings, or enter the code manually."
            return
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
                    return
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
            return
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
        guard pendingManualConnection, phase == .active else { scanPairingCode(); return }
        pendingManualConnection = false
        scanMessage = ""
        controller.connect(address: address, code: code)
    }
}

private struct CameraMonitor: View {
    @ObservedObject var controller: MotionController
    let gridVisible: Bool
    let safeArea: EdgeInsets
    @Binding var sidebarCollapsed: Bool

    var body: some View {
        ZStack {
            CameraPalette.preview
            if controller.receiverVisible {
                ReceiverView(webView: controller.webView)
            } else {
                ProgressView("Loading preview…").font(CameraFont.body(12)).tint(CameraPalette.muted)
            }
            if controller.completedTake != nil {
                VStack {
                    HStack { Spacer(); CameraSidebarToggle(collapsed: $sidebarCollapsed) }
                    Spacer()
                }.padding(.top, 12 + safeArea.top).padding(.trailing, 2 + safeArea.trailing)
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
                    .padding(.leading, 2 + safeArea.leading).padding(.trailing, 2 + safeArea.trailing)
                    .padding(.bottom, 12 + safeArea.bottom)
                }.foregroundStyle(.white)
            } else {
                if gridVisible { CompositionGrid().allowsHitTesting(false) }
                VStack {
                    HStack(spacing: 12) {
                        Button { controller.disconnect() } label: {
                            Image(systemName: "chevron.left").frame(width: 44, height: 44)
                        }
                        .buttonStyle(CameraOverlayButtonStyle(round: true))
                        .disabled(controller.recording)
                        .accessibilityLabel("Back to pairing")
                        Text(controller.cameraName).lineLimit(1).truncationMode(.tail)
                        Spacer()
                        HStack(spacing: 6) {
                            Circle().fill(controller.recording ? CameraPalette.recordRed : .white).frame(width: 5, height: 5)
                            Text(controller.recording ? "REC" : "LIVE")
                        }
                        .opacity(controller.paused ? 0 : 1)
                        .accessibilityHidden(controller.paused)
                        CameraSidebarToggle(collapsed: $sidebarCollapsed)
                    }
                    .font(CameraFont.body(10, weight: .semibold))
                    .padding(.leading, 2 + safeArea.leading).padding(.trailing, 2 + safeArea.trailing).padding(.top, 12 + safeArea.top)
                    Spacer()
                    HStack {
                        Text(controller.povMode ? "POV" : String(format: "%g mm", controller.focalLength))
                        Spacer()
                        Text("16:9")
                        Spacer()
                        Text(cameraTimecode(controller.elapsed)).monospacedDigit()
                    }
                    .font(CameraFont.body(10, weight: .semibold))
                    .padding(.leading, 2 + safeArea.leading).padding(.trailing, 2 + safeArea.trailing)
                    .padding(.bottom, (sidebarCollapsed ? 100 : 12) + safeArea.bottom)
                }.foregroundStyle(.white).shadow(color: .black.opacity(0.25), radius: 2, y: 1)
                if sidebarCollapsed {
                    VStack {
                        Spacer()
                        HStack {
                            Spacer()
                            CameraTransport(controller: controller, showMessage: false)
                                .padding(10).frame(width: 244)
                                .background(CameraPalette.panel, in: RoundedRectangle(cornerRadius: 16))
                        }
                    }
                    .padding(.trailing, 2 + safeArea.trailing).padding(.bottom, 12 + safeArea.bottom)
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
                VStack(spacing: 16) {
                    CameraSettingPicker(title: "Phone mode", value: Binding(get: { controller.povMode ? "pov" : "camera" }, set: controller.setMode), options: [("Camera", "camera"), ("POV", "pov")])
                        .disabled(!controller.connectionReady || controller.recording || controller.completedTake != nil)
                        .accessibilityHint("Switch modes without pairing again, then set the starting pose.")
                    Button { controller.control("align") } label: { Label("Set starting pose", systemImage: "viewfinder") }
                        .buttonStyle(CameraButtonStyle())
                        .disabled(!controller.trackingReady || controller.recording)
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
                    if !controller.povMode {
                        CameraSlider(title: "Zoom", value: Binding(get: { controller.focalLength }, set: controller.setFocalLength), range: 24...70, step: 1, readout: String(format: "%g mm", controller.focalLength))
                            .disabled(!controller.lensAvailable || controller.recording)
                        CameraSlider(title: "Depth of field", value: Binding(get: { controller.aperture }, set: controller.setAperture), range: 1.4...16, step: 0.1, readout: String(format: "ƒ / %.1f", controller.aperture))
                            .disabled(!controller.lensAvailable || controller.recording)
                    }
                    DisclosureGroup("Camera settings") {
                        VStack(spacing: 16) {
                            if !controller.povMode {
                                CameraSlider(title: "Exposure", value: Binding(get: { controller.exposure }, set: controller.setExposure), range: -2...2, step: 0.1, readout: String(format: "%+.1f EV", controller.exposure))
                                    .disabled(!controller.lensAvailable || controller.recording)
                                CameraSlider(title: "Focus distance", value: Binding(get: { controller.focusDistance }, set: controller.setFocusDistance), range: 0.5...10, step: 0.1, readout: String(format: "%.1f m", controller.focusDistance))
                                    .disabled(!controller.lensAvailable || controller.recording)
                            }
                            Toggle("Horizontal assist", isOn: Binding(get: { controller.horizontalAssist }, set: controller.setHorizontalAssist))
                                .disabled(controller.recording)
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
                    .cameraSettingsGroup()
                    DisclosureGroup("Recording") {
                        VStack(spacing: 16) {
                            CameraSlider(title: "Key spacing", value: Binding(get: { Double(controller.recordingIntervalFrames) }, set: { controller.setRecordingIntervalFrames(Int($0)) }), range: 1...30, step: 1, readout: "\(controller.recordingIntervalFrames) frames")
                            CameraSettingPicker(title: "Interpolation", value: Binding(get: { controller.recordingEase }, set: controller.setRecordingEase), options: [("Linear", "linear"), ("Smooth", "smooth"), ("Ease in", "ease-in"), ("Ease out", "ease-out")])
                        }.padding(.top, 16).disabled(controller.recording)
                    }.cameraSettingsGroup()
                    DisclosureGroup("Preview") {
                        VStack(spacing: 16) {
                            CameraSettingPicker(title: "Transport", value: Binding(get: { controller.previewMode }, set: controller.setPreviewMode), options: [("WebRTC", "webrtc"), ("JPEG", "jpeg")])
                            CameraSettingPicker(title: "Quality", value: Binding(get: { controller.previewQuality }, set: controller.setPreviewQuality), options: [("Low", "low"), ("Standard", "standard"), ("High", "high")])
                            CameraSettingPicker(title: "Frame rate", value: Binding(get: { controller.previewFPS }, set: controller.setPreviewFPS), options: [("30 fps", 30), ("60 fps", 60)])
                                .disabled(controller.previewMode != "webrtc")
                        }.padding(.top, 16)
                    }.cameraSettingsGroup()
                    if controller.povMode {
                        DisclosureGroup("POV hands") {
                            VStack(spacing: 16) {
                                Toggle("Hand tracking", isOn: Binding(get: { controller.handTrackingEnabled }, set: controller.setHandTrackingEnabled))
                                CameraSettingPicker(title: "Tracked hand", value: Binding(get: { controller.trackedHand }, set: controller.setTrackedHand), options: [("Left", "Left"), ("Right", "Right")])
                                    .disabled(!controller.handTrackingEnabled)
                                Text(controller.handTrackingStatus).frame(maxWidth: .infinity, alignment: .leading)
                            }.padding(.top, 16).disabled(controller.recording)
                        }.cameraSettingsGroup()
                        DisclosureGroup("Walking") {
                            VStack(spacing: 16) {
                                CameraSlider(title: "Step length", value: Binding(get: { controller.locomotion.stride }, set: { controller.setLocomotionValue($0, at: \.stride) }), range: 0.4...1.4, step: 0.05, readout: String(format: "%.2f×", controller.locomotion.stride))
                                CameraSlider(title: "Idle threshold", value: Binding(get: { controller.locomotion.idleThreshold }, set: { controller.setLocomotionValue($0, at: \.idleThreshold) }), range: 0.03...max(controller.locomotion.idleThreshold, min(0.5, (controller.locomotion.jogThreshold - 0.1).nextDown)), step: 0.01, readout: String(format: "%.2f m/s", controller.locomotion.idleThreshold))
                                CameraSlider(title: "Jog threshold", value: Binding(get: { controller.locomotion.jogThreshold }, set: { controller.setLocomotionValue($0, at: \.jogThreshold) }), range: min(controller.locomotion.jogThreshold, max(0.3, (controller.locomotion.idleThreshold + 0.1).nextUp))...max(controller.locomotion.jogThreshold, min(4, (controller.locomotion.runThreshold - 0.2).nextDown)), step: 0.05, readout: String(format: "%.2f m/s", controller.locomotion.jogThreshold))
                                CameraSlider(title: "Run threshold", value: Binding(get: { controller.locomotion.runThreshold }, set: { controller.setLocomotionValue($0, at: \.runThreshold) }), range: min(controller.locomotion.runThreshold, max(0.6, (controller.locomotion.jogThreshold + 0.2).nextUp))...8, step: 0.05, readout: String(format: "%.2f m/s", controller.locomotion.runThreshold))
                                ForEach(["idle", "walk", "jog", "run"], id: \.self) { mode in
                                    CameraSlider(title: "\(mode.capitalized) playback", value: Binding(get: { playbackValue(mode) }, set: { controller.setLocomotionPlayback($0, mode: mode) }), range: 0.25...2, step: 0.05, readout: String(format: "%.2f×", playbackValue(mode)))
                                }
                            }.padding(.top, 16).disabled(controller.recording)
                        }.cameraSettingsGroup()
                    }
                }.padding(.horizontal, 2).padding(.vertical, 12)
            }
            CameraTransport(controller: controller)
                .padding(.horizontal, 2).padding(.top, 12).padding(.bottom, 12)
                .overlay(alignment: .top) { CameraPalette.line.frame(height: 1) }
        }.background(CameraPalette.panel)
    }

    private func playbackValue(_ mode: String) -> Double {
        switch mode {
        case "idle": return controller.locomotion.playback.idle
        case "walk": return controller.locomotion.playback.walk
        case "jog": return controller.locomotion.playback.jog
        default: return controller.locomotion.playback.run
        }
    }
}

private extension View {
    func cameraSettingsGroup() -> some View {
        font(CameraFont.body(11)).foregroundStyle(CameraPalette.muted)
            .padding(.horizontal, 4).padding(.vertical, 12).overlay(RoundedRectangle(cornerRadius: 12).stroke(CameraPalette.line, lineWidth: 1))
    }
}

private struct CameraSettingPicker<Value: Hashable>: View {
    let title: String
    @Binding var value: Value
    let options: [(String, Value)]
    var body: some View {
        Picker(title, selection: $value) {
            ForEach(options.indices, id: \.self) { index in
                Text(options[index].0).tag(options[index].1)
            }
        }.pickerStyle(.menu).font(CameraFont.body(12)).frame(minHeight: 44).accessibilityLabel(title)
    }
}

private struct CameraSidebarToggle: View {
    @Binding var collapsed: Bool
    var body: some View {
        Button { collapsed.toggle() } label: {
            Image(systemName: collapsed ? "sidebar.right" : "chevron.right").frame(width: 44, height: 44)
        }
        .buttonStyle(CameraOverlayButtonStyle(round: true))
        .accessibilityLabel(collapsed ? "Show sidebar" : "Minimize sidebar")
    }
}

private struct CameraTransport: View {
    @ObservedObject var controller: MotionController
    var showMessage = true
    private var recordingLabel: String {
        controller.recording ? controller.paused ? "Resume take" : "Stop take" : "Record take"
    }
    private var canFinish: Bool { controller.recording && controller.paused }

    var body: some View {
        VStack(spacing: 8) {
            ZStack(alignment: .trailing) {
                Button {
                    controller.control(controller.recording ? controller.paused ? "resume" : "pause" : "record")
                } label: {
                    ZStack {
                        Circle().stroke(CameraPalette.recordRed, lineWidth: 2).frame(width: 62, height: 62)
                        if controller.recording && !controller.paused {
                            RoundedRectangle(cornerRadius: 5).fill(CameraPalette.recordRed).frame(width: 24, height: 24)
                        } else {
                            Circle().fill(CameraPalette.recordRed).frame(width: 52, height: 52)
                        }
                    }.frame(width: 64, height: 64)
                }
                .buttonStyle(.plain)
                .disabled(!controller.recording && !controller.aligned)
                .accessibilityLabel(recordingLabel)
                .accessibilityHint(controller.recording && !controller.paused ? "Pauses this take. Tap again to resume." : "")
                .frame(maxWidth: .infinity)

                Button("Finish") { controller.control("stop") }
                    .font(CameraFont.body(11, weight: .semibold))
                    .frame(width: 64, height: 44)
                    .background(CameraPalette.panel, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(CameraPalette.line, lineWidth: 1))
                    .buttonStyle(.plain)
                    .opacity(canFinish ? 1 : 0)
                    .disabled(!canFinish)
                    .accessibilityHidden(!canFinish)
                    .accessibilityLabel("Finish take")
            }.frame(height: 64)
            if showMessage {
                Text(controller.cameraNotice ?? "").font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    .multilineTextAlignment(.center).lineLimit(2).frame(height: 28, alignment: .top)
            }
        }
    }
}

private struct ReviewSidebar: View {
    @ObservedObject var controller: MotionController
    let take: CameraTake

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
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
                }.padding(.horizontal, 2).padding(.top, 12).padding(.bottom, 12)
            }
            VStack(spacing: 6) {
                Button { controller.keepTake() } label: { Label("Keep take", systemImage: "checkmark") }
                    .buttonStyle(CameraButtonStyle(primary: true))
                Button { controller.retake() } label: { Label("Try another take", systemImage: "arrow.right") }
                    .buttonStyle(CameraTextButtonStyle())
                Text(controller.message).font(CameraFont.body(10)).foregroundStyle(CameraPalette.muted)
                    .multilineTextAlignment(.center).lineLimit(2)
            }.padding(.horizontal, 2).padding(.top, 12).padding(.bottom, 12)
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
            Path { path in
                for fraction in [CGFloat(1) / 3, CGFloat(2) / 3] {
                    let x = geometry.size.width * fraction, y = geometry.size.height * fraction
                    path.move(to: CGPoint(x: x, y: 0)); path.addLine(to: CGPoint(x: x, y: geometry.size.height))
                    path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: geometry.size.width, y: y))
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
    static let recordRed = Color(red: 229 / 255, green: 57 / 255, blue: 53 / 255)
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
    let onError: (String, Bool) -> Void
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
    private let onError: (String, Bool) -> Void
    private let onStopped: () -> Void
    private var accepted = false

    init(onScan: @escaping (CameraPairingCode) -> Void, onError: @escaping (String, Bool) -> Void, onStopped: @escaping () -> Void) {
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
        catch { onError("Couldn't start the camera. Retry, or enter the code manually.", true) }
    }
    override func viewWillDisappear(_ animated: Bool) { stop(); super.viewWillDisappear(animated) }
    func stop() { scanner.stopScanning() }
    func shutdown() { stop(); onStopped() }
    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
        addedItems.forEach(read)
    }
    func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) { read(item) }
    func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
        onError("The camera is unavailable. Retry, or enter the code manually.", true)
    }
    private func read(_ item: RecognizedItem) {
        guard !accepted, case .barcode(let barcode) = item, let text = barcode.payloadStringValue else { return }
        do {
            let pairing = try CameraPairingCode.parse(text)
            accepted = true; stop(); onScan(pairing)
        } catch { onError(error.localizedDescription, false) }
    }
}
