// OfflineScanStore.swift
// Almacenamiento offline de escaneos para LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation
import UIKit
import Combine
import CoreLocation

// MARK: - OfflineScanStore

@MainActor
final class OfflineScanStore: ObservableObject {
    
    // MARK: - Public Properties
    
    @Published private(set) var scans: [LocalScanRecord] = []
    @Published private(set) var isSyncingAll: Bool = false
    
    // MARK: - Private Properties
    
    private let rootURL: URL
    private let fileManager = FileManager.default
    
    // MARK: - Init
    
    init() {
        // Carpeta raíz en DocumentDirectory/OfflineScans
        let docsURL = fileManager.urls(for: .documentDirectory, in: .userDomainMask)[0]
        rootURL = docsURL.appendingPathComponent("OfflineScans", isDirectory: true)
        
        // Crear carpeta si no existe
        try? fileManager.createDirectory(at: rootURL, withIntermediateDirectories: true)
        
        // Cargar scans existentes
        loadAll()
    }
    
    // MARK: - Loading
    
    func loadAll() {
        // Leer todos los subdirectorios <uuid>/manifest.json
        var loadedScans: [LocalScanRecord] = []
        
        guard let subdirs = try? fileManager.contentsOfDirectory(at: rootURL, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
            scans = []
            return
        }
        
        let manifestDecoder = JSONDecoder()
        manifestDecoder.dateDecodingStrategy = .iso8601

        for subdir in subdirs where subdir.hasDirectoryPath {
            let manifestURL = subdir.appendingPathComponent("manifest.json")
            
            guard fileManager.fileExists(atPath: manifestURL.path) else { continue }
            
            do {
                let data = try Data(contentsOf: manifestURL)
                let record = try manifestDecoder.decode(LocalScanRecord.self, from: data)
                loadedScans.append(record)
            } catch {
                // Ignorar registros corruptos
                continue
            }
        }
        
        // Ordenar por capturedAt descendente (más recientes primero)
        loadedScans.sort { $0.capturedAt > $1.capturedAt }
        
        scans = loadedScans
    }
    
    // MARK: - Save Operations
    
    func saveNewScan(
        name: String,
        description: String,
        mesh: ConsolidatedMeshData,
        glbData: Data,
        thumbnailData: Data?,
        location: CLLocation?,
        headingDeg: Double?
    ) throws -> LocalScanRecord {
        // Generar UUID para el registro
        let recordID = UUID()
        
        // Calcular bounding box
        let bbox = mesh.boundingBox
        
        // Calcular fileSizeBytes (GLB + thumbnail si existe)
        var fileSize = glbData.count
        if let thumbData = thumbnailData {
            fileSize += thumbData.count
        }
        
        // Validar precisión del GPS y rumbo antes de persistir coordenadas
        let validHorizontal = (location?.horizontalAccuracy ?? -1) >= 0
        let validVertical = (location?.verticalAccuracy ?? -1) >= 0
        let validHeading = (headingDeg != nil && headingDeg! >= 0 && headingDeg! <= 360) ? headingDeg : nil

        let recordLatitude = validHorizontal ? location?.coordinate.latitude : nil
        let recordLongitude = validHorizontal ? location?.coordinate.longitude : nil
        let recordAltitude = validHorizontal && validVertical ? location?.altitude : nil
        let recordHorizontalAccuracy = validHorizontal ? location?.horizontalAccuracy : nil

        // Crear record
        let record = LocalScanRecord(
            id: recordID,
            name: name,
            description: description,
            capturedAt: Date(),
            latitude: recordLatitude,
            longitude: recordLongitude,
            altitude: recordAltitude,
            headingDeg: validHeading,
            horizontalAccuracyM: recordHorizontalAccuracy,
            vertexCount: mesh.vertexCount,
            triangleCount: mesh.triangleCount,
            bboxWidth: bbox.size.x,
            bboxHeight: bbox.size.y,
            bboxDepth: bbox.size.z,
            fileSizeBytes: fileSize,
            glbFilename: "scan.glb",
            thumbnailFilename: thumbnailData != nil ? "thumb.jpg" : nil,
            syncStatus: .pending,
            remoteZoneId: nil,
            lastSyncError: nil
        )
        
        // Crear directorio para el registro
        let scanDir = rootURL.appendingPathComponent(recordID.uuidString, isDirectory: true)
        try fileManager.createDirectory(at: scanDir, withIntermediateDirectories: true)
        
        // Guardar scan.glb
        let glbURL = scanDir.appendingPathComponent("scan.glb")
        try glbData.write(to: glbURL, options: .atomic)
        
        // Guardar thumbnail si existe
        if let thumbData = thumbnailData {
            let thumbURL = scanDir.appendingPathComponent("thumb.jpg")
            try thumbData.write(to: thumbURL, options: .atomic)
        }
        
        // Guardar manifest.json
        let manifestURL = scanDir.appendingPathComponent("manifest.json")
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = .sortedKeys
        let manifestData = try encoder.encode(record)
        try manifestData.write(to: manifestURL, options: .atomic)
        
        // Actualizar scans publicado
        scans.insert(record, at: 0)
        
        return record
    }

