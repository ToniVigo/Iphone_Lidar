// LowLightVisionCaptureManager.swift
// Captura RGB+VIO para reconstrucción en servidor (modo poca luz / sin LiDAR)
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation
import ARKit
import RealityKit
import AVFoundation
import CoreImage
import CoreMedia
import Combine
import UIKit
import simd

@MainActor
final class LowLightVisionCaptureManager: NSObject, ObservableObject, ARSessionDelegate {
    @Published var isCapturing: Bool = false
    @Published var torchEnabled: Bool = true
    @Published var keyframeCount: Int = 0
    @Published var validLuminancePct: Int = 0
    @Published var featurePointCount: Int = 0
    @Published var statusMessage: String = "Listo para capturar RGB+VIO"
    @Published var isInsufficientFeatures: Bool = false
    @Published var thermalWarning: Bool = false

    weak var arView: ARView?

    private struct KeyframeRecord {
        let index: Int
        let filename: String
        let timestamp: Double
        let width: Int
        let height: Int
        let intrinsics: CameraIntrinsicsPayload
        let cameraToWorld: [Float]
        let validLuminanceRatio: Float
        let featurePoints: [Vec3Payload]
        let jpegData: Data
    }

    private final class FrameGate: @unchecked Sendable {
        private let lock = NSLock()
        private var isCapturing: Bool = false
        private var keyframeCount: Int = 0
        private var lastAcceptedTimestamp: Double = -Double.greatestFiniteMagnitude
        private var lastAcceptedPosition: SIMD3<Float>?
        private var lastAcceptedForward: SIMD3<Float>?
        private var lastHapticTimestamp: Double = -Double.greatestFiniteMagnitude
        private var maxWidth: Int = 960
        private var minIntervalSeconds: Double = 0.45

        func configure(isCapturing: Bool, maxWidth: Int, minIntervalSeconds: Double) {
            lock.lock()
            self.isCapturing = isCapturing
            self.maxWidth = maxWidth
            self.minIntervalSeconds = minIntervalSeconds
            lock.unlock()
        }

        func reset() {
            lock.lock()
            isCapturing = false
            keyframeCount = 0
            lastAcceptedTimestamp = -Double.greatestFiniteMagnitude
            lastAcceptedPosition = nil
            lastAcceptedForward = nil
            lastHapticTimestamp = -Double.greatestFiniteMagnitude
            maxWidth = 960
            minIntervalSeconds = 0.45
            lock.unlock()
        }

        func snapshot() -> (isCapturing: Bool, keyframeCount: Int, maxWidth: Int, minIntervalSeconds: Double, lastAcceptedTimestamp: Double, lastAcceptedPosition: SIMD3<Float>?, lastAcceptedForward: SIMD3<Float>?, lastHapticTimestamp: Double) {
            lock.lock()
            let value = (isCapturing, keyframeCount, maxWidth, minIntervalSeconds, lastAcceptedTimestamp, lastAcceptedPosition, lastAcceptedForward, lastHapticTimestamp)
            lock.unlock()
            return value
        }

        func markAccepted(timestamp: Double, position: SIMD3<Float>, forward: SIMD3<Float>) -> Int {
            lock.lock()
            keyframeCount += 1
            lastAcceptedTimestamp = timestamp
            lastAcceptedPosition = position
            lastAcceptedForward = forward
            let count = keyframeCount
            lock.unlock()
            return count
        }

        func markHaptic(timestamp: Double) {
            lock.lock()
            lastHapticTimestamp = timestamp
            lock.unlock()
        }
    }

