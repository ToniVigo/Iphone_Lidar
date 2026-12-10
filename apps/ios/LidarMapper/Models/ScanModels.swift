// ScanModels.swift
// Modelos DTO y locales para LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation
import simd

// MARK: - Auth DTOs

/// Solicitud de login
struct LoginRequest: Codable {
    let email: String
    let password: String
}

/// Usuario autenticado
struct AuthUser: Codable, Equatable {
    let id: String
    let email: String
    let role: String
    let createdAt: String
}

/// Respuesta de login con token JWT
struct LoginResponse: Codable {
    let token: String
    let user: AuthUser
}

// MARK: - Health DTOs

/// Respuesta de health check del servidor
struct HealthResponse: Codable {
    let status: String
    let service: String
    let timestamp: String
}

// MARK: - Zone DTOs

/// Metadatos para creación de zona (UUID de zona remoto)
struct CreateZoneMetadataPayload: Codable {
    let name: String
    let description: String
    let latitude: Double?
    let longitude: Double?
    let altitude: Double?
    let headingDeg: Double?
    let horizontalAccuracyM: Double?
    let capturedAt: String?
    let captureSource: String?

    init(
        name: String,
        description: String,
        latitude: Double?,
        longitude: Double?,
        altitude: Double?,
        headingDeg: Double?,
        horizontalAccuracyM: Double?,
        capturedAt: String?,
        captureSource: String? = nil
    ) {
        self.name = name
        self.description = description
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
        self.headingDeg = headingDeg
        self.horizontalAccuracyM = horizontalAccuracyM
        self.capturedAt = capturedAt
        self.captureSource = captureSource
    }
}

/// Respuesta de zona subida (referencia remota)
struct UploadedZoneResponse: Codable, Sendable {
    let id: String
    let name: String
}

// MARK: - Capture / Reconstruction DTOs

enum CaptureMode: String, Codable, Equatable, Hashable, Sendable {
    case lidar = "LIDAR_IOS"
    case lowLightVision = "RGB_VIO_IOS"
}

struct CameraIntrinsicsPayload: Codable, Sendable {
    let fx: Float
    let fy: Float
    let cx: Float
    let cy: Float
}

struct Vec3Payload: Codable, Sendable {
    let x: Float
    let y: Float
    let z: Float
}

struct VisionKeyframePayload: Codable, Sendable {
    let index: Int
    let filename: String
    let timestamp: Double
    let width: Int
    let height: Int
    let intrinsics: CameraIntrinsicsPayload
    let cameraToWorld: [Float]
    let validLuminanceRatio: Float
    let featurePoints: [Vec3Payload]
}

struct VisionCaptureManifestPayload: Codable, Sendable {
    let schemaVersion: Int
    let voxelSizeM: Float
    let torchEnabled: Bool
    let keyframes: [VisionKeyframePayload]
}

struct ReconstructionJobDTO: Codable, Sendable {
    let id: String
    let zoneId: String
    let status: String
    let progressPct: Int
    let stage: String
    let detectedInstanceCount: Int
    let errorMessage: String?
}

struct ReconstructZoneResponse: Codable, Sendable {
    let zone: UploadedZoneResponse
    let job: ReconstructionJobDTO
}

struct ZoneReconstructionStatusResponse: Codable, Sendable {
    let zoneId: String
    let latestJob: ReconstructionJobDTO?
}

// MARK: - Geometry Models

/// BoundingBox 3D métrico - coordenadas Y-up
struct BoundingBox3DMetrics: Codable, Equatable {
    let min: [Float]
    let max: [Float]
    let size: [Float]  // width, height, depth

    var width: Float { size[0] }
    var height: Float { size[1] }
    var depth: Float { size[2] }
}

/// Malla 3D consolidada para exportación glTF
struct ConsolidatedMeshData {
    var positions: [SIMD3<Float>]
    var normals: [SIMD3<Float>]
    var colors: [SIMD4<Float>]
    var indices: [UInt32]

    var vertexCount: Int { positions.count }
    var triangleCount: Int { indices.count / 3 }

    var boundingBox: (min: SIMD3<Float>, max: SIMD3<Float>, size: SIMD3<Float>) {
        guard !positions.isEmpty else {
            return (min: .zero, max: .zero, size: .zero)
        }

        var minVec = positions[0]
        var maxVec = positions[0]

        for pos in positions {
            minVec = SIMD3<Float>(
                Swift.min(minVec.x, pos.x),
                Swift.min(minVec.y, pos.y),
                Swift.min(minVec.z, pos.z)
            )
            maxVec = SIMD3<Float>(
                Swift.max(maxVec.x, pos.x),
                Swift.max(maxVec.y, pos.y),
                Swift.max(maxVec.z, pos.z)
            )
        }

        let size = maxVec - minVec
        return (min: minVec, max: maxVec, size: size)
    }
}

// MARK: - Scan Models

/// Estado de sincronización de escaneo local
enum SyncStatus: String, Codable {
    case pending
    case uploading
    case synced
    case failed
}

