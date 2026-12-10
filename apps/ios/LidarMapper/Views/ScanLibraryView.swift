// ScanLibraryView.swift
// Vista de biblioteca de escaneos guardados
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import SwiftUI

struct ScanLibraryView: View {
    
    @EnvironmentObject var offlineStore: OfflineScanStore
    @EnvironmentObject var settingsStore: AppSettingsStore
    
    var body: some View {
        NavigationStack {
            VStack {
                // Barra superior con sincronización
                HStack {
                    Text("Escaneos guardados")
                        .font(.title2.weight(.semibold))
                    Spacer()
                    
                    if settingsStore.token != nil, !offlineStore.scans.filter({ $0.syncStatus == .pending || $0.syncStatus == .failed }).isEmpty {
                        Button {
                            Task { await syncPending() }
                        } label: {
                            Label("Sincronizar pendientes", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding()
                
                // Lista de escaneos
                List {
                    ForEach(offlineStore.scans) { record in
                        ScanRowView(record: record)
                    }
                    .onDelete(perform: deleteScan)
                }
                .listStyle(.plain)
                .refreshable {
                    offlineStore.loadAll()
                }
            }
            .navigationTitle("Biblioteca")
        }
    }
    
    // MARK: - Actions
    
    private func syncPending() async {
        guard let token = settingsStore.token else { return }
        
        await offlineStore.syncAllPending(
            baseURL: settingsStore.normalizedBaseURL,
            token: token
        )
    }
    
    private func deleteScan(at offsets: IndexSet) {
        for index in offsets {
            let record = offlineStore.scans[index]
            offlineStore.deleteScan(record)
        }
    }
}

// MARK: - Scan Row View

struct ScanRowView: View {
    let record: LocalScanRecord
    
    @EnvironmentObject var offlineStore: OfflineScanStore
    @EnvironmentObject var settingsStore: AppSettingsStore
    
    @State private var isUploading = false
    @State private var isRefreshingStatus = false
    
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                // Miniatura
                if let thumbnail = offlineStore.thumbnailImage(for: record) {
                    Image(uiImage: thumbnail)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 60, height: 60)
                        .cornerRadius(6)
                } else {
                    ZStack {
                        Color.gray.opacity(0.3)
                        Image(systemName: record.captureMode == .lowLightVision ? "flashlight.on.fill" : "cube")
                            .font(.title2)
                            .foregroundColor(.secondary)
                    }
                    .frame(width: 60, height: 60)
                    .cornerRadius(6)
                }
                
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        if record.captureMode == .lowLightVision {
                            Image(systemName: "flashlight.on.fill")
                                .font(.caption)
                                .foregroundColor(.orange)
                        }
                        Text(record.name)
                            .font(.headline)
                    }
                    
                    if record.captureMode == .lowLightVision {
                        Text("Baja Luz IA · \(record.visionFrameCount) fotogramas · Reconstrucción en servidor")
                            .font(.caption)
                            .foregroundColor(.secondary)
                        
                        if let status = record.remoteReconstructionStatus {
                            Text("Estado IA: \(status)\(statusProgressSuffix(status: status))")
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        
                        if record.remoteReconstructionStatus == "COMPLETED" {
                            Text("Mapa 3D e instancias disponibles en Visor Web")
                                .font(.caption)
                                .foregroundColor(.green)
                        }
                    } else {
                        Text("\(record.vertexCount) vértices, \(record.triangleCount) triángulos")
                            .font(.caption)
                            .foregroundColor(.secondary)
                        
                        Text(String(format: "%.1f × %.1f × %.1f m", record.bboxWidth, record.bboxHeight, record.bboxDepth))
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                    
                    Text(ByteCountFormatter.string(fromByteCount: Int64(record.fileSizeBytes), countStyle: .file))
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                
                Spacer()
                
                // Estado de sincronización
                StatusBadge(status: record.syncStatus, error: record.lastSyncError)
            }
            
            // Acciones
            HStack {
                if record.syncStatus == .synced || record.syncStatus == .failed || record.syncStatus == .pending {
                    Button {
                        uploadScan()
                    } label: {
                        Label("Subir", systemImage: "arrow.up")
                    }
                    .buttonStyle(.bordered)
                    .disabled(isUploading || settingsStore.token == nil)
                } else if record.syncStatus == .uploading {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle())
                }
                
                if record.captureMode == .lowLightVision,
                   record.remoteZoneId != nil,
                   settingsStore.token != nil {
                    Button {
                        refreshStatus()
                    } label: {
                        if isRefreshingStatus {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle())
                        } else {
                            Label("Actualizar estado IA", systemImage: "arrow.clockwise")
                        }
                    }
                    .buttonStyle(.bordered)
                    .disabled(isRefreshingStatus)
                }
                
                if record.captureMode != .lowLightVision {
                    ShareLink(item: offlineStore.glbFileURL(for: record)) {
                        Label("Compartir", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(.bordered)
                }
            }
        }
        .padding(.vertical, 4)
    }
    
    // MARK: - Actions
    
    private func uploadScan() {
        guard let token = settingsStore.token else { return }
        
        Task {
            isUploading = true
            await offlineStore.syncScan(
                record,
                baseURL: settingsStore.normalizedBaseURL,
                token: token
            )
            await MainActor.run {
                isUploading = false
            }
        }
    }
    
    private func refreshStatus() {
        guard let token = settingsStore.token else { return }
        
        Task {
            isRefreshingStatus = true
            await offlineStore.refreshReconstructionStatus(
                for: record,
                baseURL: settingsStore.normalizedBaseURL,
                token: token
            )
            await MainActor.run {
                isRefreshingStatus = false
            }
        }
    }
    
    private func statusProgressSuffix(status: String) -> String {
        guard let progress = record.remoteReconstructionProgress else { return "" }
        if status == "COMPLETED" || status == "FAILED" {
            return " · \(progress)%"
        }
        return " · \(progress)%"
    }
}

// MARK: - Status Badge

struct StatusBadge: View {
    let status: SyncStatus
    let error: String?
    
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: iconName)
                .font(.caption)
            Text(statusText)
                .font(.caption2.weight(.medium))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(badgeColor)
        .foregroundColor(badgeTextColor)
        .cornerRadius(12)
    }
    
    var iconName: String {
        switch status {
        case .pending: return "clock"
        case .uploading: return "arrow.up.and.down"
        case .synced: return "checkmark.circle"
        case .failed: return "xmark.circle"
        }
    }
    
    var statusText: String {
        switch status {
        case .pending: return "Pendiente"
        case .uploading: return "Subiendo"
        case .synced: return "Sincronizado"
        case .failed: return "Error"
        }
    }
    
    var badgeColor: Color {
        switch status {
        case .pending: return Color.blue.opacity(0.2)
        case .uploading: return Color.orange.opacity(0.2)
        case .synced: return Color.green.opacity(0.2)
        case .failed: return Color.red.opacity(0.2)
        }
    }
    
    var badgeTextColor: Color {
        switch status {
        case .pending: return .blue
        case .uploading: return .orange
        case .synced: return .green
        case .failed: return .red
        }
    }
}