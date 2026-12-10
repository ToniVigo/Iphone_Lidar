// ScannerView.swift
// Vista principal de escaneo LiDAR con ARKit
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import SwiftUI
import RealityKit
import ARKit

/// Contenedor UIViewRepresentable para ARView
struct ARViewContainer: UIViewRepresentable {
    
    @EnvironmentObject var scannerManager: LidarScannerManager
    
    func makeUIView(context: Context) -> ARView {
        let arView = ARView(frame: .zero)
        scannerManager.attach(arView: arView)
        return arView
    }
    
    func updateUIView(_ uiView: ARView, context: Context) {
        // No se necesita actualización dinámica
    }
}

/// Contenedor UIViewRepresentable para ARView (modo baja luz / RGB+VIO)
struct VisionARViewContainer: UIViewRepresentable {
    
    @EnvironmentObject var visionCaptureManager: LowLightVisionCaptureManager
    
    func makeUIView(context: Context) -> ARView {
        let arView = ARView(frame: .zero)
        visionCaptureManager.attach(arView: arView)
        return arView
    }
    
    func updateUIView(_ uiView: ARView, context: Context) {
        // No se necesita actualización dinámica
    }
}

/// Vista principal de escaneo
struct ScannerView: View {
    
    @EnvironmentObject var scannerManager: LidarScannerManager
    @EnvironmentObject var locationManager: LocationHeadingManager
    @EnvironmentObject var offlineStore: OfflineScanStore
    @EnvironmentObject var visionCaptureManager: LowLightVisionCaptureManager
    
    // Estado para hoja de guardado
    @State private var showingSaveSheet = false
    @State private var scanName = ""
    @State private var scanDescription = ""
    @State private var isSaving = false
    @State private var captureMode: CaptureMode = .lidar
    @State private var didSelectInitialMode: Bool = false
    
    // Estado para errores
    @State private var showSaveAlert = false
    @State private var saveErrorMessage = ""
    
    var body: some View {
        ZStack {
            // Capa base: Vista AR
            if captureMode == .lidar {
                ARViewContainer()
                    .ignoresSafeArea()
            } else {
                VisionARViewContainer()
                    .ignoresSafeArea()
            }

            // Capa superior: HUD, estado y controles flotantes
            VStack(spacing: 12) {
                Picker("Modo de captura", selection: $captureMode) {
                    Text("LiDAR Local").tag(CaptureMode.lidar)
                    Text("Baja Luz IA").tag(CaptureMode.lowLightVision)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.top, 8)

                HStack {
                    if captureMode == .lidar {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Vértices: \(scannerManager.vertexCount)")
                                .font(.caption.monospaced())
                            Text("Triángulos: \(scannerManager.triangleCount)")
                                .font(.caption.monospaced())
                        }
                    } else {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Fotogramas: \(visionCaptureManager.keyframeCount)")
                                .font(.caption.monospaced())
                            Text("Luz válida: \(visionCaptureManager.validLuminancePct)%")
                                .font(.caption.monospaced())
                            Text("Puntos VIO: \(visionCaptureManager.featurePointCount)")
                                .font(.caption.monospaced())
                        }
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 4) {
                        Text("GPS: \(locationManager.lastLocation != nil ? "✓" : "✗")")
                            .font(.caption)
                        Text("Rumbo: \(locationManager.headingDegrees.map { String(format: "%.1f°", $0) } ?? "---")")
                            .font(.caption.monospaced())
                        if captureMode == .lowLightVision && visionCaptureManager.thermalWarning {
                            Text("Aviso térmico")
                                .font(.caption2.weight(.semibold))
                                .foregroundColor(.orange)
                        }
                    }
                }
                .padding()
                .background(.ultraThinMaterial)
                .cornerRadius(12)
                .padding(.horizontal)
                .foregroundStyle(.white)

                if captureMode == .lowLightVision && visionCaptureManager.isInsufficientFeatures {
                    Text("Poca textura/luz: mueve el foco más despacio")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(.orange)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.black.opacity(0.65))
                        .cornerRadius(10)
                }

                Spacer()

