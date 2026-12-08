// GlbExporter.swift
// Exportador binario glTF 2.0 (.glb) para LidarMapper iOS
// Convención: coordenadas Y-up, 1 unidad = 1 metro

import Foundation
import simd

enum GlbExportError: Error, LocalizedError {
    case emptyMesh
    case invalidIndices

    var errorDescription: String? {
        switch self {
        case .emptyMesh:
            return "La malla está vacía: no hay vértices"
        case .invalidIndices:
            return "Índices inválidos: el número de índices no es múltiplo de 3"
        }
    }
}

enum GlbExporter {
    private static func appendLittleEndian(_ value: UInt32, to data: inout Data) {
        var le = value.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }

    private static func appendFloat32(_ value: Float, to data: inout Data) {
        var bits = value.bitPattern.littleEndian
        withUnsafeBytes(of: &bits) { data.append(contentsOf: $0) }
    }

    static func export(mesh: ConsolidatedMeshData) throws -> Data {
        guard !mesh.positions.isEmpty else {
            throw GlbExportError.emptyMesh
        }
        guard mesh.indices.count % 3 == 0 else {
            throw GlbExportError.invalidIndices
        }

        let binData = buildBinaryChunk(mesh: mesh)
        let jsonObject = buildJsonRoot(mesh: mesh, totalBinBytes: binData.count)
        let jsonData = try JSONSerialization.data(withJSONObject: jsonObject, options: [])

        let jsonPadding = (4 - (jsonData.count % 4)) % 4
        var paddedJson = jsonData
        if jsonPadding > 0 {
            paddedJson.append(Data(repeating: 0x20, count: jsonPadding))
        }

        let totalLength = 12 + 8 + paddedJson.count + 8 + binData.count
        var glb = Data(capacity: totalLength)

        // Cabecera GLB 2.0 (12 bytes): magic "glTF", version 2, length
        appendLittleEndian(0x46546C67, to: &glb)
        appendLittleEndian(2, to: &glb)
        appendLittleEndian(UInt32(totalLength), to: &glb)

        // Chunk JSON (0x4E4F534A)
        appendLittleEndian(UInt32(paddedJson.count), to: &glb)
        appendLittleEndian(0x4E4F534A, to: &glb)
        glb.append(paddedJson)

        // Chunk BIN (0x004E4942)
        appendLittleEndian(UInt32(binData.count), to: &glb)
        appendLittleEndian(0x004E4942, to: &glb)
        glb.append(binData)

        return glb
    }

    private static func buildJsonRoot(mesh: ConsolidatedMeshData, totalBinBytes: Int) -> [String: Any] {
        let bbox = mesh.boundingBox
        let vertexCount = mesh.positions.count

        // Cada elemento packed sin padding SIMD: VEC3=12B, VEC4=16B, SCALAR UInt32=4B
        let positionBytes = vertexCount * 12
        let normalBytes = mesh.normals.count * 12
        let colorBytes = mesh.colors.count * 16
        let indexBytes = mesh.indices.count * 4

        var bufferViews: [[String: Any]] = []
        var accessors: [[String: Any]] = []
        var attributes: [String: Int] = [:]
        var offset = 0

        // 0: POSITION
        bufferViews.append([
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": positionBytes,
            "target": 34962
        ])
        accessors.append([
            "bufferView": bufferViews.count - 1,
            "byteOffset": 0,
            "count": vertexCount,
            "componentType": 5126,
            "type": "VEC3",
            "min": [
                bbox.min.x.isFinite ? Double(bbox.min.x) : 0.0,
                bbox.min.y.isFinite ? Double(bbox.min.y) : 0.0,
                bbox.min.z.isFinite ? Double(bbox.min.z) : 0.0
            ],
            "max": [
                bbox.max.x.isFinite ? Double(bbox.max.x) : 0.0,
                bbox.max.y.isFinite ? Double(bbox.max.y) : 0.0,
                bbox.max.z.isFinite ? Double(bbox.max.z) : 0.0
            ]
        ])
        attributes["POSITION"] = accessors.count - 1
        offset += positionBytes

        // NORMAL (opcional si coincide en longitud)
        if mesh.normals.count == vertexCount && normalBytes > 0 {
            bufferViews.append([
                "buffer": 0,
                "byteOffset": offset,
                "byteLength": normalBytes,
                "target": 34962
            ])
            accessors.append([
                "bufferView": bufferViews.count - 1,
                "byteOffset": 0,
                "count": vertexCount,
                "componentType": 5126,
                "type": "VEC3"
            ])
            attributes["NORMAL"] = accessors.count - 1
            offset += normalBytes
        }

        // COLOR_0 (opcional si coincide en longitud)
        if mesh.colors.count == vertexCount && colorBytes > 0 {
            bufferViews.append([
                "buffer": 0,
                "byteOffset": offset,
                "byteLength": colorBytes,
                "target": 34962
            ])
            accessors.append([
                "bufferView": bufferViews.count - 1,
                "byteOffset": 0,
                "count": vertexCount,
                "componentType": 5126,
                "type": "VEC4"
            ])
            attributes["COLOR_0"] = accessors.count - 1
            offset += colorBytes
        }

        // INDICES
        bufferViews.append([
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": indexBytes,
            "target": 34963
        ])
        accessors.append([
            "bufferView": bufferViews.count - 1,
            "byteOffset": 0,
            "count": mesh.indices.count,
            "componentType": 5125,
            "type": "SCALAR"
        ])
        let indicesAccessorIndex = accessors.count - 1

        let primitive: [String: Any] = [
            "attributes": attributes,
            "indices": indicesAccessorIndex,
            "mode": 4
        ]

        return [
            "asset": [
                "version": "2.0",
                "generator": "LidarMapper-iOS"
            ],
            "scene": 0,
            "scenes": [["nodes": [0]]],
            "nodes": [["mesh": 0]],
            "meshes": [["primitives": [primitive]]],
            "buffers": [["byteLength": totalBinBytes]],
            "bufferViews": bufferViews,
            "accessors": accessors
        ]
    }

    private static func buildBinaryChunk(mesh: ConsolidatedMeshData) -> Data {
        let vertexCount = mesh.positions.count
        let estimatedCapacity = vertexCount * 12
            + mesh.normals.count * 12
            + mesh.colors.count * 16
            + mesh.indices.count * 4
        var data = Data(capacity: estimatedCapacity)

        for pos in mesh.positions {
            appendFloat32(pos.x, to: &data)
            appendFloat32(pos.y, to: &data)
            appendFloat32(pos.z, to: &data)
        }

        if mesh.normals.count == vertexCount {
            for norm in mesh.normals {
                appendFloat32(norm.x, to: &data)
                appendFloat32(norm.y, to: &data)
                appendFloat32(norm.z, to: &data)
            }
        }

        if mesh.colors.count == vertexCount {
            for color in mesh.colors {
                appendFloat32(color.x, to: &data)
                appendFloat32(color.y, to: &data)
                appendFloat32(color.z, to: &data)
                appendFloat32(color.w, to: &data)
            }
        }

        for index in mesh.indices {
            appendLittleEndian(index, to: &data)
        }

        let padding = (4 - (data.count % 4)) % 4
        if padding > 0 {
            data.append(Data(repeating: 0x00, count: padding))
        }

        return data
    }
}