    func saveNewVisionCapture(
        name: String,
        description: String,
        manifest: VisionCaptureManifestPayload,
        frameFiles: [URL],
        thumbnailData: Data?,
        location: CLLocation?,
        headingDeg: Double?
    ) throws -> LocalScanRecord {
        let recordID = UUID()

        // Validar precisión del GPS y rumbo antes de persistir coordenadas
        let validHorizontal = (location?.horizontalAccuracy ?? -1) >= 0
        let validVertical = (location?.verticalAccuracy ?? -1) >= 0
        let validHeading = (headingDeg != nil && headingDeg! >= 0 && headingDeg! <= 360) ? headingDeg : nil

        let recordLatitude = validHorizontal ? location?.coordinate.latitude : nil
        let recordLongitude = validHorizontal ? location?.coordinate.longitude : nil
        let recordAltitude = validHorizontal && validVertical ? location?.altitude : nil
        let recordHorizontalAccuracy = validHorizontal ? location?.horizontalAccuracy : nil

        let scanDir = rootURL.appendingPathComponent(recordID.uuidString, isDirectory: true)
        let framesDir = scanDir.appendingPathComponent("frames", isDirectory: true)
        try fileManager.createDirectory(at: framesDir, withIntermediateDirectories: true)

        // Copiar frames
        var fileSize = 0
        for frameURL in frameFiles {
            let destinationURL = framesDir.appendingPathComponent(frameURL.lastPathComponent)
            if fileManager.fileExists(atPath: destinationURL.path) {
                try? fileManager.removeItem(at: destinationURL)
            }
            try fileManager.copyItem(at: frameURL, to: destinationURL)
            if let attrs = try? fileManager.attributesOfItem(atPath: destinationURL.path),
               let size = attrs[.size] as? NSNumber {
                fileSize += size.intValue
            }
        }

        // Guardar vision_manifest.json
        let visionManifestURL = scanDir.appendingPathComponent("vision_manifest.json")
        let manifestEncoder = JSONEncoder()
        manifestEncoder.outputFormatting = .sortedKeys
        let visionManifestData = try manifestEncoder.encode(manifest)
        try visionManifestData.write(to: visionManifestURL, options: .atomic)
        fileSize += visionManifestData.count

        // Guardar thumbnail opcional
        if let thumbnailData = thumbnailData {
            let thumbURL = scanDir.appendingPathComponent("thumb.jpg")
            try thumbnailData.write(to: thumbURL, options: .atomic)
            fileSize += thumbnailData.count
        }

        let record = LocalScanRecord(
            id: recordID,
            name: name,
            description: description,
            capturedAt: Date(),
            latitude: recordLatitude,
            longitude: recordLongitude,
            altitude: recordAltitude,
            headingDeg: validHeading,
            horizontalAccuracyM: recordHorizontalAccuracy,
            vertexCount: 0,
            triangleCount: 0,
            bboxWidth: 0,
            bboxHeight: 0,
            bboxDepth: 0,
            fileSizeBytes: fileSize,
            glbFilename: "",
            thumbnailFilename: thumbnailData != nil ? "thumb.jpg" : nil,
            syncStatus: .pending,
            remoteZoneId: nil,
            lastSyncError: nil,
            captureMode: .lowLightVision,
            visionFrameCount: frameFiles.count,
            remoteReconstructionJobId: nil,
            remoteReconstructionStatus: nil,
            remoteReconstructionProgress: nil
        )

        // Guardar manifest.json
        let manifestURL = scanDir.appendingPathComponent("manifest.json")
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = .sortedKeys
        let manifestData = try encoder.encode(record)
        try manifestData.write(to: manifestURL, options: .atomic)

        scans.insert(record, at: 0)

        return record
    }
    