    private static let sharedCIContext = CIContext(options: nil)
    private static let maxKeyframes: Int = 120
    private static let maxFeaturePoints: Int = 400
    private static let minTranslationMeters: Float = 0.12
    private static let minRotationDegrees: Float = 10.0
    private static let minLuminanceRatio: Float = 0.18
    private static let minLuminanceValue: UInt8 = 26
    private static let maxLuminanceValue: UInt8 = 242
    private static let luminanceSampleStep: Int = 8
    private static let hapticCooldownSeconds: Double = 4.0
    private static let normalMaxWidth: Int = 960
    private static let thermalMaxWidth: Int = 640
    private static let normalMinIntervalSeconds: Double = 0.45
    private static let thermalMinIntervalSeconds: Double = 0.85
    private static let jpegQuality: CGFloat = 0.72

    nonisolated private let gate = FrameGate()
    private var keyframes: [KeyframeRecord] = []
    private var captureDirectoryURL: URL?
    private var thermalStateObserver: NSObjectProtocol?
    private var lastStatusMessageUpdateTimestamp: Double = 0

    deinit {
        if let observer = thermalStateObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    func attach(arView: ARView) {
        self.arView = arView
        arView.session.delegate = self
    }

    func startCapture() {
        guard let arView = arView else {
            statusMessage = "Error: ARView no asignado"
            return
        }

        let config = ARWorldTrackingConfiguration()
        config.worldAlignment = .gravityAndHeading
        config.planeDetection = [.horizontal, .vertical]
        if #available(iOS 16.0, *) {
            // Mantener configuración conservadora para compatibilidad amplia.
        }

        arView.session.run(config, options: [])

        do {
            try configureCaptureDevice(torchEnabled: torchEnabled)
        } catch {
            statusMessage = "Aviso: no se pudo configurar cámara (\(error.localizedDescription))"
        }

        observeThermalStateIfNeeded()
        applyThermalPolicy(ProcessInfo.processInfo.thermalState)

        isCapturing = true
        statusMessage = "Capturando fotogramas RGB+VIO..."
        syncGate()
    }

    func pauseCapture() {
        isCapturing = false
        syncGate()
        statusMessage = "Captura pausada"
        setTorchEnabledInternal(false, restoreUserPreference: false)
    }

    func resetCapture() {
        keyframes.removeAll()
        keyframeCount = 0
        validLuminancePct = 0
        featurePointCount = 0
        isInsufficientFeatures = false
        statusMessage = isCapturing ? "Captura reiniciada" : "Listo para capturar RGB+VIO"
        gate.reset()
        syncGate()
        if let captureDirectoryURL = captureDirectoryURL {
            try? FileManager.default.removeItem(at: captureDirectoryURL)
            self.captureDirectoryURL = nil
        }
    }

    func toggleTorch() {
        torchEnabled.toggle()
        do {
            try configureCaptureDevice(torchEnabled: torchEnabled)
            if !torchEnabled {
                // Asegura apagado explícito.
                try setTorchActive(false)
            }
        } catch {
            statusMessage = "No se pudo cambiar la linterna: \(error.localizedDescription)"
        }
    }

    func buildCapturePackage() -> (manifest: VisionCaptureManifestPayload, framesDir: URL, frameFiles: [URL], thumbnailData: Data?, totalBytes: Int)? {
        guard !keyframes.isEmpty else { return nil }

        let fileManager = FileManager.default
        let packageDir = fileManager.temporaryDirectory
            .appendingPathComponent("lidarmapper-vision-\(UUID().uuidString)", isDirectory: true)
        let framesDir = packageDir.appendingPathComponent("frames", isDirectory: true)

        do {
            try fileManager.createDirectory(at: framesDir, withIntermediateDirectories: true)
        } catch {
            statusMessage = "Error creando paquete de captura: \(error.localizedDescription)"
            return nil
        }

        var frameFiles: [URL] = []
        frameFiles.reserveCapacity(keyframes.count)
        var totalBytes = 0
        var manifestKeyframes: [VisionKeyframePayload] = []
        manifestKeyframes.reserveCapacity(keyframes.count)

        for record in keyframes {
            let fileURL = framesDir.appendingPathComponent(record.filename)
            do {
                try record.jpegData.write(to: fileURL, options: .atomic)
            } catch {
                statusMessage = "Error guardando keyframe: \(error.localizedDescription)"
                return nil
            }
            frameFiles.append(fileURL)
            totalBytes += record.jpegData.count
            manifestKeyframes.append(
                VisionKeyframePayload(
                    index: record.index,
                    filename: record.filename,
                    timestamp: record.timestamp,
                    width: record.width,
                    height: record.height,
                    intrinsics: record.intrinsics,
                    cameraToWorld: record.cameraToWorld,
                    validLuminanceRatio: record.validLuminanceRatio,
                    featurePoints: record.featurePoints
                )
            )
        }

        let manifest = VisionCaptureManifestPayload(
            schemaVersion: 1,
            voxelSizeM: 0.03,
            torchEnabled: torchEnabled,
            keyframes: manifestKeyframes
        )

        let thumbnailData = keyframes.last?.jpegData
        captureDirectoryURL = packageDir
        return (manifest: manifest, framesDir: framesDir, frameFiles: frameFiles, thumbnailData: thumbnailData, totalBytes: totalBytes)
    }

