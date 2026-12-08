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
}

/// Respuesta de zona subida (referencia remota)
struct UploadedZoneResponse: Codable {
    let id: String
    let name: String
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
    
    // CodingKeys para manejo de Date como ISO8601
    enum CodingKeys: String, CodingKey {
        case id, name, description, capturedAt, latitude, longitude
        case altitude, headingDeg, horizontalAccuracyM, vertexCount
        case triangleCount, bboxWidth, bboxHeight, bboxDepth
        case fileSizeBytes, glbFilename, thumbnailFilename
        case syncStatus, remoteZoneId, lastSyncError
    }
}