    // MARK: - File Access
    
    func glbFileURL(for record: LocalScanRecord) -> URL {
        return rootURL
            .appendingPathComponent(record.id.uuidString)
            .appendingPathComponent("scan.glb")
    }
    
    func thumbnailImage(for record: LocalScanRecord) -> UIImage? {
        guard let thumbFilename = record.thumbnailFilename else { return nil }
        
        let thumbURL = rootURL
            .appendingPathComponent(record.id.uuidString)
            .appendingPathComponent(thumbFilename)
        
        guard fileManager.fileExists(atPath: thumbURL.path) else { return nil }
        
        return UIImage(contentsOfFile: thumbURL.path)
    }
    
    // MARK: - Delete
    
    func deleteScan(_ record: LocalScanRecord) {
        let scanDir = rootURL.appendingPathComponent(record.id.uuidString)
        
        // Eliminar del array
        scans.removeAll { $0.id == record.id }
        
        // Eliminar del disco
        try? fileManager.removeItem(at: scanDir)
    }
    
    // MARK: - Sync Operations
    
    func syncScan(_ record: LocalScanRecord, baseURL: String, token: String) async {
        guard let index = scans.firstIndex(where: { $0.id == record.id }) else { return }
        
        // Marcar como uploading
        var updatedRecord = record
        updatedRecord.syncStatus = .uploading
        scans[index] = updatedRecord
        try? saveManifest(record: updatedRecord)

        // Leer thumbnail opcional
        let thumbnailData: Data?
        if let thumbFilename = record.thumbnailFilename {
            let thumbURL = rootURL
                .appendingPathComponent(record.id.uuidString)
                .appendingPathComponent(thumbFilename)
            if fileManager.fileExists(atPath: thumbURL.path) {
                thumbnailData = try? Data(contentsOf: thumbURL)
            } else {
                thumbnailData = nil
            }
        } else {
            thumbnailData = nil
        }

        if record.captureMode == .lowLightVision {
            let scanDir = rootURL.appendingPathComponent(record.id.uuidString, isDirectory: true)
            let visionManifestURL = scanDir.appendingPathComponent("vision_manifest.json")
            let framesDir = scanDir.appendingPathComponent("frames", isDirectory: true)

            let visionManifestData: Data
            do {
                visionManifestData = try Data(contentsOf: visionManifestURL)
            } catch {
                if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                    var failedRecord = scans[currentIndex]
                    failedRecord.syncStatus = .failed
                    failedRecord.lastSyncError = error.localizedDescription
                    scans[currentIndex] = failedRecord
                    try? saveManifest(record: failedRecord)
                }
                return
            }

            let frameURLs: [URL]
            do {
                let files = try fileManager.contentsOfDirectory(at: framesDir, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
                frameURLs = files
                    .filter { $0.pathExtension.lowercased() == "jpg" }
                    .sorted { $0.lastPathComponent < $1.lastPathComponent }
            } catch {
                if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                    var failedRecord = scans[currentIndex]
                    failedRecord.syncStatus = .failed
                    failedRecord.lastSyncError = error.localizedDescription
                    scans[currentIndex] = failedRecord
                    try? saveManifest(record: failedRecord)
                }
                return
            }

            do {
                let response = try await ApiClient.uploadVisionCaptureMultipart(
                    baseURL: baseURL,
                    token: token,
                    record: record,
                    visionManifestData: visionManifestData,
                    frameURLs: frameURLs,
                    thumbnailData: thumbnailData
                )

                if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                    var successRecord = scans[currentIndex]
                    successRecord.syncStatus = .synced
                    successRecord.remoteZoneId = response.zone.id
                    successRecord.remoteReconstructionJobId = response.job.id
                    successRecord.remoteReconstructionStatus = response.job.status
                    successRecord.remoteReconstructionProgress = response.job.progressPct
                    successRecord.lastSyncError = nil
                    scans[currentIndex] = successRecord
                    try? saveManifest(record: successRecord)
                }
            } catch {
                if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                    var failedRecord = scans[currentIndex]
                    failedRecord.syncStatus = .failed
                    failedRecord.lastSyncError = error.localizedDescription
                    scans[currentIndex] = failedRecord
                    try? saveManifest(record: failedRecord)
                }
            }
            return
        }
        
        // Leer archivos
        let glbData: Data
        let glbURL = glbFileURL(for: record)
        
        do {
            glbData = try Data(contentsOf: glbURL)
        } catch {
            var failedRecord = record
            failedRecord.syncStatus = .failed
            failedRecord.lastSyncError = error.localizedDescription
            if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                scans[currentIndex] = failedRecord
                try? saveManifest(record: failedRecord)
            }
            return
        }
        
        // Llamar a la API
        do {
            let response = try await ApiClient.uploadScanMultipart(
                baseURL: baseURL,
                token: token,
                record: record,
                glbData: glbData,
                thumbnailData: thumbnailData
            )
            
            // Éxito: actualizar registro re-buscando el índice tras await
            if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                var successRecord = scans[currentIndex]
                successRecord.syncStatus = .synced
                successRecord.remoteZoneId = response.id
                successRecord.lastSyncError = nil
                scans[currentIndex] = successRecord
                try? saveManifest(record: successRecord)
            }
            
        } catch {
            // Fallo: actualizar registro re-buscando el índice tras await
            if let currentIndex = scans.firstIndex(where: { $0.id == record.id }) {
                var failedRecord = scans[currentIndex]
                failedRecord.syncStatus = .failed
                failedRecord.lastSyncError = error.localizedDescription
                scans[currentIndex] = failedRecord
                try? saveManifest(record: failedRecord)
            }
        }
    }
    
    func syncAllPending(baseURL: String, token: String) async {
        guard !isSyncingAll else { return }
        
        isSyncingAll = true
        defer { isSyncingAll = false }
        
        // Filtrar registros con estado pending o failed
        let pendingIDs = scans.filter { $0.syncStatus == .pending || $0.syncStatus == .failed }
            .map { $0.id }
        
        // Sincronizar en orden
        for recordID in pendingIDs {
            guard let record = scans.first(where: { $0.id == recordID }) else { continue }
            await syncScan(record, baseURL: baseURL, token: token)
        }
    }

    func refreshReconstructionStatus(for record: LocalScanRecord, baseURL: String, token: String) async {
        guard let remoteZoneId = record.remoteZoneId else { return }

        do {
            let status = try await ApiClient.fetchZoneReconstructionStatus(
                baseURL: baseURL,
                token: token,
                zoneId: remoteZoneId
            )

            guard let currentIndex = scans.firstIndex(where: { $0.id == record.id }) else { return }
            var updatedRecord = scans[currentIndex]
            if let latestJob = status.latestJob {
                updatedRecord.remoteReconstructionJobId = latestJob.id
                updatedRecord.remoteReconstructionStatus = latestJob.status
                updatedRecord.remoteReconstructionProgress = latestJob.progressPct
            } else {
                updatedRecord.remoteReconstructionJobId = nil
                updatedRecord.remoteReconstructionStatus = nil
                updatedRecord.remoteReconstructionProgress = nil
            }
            scans[currentIndex] = updatedRecord
            try? saveManifest(record: updatedRecord)
        } catch {
            // No bloquear UI por un fallo de polling; se reintentará en la siguiente consulta.
        }
    }
    
    // MARK: - Private Helpers
    
    private func saveManifest(record: LocalScanRecord) throws {
        let manifestURL = rootURL
            .appendingPathComponent(record.id.uuidString)
            .appendingPathComponent("manifest.json")
        
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = .sortedKeys
        let manifestData = try encoder.encode(record)
        try manifestData.write(to: manifestURL, options: .atomic)
    }
}