    // MARK: - ARSessionDelegate

    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let state = gate.snapshot()
        guard state.isCapturing else { return }
        guard state.keyframeCount < LowLightVisionCaptureManager.maxKeyframes else { return }
        guard frame.camera.trackingState == .normal else {
            handleTrackingState(frame.camera.trackingState, timestamp: frame.timestamp)
            return
        }

        let timestamp = frame.timestamp
        if timestamp - state.lastAcceptedTimestamp < state.minIntervalSeconds {
            return
        }

        let cameraTransform = frame.camera.transform
        let position = SIMD3<Float>(cameraTransform.columns.3.x, cameraTransform.columns.3.y, cameraTransform.columns.3.z)
        let forward = SIMD3<Float>(-cameraTransform.columns.2.x, -cameraTransform.columns.2.y, -cameraTransform.columns.2.z)

        if let lastPos = state.lastAcceptedPosition, let lastForward = state.lastAcceptedForward {
            let distance = simd_distance(position, lastPos)
            let dot = max(-1.0, min(1.0, simd_dot(simd_normalize(forward), simd_normalize(lastForward))))
            let angleDeg = acos(dot) * 180.0 / Float.pi
            if distance < LowLightVisionCaptureManager.minTranslationMeters && angleDeg < LowLightVisionCaptureManager.minRotationDegrees {
                return
            }
        }

        let pixelBuffer = frame.capturedImage
        let bufferWidth = CVPixelBufferGetWidth(pixelBuffer)
        let bufferHeight = CVPixelBufferGetHeight(pixelBuffer)
        guard bufferWidth > 0, bufferHeight > 0 else { return }

        let luminanceRatio = LowLightVisionCaptureManager.computeLuminanceRatio(pixelBuffer: pixelBuffer)
        guard luminanceRatio >= LowLightVisionCaptureManager.minLuminanceRatio else {
            publishMetrics(validLuminanceRatio: luminanceRatio, featurePointCount: 0, statusHint: "Luz insuficiente, acerca más la escena o activa linterna")
            return
        }

        let featurePoints = LowLightVisionCaptureManager.extractFeaturePoints(frame: frame, limit: LowLightVisionCaptureManager.maxFeaturePoints)
        guard !featurePoints.isEmpty else {
            publishMetrics(validLuminanceRatio: luminanceRatio, featurePointCount: 0, statusHint: "Pocos puntos VIO, mueve el iPhone lentamente")
            return
        }

        guard let jpegData = LowLightVisionCaptureManager.makeJpegData(pixelBuffer: pixelBuffer, maxWidth: state.maxWidth) else {
            return
        }

        let exportScale = LowLightVisionCaptureManager.exportScale(bufferWidth: bufferWidth, bufferHeight: bufferHeight, maxWidth: state.maxWidth)
        let scaledWidth = Int((Float(bufferWidth) * exportScale).rounded())
        let scaledHeight = Int((Float(bufferHeight) * exportScale).rounded())