                Text(captureMode == .lidar ? scannerManager.statusMessage : visionCaptureManager.statusMessage)
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color.black.opacity(0.65))
                    .foregroundColor(.white)
                    .cornerRadius(12)

                HStack(spacing: 12) {
                    if captureMode == .lowLightVision {
                        Button {
                            visionCaptureManager.toggleTorch()
                        } label: {
                            Label(
                                visionCaptureManager.torchEnabled ? "Linterna" : "Linterna",
                                systemImage: visionCaptureManager.torchEnabled ? "flashlight.on.fill" : "flashlight.off.fill"
                            )
                        }
                        .buttonStyle(.bordered)
                        .tint(visionCaptureManager.torchEnabled ? .yellow : .white)
                    }

                    Button {
                        toggleScanning()
                    } label: {
                        Label(
                            isCurrentModeScanning ? "Pausar" : "Iniciar",
                            systemImage: isCurrentModeScanning ? "pause.circle.fill" : "play.circle.fill"
                        )
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(captureMode == .lidar && !LidarScannerManager.isLidarSupported)

                    Button {
                        resetScan()
                    } label: {
                        Label("Reiniciar", systemImage: "arrow.clockwise.circle.fill")
                    }
                    .buttonStyle(.bordered)
                    .tint(.white)

                    Button {
                        showingSaveSheet = true
                    } label: {
                        Label("Guardar", systemImage: "square.and.arrow.down.fill")
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.green)
                    .disabled(!canSaveCurrentCapture)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(.ultraThinMaterial)
                .cornerRadius(16)
                .padding(.bottom, 12)
            }
        }
        .overlay(
            // BANNER si LiDAR no soportado
            Group {
                if captureMode == .lidar && !LidarScannerManager.isLidarSupported {
                    VStack {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.largeTitle)
                            .foregroundColor(.orange)
                        Text("Este dispositivo no tiene sensor LiDAR")
                            .font(.headline)
                            .multilineTextAlignment(.center)
                        Text("Usa el modo \"Baja Luz IA\" para capturar sin LiDAR, o navega a Biblioteca y Servidor.")
                            .font(.subheadline)
                            .multilineTextAlignment(.center)
                            .foregroundColor(.secondary)
                            .padding()
                    }
                    .padding()
                    .background(.ultraThinMaterial)
                    .cornerRadius(16)
                    .padding()
                }
            }
        )
        .onAppear {
            if !didSelectInitialMode {
                didSelectInitialMode = true
                if !LidarScannerManager.isLidarSupported {
                    captureMode = .lowLightVision
                }
            }
        }
        .onChange(of: captureMode) { nextMode in
            if nextMode == .lidar {
                visionCaptureManager.pauseCapture()
            } else {
                scannerManager.pauseScanning()
            }
        }
        .sheet(isPresented: $showingSaveSheet) {
            NavigationStack {
                VStack(spacing: 16) {
                    TextField("Nombre del escaneo", text: $scanName)
                        .textFieldStyle(.roundedBorder)
                    
                    TextField("Descripción", text: $scanDescription)
                        .textFieldStyle(.roundedBorder)
                    
                    Button {
                        saveScan()
                    } label: {
                        if isSaving {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle())
                        } else {
                            Text("Guardar GLB")
                                .fontWeight(.semibold)
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(scanName.isEmpty || isSaving)
                }
                .padding()
                .navigationTitle("Guardar escaneo")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") {
                            showingSaveSheet = false
                        }
                    }
                }
            }
        }
        .alert("Error al guardar", isPresented: $showSaveAlert) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(saveErrorMessage)
        }
    }
    
    // MARK: - Computed
    
    private var isCurrentModeScanning: Bool {
        if captureMode == .lidar {
            return scannerManager.isScanning
        }
        return visionCaptureManager.isCapturing
    }
    
    private var canSaveCurrentCapture: Bool {
        if captureMode == .lidar {
            return scannerManager.vertexCount > 0
        }
        return !visionCaptureManager.isCapturing && visionCaptureManager.keyframeCount >= 1
    }
    
    // MARK: - Actions
    
    private func toggleScanning() {
        if captureMode == .lidar {
            if scannerManager.isScanning {
                scannerManager.pauseScanning()
            } else {
                scannerManager.startScanning()
            }
        } else {
            if visionCaptureManager.isCapturing {
                visionCaptureManager.pauseCapture()
            } else {
                visionCaptureManager.startCapture()
            }
        }
    }
    
    private func resetScan() {
        if captureMode == .lidar {
            scannerManager.resetScan()
        } else {
            visionCaptureManager.resetCapture()
        }
        scanName = ""
        scanDescription = ""
    }
    
    private func saveScan() {
        isSaving = true
        saveErrorMessage = ""
        
        Task { @MainActor in
            do {
                if captureMode == .lowLightVision {
                    // 1. Pausar captura
                    visionCaptureManager.pauseCapture()
                    
                    // 2. Construir paquete de captura
                    guard let package = visionCaptureManager.buildCapturePackage() else {
                        saveErrorMessage = "No hay fotogramas suficientes para guardar la captura."
                        showSaveAlert = true
                        isSaving = false
                        return
                    }
                    
                    // 3. Guardar en offline store
                    let record = try offlineStore.saveNewVisionCapture(
                        name: scanName,
                        description: scanDescription,
                        manifest: package.manifest,
                        frameFiles: package.frameFiles,
                        thumbnailData: package.thumbnailData,
                        location: locationManager.lastLocation,
                        headingDeg: locationManager.headingDegrees
                    )
                    
                    print("Captura baja luz guardada: \(record.name)")
                    
                    // 4. Reiniciar captura y cerrar hoja
                    visionCaptureManager.resetCapture()
                    showingSaveSheet = false
                    scanName = ""
                    scanDescription = ""
                    isSaving = false
                } else {
                    guard scannerManager.vertexCount > 0 else {
                        isSaving = false
                        return
                    }
                    
                    // 1. Pausar escáner
                    scannerManager.pauseScanning()
                    
                    // 2. Capturar miniatura (async)
                    let jpegData = await scannerManager.captureSnapshotJpegData()
                    
                    // 3. Construir malla consolidada
                    let mesh = scannerManager.buildConsolidatedMesh()
                    
                    // 4. Serializar a GLB
                    let glbData = try GlbExporter.export(mesh: mesh)
                    
                    // 5. Guardar en offline store (en @MainActor)
                    let record = try offlineStore.saveNewScan(
                        name: scanName,
                        description: scanDescription,
                        mesh: mesh,
                        glbData: glbData,
                        thumbnailData: jpegData,
                        location: locationManager.lastLocation,
                        headingDeg: locationManager.headingDegrees
                    )
                    
                    print("Scan guardado: \(record.name)")
                    
                    // Limpiar estado sin auto-iniciar para que el usuario revise si desea continuar
                    scannerManager.resetScan()
                    showingSaveSheet = false
                    scanName = ""
                    scanDescription = ""
                    isSaving = false
                }
            } catch {
                saveErrorMessage = error.localizedDescription
                showSaveAlert = true
                isSaving = false
            }
        }
    }
}