/// Registro de escaneo local con persistencia
struct LocalScanRecord: Codable, Identifiable, Equatable {
    let id: UUID
    let name: String
    let description: String
    let capturedAt: Date
    let latitude: Double?
    let longitude: Double?
    let altitude: Double?
    let headingDeg: Double?
    let horizontalAccuracyM: Double?
    let vertexCount: Int
    let triangleCount: Int
    let bboxWidth: Float
    let bboxHeight: Float
    let bboxDepth: Float
    let fileSizeBytes: Int
    let glbFilename: String
    let thumbnailFilename: String?
    var syncStatus: SyncStatus
    var remoteZoneId: String?
    var lastSyncError: String?
    let captureMode: CaptureMode
    let visionFrameCount: Int
    var remoteReconstructionJobId: String?
    var remoteReconstructionStatus: String?
    var remoteReconstructionProgress: Int?

    enum CodingKeys: String, CodingKey {
        case id, name, description, capturedAt, latitude, longitude
        case altitude, headingDeg, horizontalAccuracyM, vertexCount
        case triangleCount, bboxWidth, bboxHeight, bboxDepth
        case fileSizeBytes, glbFilename, thumbnailFilename
        case syncStatus, remoteZoneId, lastSyncError
        case captureMode, visionFrameCount
        case remoteReconstructionJobId, remoteReconstructionStatus, remoteReconstructionProgress
    }

    init(
        id: UUID,
        name: String,
        description: String,
        capturedAt: Date,
        latitude: Double?,
        longitude: Double?,
        altitude: Double?,
        headingDeg: Double?,
        horizontalAccuracyM: Double?,
        vertexCount: Int,
        triangleCount: Int,
        bboxWidth: Float,
        bboxHeight: Float,
        bboxDepth: Float,
        fileSizeBytes: Int,
        glbFilename: String,
        thumbnailFilename: String?,
        syncStatus: SyncStatus,
        remoteZoneId: String?,
        lastSyncError: String?,
        captureMode: CaptureMode = .lidar,
        visionFrameCount: Int = 0,
        remoteReconstructionJobId: String? = nil,
        remoteReconstructionStatus: String? = nil,
        remoteReconstructionProgress: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.capturedAt = capturedAt
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
        self.headingDeg = headingDeg
        self.horizontalAccuracyM = horizontalAccuracyM
        self.vertexCount = vertexCount
        self.triangleCount = triangleCount
        self.bboxWidth = bboxWidth
        self.bboxHeight = bboxHeight
        self.bboxDepth = bboxDepth
        self.fileSizeBytes = fileSizeBytes
        self.glbFilename = glbFilename
        self.thumbnailFilename = thumbnailFilename
        self.syncStatus = syncStatus
        self.remoteZoneId = remoteZoneId
        self.lastSyncError = lastSyncError
        self.captureMode = captureMode
        self.visionFrameCount = visionFrameCount
        self.remoteReconstructionJobId = remoteReconstructionJobId
        self.remoteReconstructionStatus = remoteReconstructionStatus
        self.remoteReconstructionProgress = remoteReconstructionProgress
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        description = try container.decode(String.self, forKey: .description)
        capturedAt = try container.decode(Date.self, forKey: .capturedAt)
        latitude = try container.decodeIfPresent(Double.self, forKey: .latitude)
        longitude = try container.decodeIfPresent(Double.self, forKey: .longitude)
        altitude = try container.decodeIfPresent(Double.self, forKey: .altitude)
        headingDeg = try container.decodeIfPresent(Double.self, forKey: .headingDeg)
        horizontalAccuracyM = try container.decodeIfPresent(Double.self, forKey: .horizontalAccuracyM)
        vertexCount = try container.decode(Int.self, forKey: .vertexCount)
        triangleCount = try container.decode(Int.self, forKey: .triangleCount)
        bboxWidth = try container.decode(Float.self, forKey: .bboxWidth)
        bboxHeight = try container.decode(Float.self, forKey: .bboxHeight)
        bboxDepth = try container.decode(Float.self, forKey: .bboxDepth)
        fileSizeBytes = try container.decode(Int.self, forKey: .fileSizeBytes)
        glbFilename = try container.decode(String.self, forKey: .glbFilename)
        thumbnailFilename = try container.decodeIfPresent(String.self, forKey: .thumbnailFilename)
        syncStatus = try container.decode(SyncStatus.self, forKey: .syncStatus)
        remoteZoneId = try container.decodeIfPresent(String.self, forKey: .remoteZoneId)
        lastSyncError = try container.decodeIfPresent(String.self, forKey: .lastSyncError)
        captureMode = try container.decodeIfPresent(CaptureMode.self, forKey: .captureMode) ?? .lidar
        visionFrameCount = try container.decodeIfPresent(Int.self, forKey: .visionFrameCount) ?? 0
        remoteReconstructionJobId = try container.decodeIfPresent(String.self, forKey: .remoteReconstructionJobId)
        remoteReconstructionStatus = try container.decodeIfPresent(String.self, forKey: .remoteReconstructionStatus)
        remoteReconstructionProgress = try container.decodeIfPresent(Int.self, forKey: .remoteReconstructionProgress)
    }
}