        let intrinsics = frame.camera.intrinsics
        let intrinsicsPayload = CameraIntrinsicsPayload(
            fx: intrinsics.columns.0.x * exportScale,
            fy: intrinsics.columns.1.y * exportScale,
            cx: intrinsics.columns.2.x * exportScale,
            cy: intrinsics.columns.2.y * exportScale
        )

        let matrix = LowLightVisionCaptureManager.matrixArrayRowMajor(from: cameraTransform)
        let acceptedIndex = state.keyframeCount
        let filename = String(format: "frame_%04d.jpg", acceptedIndex)
        let record = KeyframeRecord(
            index: acceptedIndex,
            filename: filename,
            timestamp: timestamp,
            width: max(1, scaledWidth),
            height: max(1, scaledHeight),
            intrinsics: intrinsicsPayload,
            cameraToWorld: matrix,
            validLuminanceRatio: luminanceRatio,
            featurePoints: featurePoints,
            jpegData: jpegData
        )

        let newCount = gate.markAccepted(timestamp: timestamp, position: position, forward: forward)

        Task { @MainActor [weak self] in
            guard let self = self else { return }
            guard self.isCapturing else { return }
            self.keyframes.append(record)
            self.keyframeCount = newCount
            self.validLuminancePct = Int((luminanceRatio * 100.0).rounded())
            self.featurePointCount = featurePoints.count
            self.isInsufficientFeatures = false
            self.statusMessage = "Keyframes: \(newCount)/\(LowLightVisionCaptureManager.maxKeyframes) · luz \(self.validLuminancePct)% · puntos \(featurePoints.count)"
            if newCount >= LowLightVisionCaptureManager.maxKeyframes {
                self.isCapturing = false
                self.syncGate()
                self.statusMessage = "Límite de keyframes alcanzado (\(LowLightVisionCaptureManager.maxKeyframes))"
                self.setTorchEnabledInternal(false, restoreUserPreference: false)
            }
        }
    }

    nonisolated private func handleTrackingState(_ trackingState: ARCamera.TrackingState, timestamp: Double) {
        let state = gate.snapshot()
        guard state.isCapturing else { return }
        if case .limited(let reason) = trackingState, reason == .insufficientFeatures {
            if timestamp - state.lastHapticTimestamp >= LowLightVisionCaptureManager.hapticCooldownSeconds {
                gate.markHaptic(timestamp: timestamp)
                Task { @MainActor [weak self] in
                    guard let self = self else { return }
                    self.isInsufficientFeatures = true
                    self.statusMessage = "Tracking limitado: mueve el iPhone más lento y con más textura visible"
                    let generator = UINotificationFeedbackGenerator()
                    generator.notificationOccurred(.warning)
                }
            }
        }
    }

    // MARK: - Camera / Torch / Exposure

    private func configureCaptureDevice(torchEnabled: Bool) throws {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            throw NSError(domain: "LowLightVisionCaptureManager", code: 1, userInfo: [NSLocalizedDescriptionKey: "No hay cámara trasera disponible"])
        }
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }

        if device.hasTorch {
            if torchEnabled {
                try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
            } else {
                device.torchMode = .off
            }
        }

        if device.isExposureModeSupported(.custom) {
            let durationSeconds = 1.0 / 80.0
            let targetDuration = CMTimeMakeWithSeconds(durationSeconds, preferredTimescale: 1_000_000_000)
            let clampedDuration = LowLightVisionCaptureManager.clampCMTime(targetDuration, min: device.activeFormat.minExposureDuration, max: device.activeFormat.maxExposureDuration)
            let clampedISO = max(device.activeFormat.minISO, min(Float(800.0), min(device.activeFormat.maxISO, 1600.0)))
            device.setExposureModeCustom(duration: clampedDuration, iso: clampedISO, completionHandler: nil)
        }
    }

    private func setTorchActive(_ enabled: Bool) throws {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else { return }
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        guard device.hasTorch else { return }
        if enabled {
            try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
        } else {
            device.torchMode = .off
        }
    }

    private func setTorchEnabledInternal(_ enabled: Bool, restoreUserPreference: Bool) {
        do {
            try setTorchActive(enabled)
            if restoreUserPreference {
                torchEnabled = enabled
            }
        } catch {
            // No bloquear la captura por fallo de linterna.
        }
    }

    private static func clampCMTime(_ value: CMTime, min minValue: CMTime, max maxValue: CMTime) -> CMTime {
        let valueSeconds = CMTimeGetSeconds(value)
        let minSeconds = CMTimeGetSeconds(minValue)
        let maxSeconds = CMTimeGetSeconds(maxValue)
        guard valueSeconds.isFinite, minSeconds.isFinite, maxSeconds.isFinite else {
            return value
        }
        let clamped = Swift.max(minSeconds, Swift.min(valueSeconds, maxSeconds))
        return CMTimeMakeWithSeconds(clamped, preferredTimescale: 1_000_000_000)
    }

    // MARK: - Thermal

    private func observeThermalStateIfNeeded() {
        guard thermalStateObserver == nil else { return }
        thermalStateObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                self.applyThermalPolicy(ProcessInfo.processInfo.thermalState)
            }
        }
    }

    private func applyThermalPolicy(_ state: ProcessInfo.ThermalState) {
        let isHot = (state == .serious || state == .critical)
        thermalWarning = isHot
        let maxWidth = isHot ? LowLightVisionCaptureManager.thermalMaxWidth : LowLightVisionCaptureManager.normalMaxWidth
        let interval = isHot ? LowLightVisionCaptureManager.thermalMinIntervalSeconds : LowLightVisionCaptureManager.normalMinIntervalSeconds
        gate.configure(isCapturing: isCapturing, maxWidth: maxWidth, minIntervalSeconds: interval)
        if isHot {
            statusMessage = "Temperatura alta: reduciendo resolución/frecuencia de captura"
        }
    }

    private func syncGate() {
        let state = ProcessInfo.processInfo.thermalState
        let isHot = (state == .serious || state == .critical)
        gate.configure(
            isCapturing: isCapturing,
            maxWidth: isHot ? LowLightVisionCaptureManager.thermalMaxWidth : LowLightVisionCaptureManager.normalMaxWidth,
            minIntervalSeconds: isHot ? LowLightVisionCaptureManager.thermalMinIntervalSeconds : LowLightVisionCaptureManager.normalMinIntervalSeconds
        )
    }

    // MARK: - Frame processing helpers

    private static func computeLuminanceRatio(pixelBuffer: CVPixelBuffer) -> Float {
        guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 1 else { return 0 }
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        guard let yBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0) else { return 0 }
        let width = CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
        let height = CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
        let bytesPerRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
        let yPlane = yBase.assumingMemoryBound(to: UInt8.self)

        var validCount = 0
        var totalCount = 0
        var y = 0
        while y < height {
            var x = 0
            let rowOffset = y * bytesPerRow
            while x < width {
                let value = yPlane[rowOffset + x]
                if value >= minLuminanceValue && value <= maxLuminanceValue {
                    validCount += 1
                }
                totalCount += 1
                x += luminanceSampleStep
            }
            y += luminanceSampleStep
        }

        guard totalCount > 0 else { return 0 }
        return Float(validCount) / Float(totalCount)
    }

    private static func extractFeaturePoints(frame: ARFrame, limit: Int) -> [Vec3Payload] {
        guard let rawPoints = frame.rawFeaturePoints?.points, !rawPoints.isEmpty else {
            return []
        }

        let maxCount = min(limit, rawPoints.count)
        guard maxCount > 0 else { return [] }

        var result: [Vec3Payload] = []
        result.reserveCapacity(maxCount)

        // Muestreo estratificado para cubrir el conjunto real de puntos.
        if rawPoints.count <= maxCount {
            for point in rawPoints {
                if point.x.isFinite && point.y.isFinite && point.z.isFinite {
                    result.append(Vec3Payload(x: point.x, y: point.y, z: point.z))
                }
            }
        } else {
            let step = Double(rawPoints.count) / Double(maxCount)
            var i = 0
            var cursor = 0.0
            while i < maxCount && result.count < maxCount {
                let idx = min(rawPoints.count - 1, Int(cursor))
                let point = rawPoints[idx]
                if point.x.isFinite && point.y.isFinite && point.z.isFinite {
                    result.append(Vec3Payload(x: point.x, y: point.y, z: point.z))
                }
                cursor += step
                i += 1
            }
            // Completar si hubo NaN/inf filtrados.
            if result.count < maxCount {
                var idx = 0
                while idx < rawPoints.count && result.count < maxCount {
                    let point = rawPoints[idx]
                    if point.x.isFinite && point.y.isFinite && point.z.isFinite {
                        let candidate = Vec3Payload(x: point.x, y: point.y, z: point.z)
                        if !result.contains(where: { $0.x == candidate.x && $0.y == candidate.y && $0.z == candidate.z }) {
                            result.append(candidate)
                        }
                    }
                    idx += 1
                }
            }
        }

        return result
    }

    private static func exportScale(bufferWidth: Int, bufferHeight: Int, maxWidth: Int) -> Float {
        let width = Float(bufferWidth)
        guard width > 0 else { return 1.0 }
        let target = Float(maxWidth)
        if width <= target { return 1.0 }
        return target / width
    }

    private static func makeJpegData(pixelBuffer: CVPixelBuffer, maxWidth: Int) -> Data? {
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        guard width > 0, height > 0 else { return nil }

        let scale = exportScale(bufferWidth: width, bufferHeight: height, maxWidth: maxWidth)
        var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        if abs(scale - 1.0) > 0.0001 {
            // Escalado proporcional (sin rotación) para respetar orientación nativa landscapeRight.
            ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: CGFloat(scale), y: CGFloat(scale)))
        }

        let outputRect = ciImage.extent.integral
        guard outputRect.width > 0, outputRect.height > 0 else { return nil }
        guard let cgImage = sharedCIContext.createCGImage(ciImage, from: outputRect) else { return nil }

        let uiImage = UIImage(cgImage: cgImage)
        return uiImage.jpegData(compressionQuality: jpegQuality)
    }

    private static func matrixArrayRowMajor(from transform: simd_float4x4) -> [Float] {
        // simd_float4x4 es column-major; exportamos row-major para el backend.
        return [
            transform.columns.0.x, transform.columns.1.x, transform.columns.2.x, transform.columns.3.x,
            transform.columns.0.y, transform.columns.1.y, transform.columns.2.y, transform.columns.3.y,
            transform.columns.0.z, transform.columns.1.z, transform.columns.2.z, transform.columns.3.z,
            transform.columns.0.w, transform.columns.1.w, transform.columns.2.w, transform.columns.3.w
        ]
    }

    nonisolated private func publishMetrics(validLuminanceRatio: Float, featurePointCount: Int, statusHint: String) {
        Task { @MainActor [weak self] in
            guard let self = self else { return }
            let now = ProcessInfo.processInfo.systemUptime
            if now - self.lastStatusMessageUpdateTimestamp < 0.5 {
                self.validLuminancePct = Int((validLuminanceRatio * 100.0).rounded())
                self.featurePointCount = featurePointCount
                return
            }
            self.lastStatusMessageUpdateTimestamp = now
            self.validLuminancePct = Int((validLuminanceRatio * 100.0).rounded())
            self.featurePointCount = featurePointCount
            self.statusMessage = statusHint
        }
    }
}
