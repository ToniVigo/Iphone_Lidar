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

/// Vista principal de escaneo
struct ScannerView: View {
    
    @EnvironmentObject var scannerManager: LidarScannerManager
    @EnvironmentObject var locationManager: LocationHeadingManager
    @EnvironmentObject var offlineStore: OfflineScanStore
    
    // Estado para hoja de guardado
    @State private var showingSaveSheet = false
    @State private var scanName = ""
    @State private var scanDescription = ""
    @State private var isSaving = false
    
    // Estado para errores
    @State private var showSaveAlert = false
    @State private var saveErrorMessage = ""
    
    var body: some View {
        ZStack {
            // Capa base: Vista AR
            ARViewContainer()
                .ignoresSafeArea()

            // Capa superior: HUD, estado y controles flotantes
            VStack(spacing: 12) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Vértices: \(scannerManager.vertexCount)")
                            .font(.caption.monospaced())
                        Text("Triángulos: \(scannerManager.triangleCount)")
                            .font(.caption.monospaced())
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 4) {
                        Text("GPS: \(locationManager.lastLocation != nil ? "✓" : "✗")")
                            .font(.caption)
                        Text("Rumbo: \(locationManager.headingDegrees.map { String(format: "%.1f°", $0) } ?? "---")")
                            .font(.caption.monospaced())
                    }
                }
                .padding()
                .background(.ultraThinMaterial)
                .cornerRadius(12)
                .padding(.horizontal)
                .padding(.top, 8)
                .foregroundStyle(.white)

                Spacer()

                Text(scannerManager.statusMessage)
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color.black.opacity(0.65))
                    .foregroundColor(.white)
                    .cornerRadius(12)

                HStack(spacing: 16) {
                    Button {
                        toggleScanning()
                    } label: {
                        Label(
                            scannerManager.isScanning ? "Pausar" : "Iniciar",
                            systemImage: scannerManager.isScanning ? "pause.circle.fill" : "play.circle.fill"
                        )
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!LidarScannerManager.isLidarSupported)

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
                    .disabled(scannerManager.vertexCount == 0)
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
                if !LidarScannerManager.isLidarSupported {
                    VStack {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.largeTitle)
                            .foregroundColor(.orange)
                        Text("Este dispositivo no tiene sensor LiDAR")
                            .font(.headline)
                            .multilineTextAlignment(.center)
                        Text("Puedes navegar a Biblioteca y Servidor, pero no se podrán crear nuevos escaneos.")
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
    
    // MARK: - Actions
    
    private func toggleScanning() {
        if scannerManager.isScanning {
            scannerManager.pauseScanning()
        } else {
            scannerManager.startScanning()
        }
    }
    
    private func resetScan() {
        scannerManager.resetScan()
        scanName = ""
        scanDescription = ""
    }
    
    private func saveScan() {
        guard scannerManager.vertexCount > 0 else { return }
        
        isSaving = true
        saveErrorMessage = ""
        
        Task { @MainActor in
            do {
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
            } catch {
                saveErrorMessage = error.localizedDescription
                showSaveAlert = true
                isSaving = false
            }
        }
    }
}