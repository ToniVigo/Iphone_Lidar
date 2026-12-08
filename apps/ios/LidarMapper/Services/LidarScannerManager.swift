// LidarScannerManager.swift
// Gestor de escáner LiDAR para LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation
import ARKit
import RealityKit
import CoreVideo
import UIKit
import simd
import Combine

struct AnchorSlice {
    var positions: [SIMD3<Float>] = []
    var normals: [SIMD3<Float>] = []
    var colors: [SIMD4<Float>] = []
    var indices: [UInt32] = []
}

@MainActor
final class LidarScannerManager: NSObject, ObservableObject, ARSessionDelegate {
    static var isLidarSupported: Bool {
        ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
    }

    @Published private(set) var isScanning: Bool = false
    @Published private(set) var vertexCount: Int = 0
    @Published private(set) var triangleCount: Int = 0
    @Published private(set) var anchorCount: Int = 0
    @Published private(set) var statusMessage: String = "Listo para escanear"

    weak var arView: ARView?
    private var slices: [UUID: AnchorSlice] = [:]
    private var currentConfig: ARWorldTrackingConfiguration?

    func attach(arView: ARView) {
        self.arView = arView
        arView.session.delegate = self
    }

    func startScanning() {
        guard let arView = arView else {
            statusMessage = "Error: ARView no asignado"
            return
        }
        guard Self.isLidarSupported else {
            statusMessage = "Este dispositivo no dispone de escáner LiDAR"
            return
        }

        let config = ARWorldTrackingConfiguration()
        config.worldAlignment = .gravityAndHeading
        config.sceneReconstruction = ARWorldTrackingConfiguration.supportsSceneReconstruction(.meshWithClassification)
            ? .meshWithClassification
            : .mesh
        config.planeDetection = [.horizontal, .vertical]

        currentConfig = config
        arView.debugOptions.insert(.showSceneUnderstanding)
        arView.session.run(config, options: [])

        isScanning = true
        statusMessage = "Escaneando..."
    }

    func pauseScanning() {
        arView?.session.pause()
        isScanning = false
        statusMessage = "Escaneo pausado"
    }

    func resetScan() {
        slices.removeAll()
        vertexCount = 0
        triangleCount = 0
        anchorCount = 0

        if isScanning, let config = currentConfig {
            arView?.session.run(config, options: [.resetTracking, .removeExistingAnchors])
        }
        statusMessage = isScanning ? "Escaneando..." : "Listo para escanear"
    }

    func buildConsolidatedMesh() -> ConsolidatedMeshData {
        var allPositions: [SIMD3<Float>] = []
        var allNormals: [SIMD3<Float>] = []
        var allColors: [SIMD4<Float>] = []
        var allIndices: [UInt32] = []

        var vertexOffset: UInt32 = 0

        for (_, slice) in slices {
            allPositions.append(contentsOf: slice.positions)
            allNormals.append(contentsOf: slice.normals)
            allColors.append(contentsOf: slice.colors)
            for index in slice.indices {
                allIndices.append(index + vertexOffset)
            }
            vertexOffset += UInt32(slice.positions.count)
        }

        return ConsolidatedMeshData(
            positions: allPositions,
            normals: allNormals,
            colors: allColors,
            indices: allIndices
        )
    }

    func captureSnapshotJpegData() async -> Data? {
        guard let arView = arView else { return nil }
        return await withCheckedContinuation { continuation in
            arView.snapshot(saveToHDR: false) { image in
                guard let image = image,
                      let jpegData = image.jpegData(compressionQuality: 0.78) else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: jpegData)
            }
        }
    }

    // MARK: - ARSessionDelegate

    nonisolated func session(_ session: ARSession, didAdd anchors: [ARAnchor]) {
        let meshAnchors = anchors.compactMap { $0 as? ARMeshAnchor }
        guard !meshAnchors.isEmpty else { return }
        Task { @MainActor in
            let frame = self.arView?.session.currentFrame
            for meshAnchor in meshAnchors {
                self.upsertMeshAnchor(meshAnchor, frame: frame)
            }
            self.anchorCount = self.slices.count
            self.updateCounters()
        }
    }

    nonisolated func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) {
        let meshAnchors = anchors.compactMap { $0 as? ARMeshAnchor }
        guard !meshAnchors.isEmpty else { return }
        Task { @MainActor in
            let frame = self.arView?.session.currentFrame
            for meshAnchor in meshAnchors {
                self.upsertMeshAnchor(meshAnchor, frame: frame)
            }
            self.anchorCount = self.slices.count
            self.updateCounters()
        }
    }

    nonisolated func session(_ session: ARSession, didRemove anchors: [ARAnchor]) {
        let ids = anchors.compactMap { ($0 as? ARMeshAnchor)?.identifier }
        guard !ids.isEmpty else { return }
        Task { @MainActor in
            for id in ids {
                self.slices.removeValue(forKey: id)
            }
            self.anchorCount = self.slices.count
            self.updateCounters()
        }
    }

    // MARK: - Mesh Extraction

    private func upsertMeshAnchor(_ meshAnchor: ARMeshAnchor, frame: ARFrame?) {
        let geometry = meshAnchor.geometry
        let transform = meshAnchor.transform

        let vertices = geometry.vertices
        let normals = geometry.normals
        let faces = geometry.faces

        var slice = AnchorSlice()
        slice.positions.reserveCapacity(vertices.count)
        slice.normals.reserveCapacity(normals.count)

        let vPtr = vertices.buffer.contents()
        for i in 0..<vertices.count {
            let elemPtr = vPtr.advanced(by: vertices.offset + i * vertices.stride)
            let floats = elemPtr.assumingMemoryBound(to: Float.self)
            let vx = floats[0].isFinite ? floats[0] : 0
            let vy = floats[1].isFinite ? floats[1] : 0
            let vz = floats[2].isFinite ? floats[2] : 0
            let local = SIMD3<Float>(vx, vy, vz)
            let world = transform * SIMD4<Float>(local.x, local.y, local.z, 1.0)
            slice.positions.append(SIMD3<Float>(world.x, world.y, world.z))
        }

        let rotScale = simd_float3x3(
            SIMD3<Float>(transform.columns.0.x, transform.columns.0.y, transform.columns.0.z),
            SIMD3<Float>(transform.columns.1.x, transform.columns.1.y, transform.columns.1.z),
            SIMD3<Float>(transform.columns.2.x, transform.columns.2.y, transform.columns.2.z)
        )
        let normalMatrix = simd_transpose(simd_inverse(rotScale))
        let nPtr = normals.buffer.contents()
        for i in 0..<normals.count {
            let elemPtr = nPtr.advanced(by: normals.offset + i * normals.stride)
            let floats = elemPtr.assumingMemoryBound(to: Float.self)
            let nx = floats[0].isFinite ? floats[0] : 0
            let ny = floats[1].isFinite ? floats[1] : 0
            let nz = floats[2].isFinite ? floats[2] : 0
            let localN = SIMD3<Float>(nx, ny, nz)
            let transformed = normalMatrix * localN
            if simd_length_squared(transformed) > 1e-12 {
                slice.normals.append(simd_normalize(transformed))
            } else {
                slice.normals.append(SIMD3<Float>(0, 1, 0))
            }
        }

        let totalIndices = faces.count * faces.indexCountPerPrimitive
        slice.indices.reserveCapacity(totalIndices)
        let fPtr = faces.buffer.contents()
        if faces.bytesPerIndex == 4 {
            let typed = fPtr.assumingMemoryBound(to: UInt32.self)
            for i in 0..<totalIndices {
                slice.indices.append(typed[i])
            }
        } else if faces.bytesPerIndex == 2 {
            let typed = fPtr.assumingMemoryBound(to: UInt16.self)
            for i in 0..<totalIndices {
                slice.indices.append(UInt32(typed[i]))
            }
        }

        if let frame = frame {
            slice.colors = sampleColorsFromFrame(frame: frame, positions: slice.positions)
        } else {
            slice.colors = Array(repeating: SIMD4<Float>(0.78, 0.80, 0.84, 1.0), count: slice.positions.count)
        }

        slices[meshAnchor.identifier] = slice
    }

    private func updateCounters() {
        var totalVertices = 0
        var totalTriangles = 0
        for (_, slice) in slices {
            totalVertices += slice.positions.count
            totalTriangles += slice.indices.count / 3
        }
        vertexCount = totalVertices
        triangleCount = totalTriangles
    }

    private func sampleColorsFromFrame(frame: ARFrame, positions: [SIMD3<Float>]) -> [SIMD4<Float>] {
        let neutralColor = SIMD4<Float>(0.78, 0.80, 0.84, 1.0)
        let pixelBuffer = frame.capturedImage
        guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 2 else {
            return Array(repeating: neutralColor, count: positions.count)
        }

        let bufWidth = CVPixelBufferGetWidth(pixelBuffer)
        let bufHeight = CVPixelBufferGetHeight(pixelBuffer)
        guard bufWidth > 0, bufHeight > 0 else {
            return Array(repeating: neutralColor, count: positions.count)
        }

        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        guard let yBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0),
              let cbCrBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 1) else {
            return Array(repeating: neutralColor, count: positions.count)
        }

        let yBytesPerRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
        let cbCrBytesPerRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 1)
        let yPlane = yBase.assumingMemoryBound(to: UInt8.self)
        let cbCrPlane = cbCrBase.assumingMemoryBound(to: UInt8.self)

        // Proyección sobre dimensiones nativas landscapeRight del capturedImage (1:1 en píxeles)
        let imageSize = CGSize(width: bufWidth, height: bufHeight)
        let camera = frame.camera

        var colors: [SIMD4<Float>] = []
        colors.reserveCapacity(positions.count)

        for worldPos in positions {
            let viewPos = camera.viewMatrix(for: .landscapeRight) * SIMD4<Float>(worldPos.x, worldPos.y, worldPos.z, 1.0)
            guard viewPos.z < -0.05 else {
                colors.append(neutralColor)
                continue
            }

            let projected = camera.projectPoint(worldPos, orientation: .landscapeRight, viewportSize: imageSize)
            let px = Int(projected.x)
            let py = Int(projected.y)

            if px >= 0 && px < bufWidth && py >= 0 && py < bufHeight {
                let yVal = Float(yPlane[py * yBytesPerRow + px]) / 255.0
                let uvIdx = (py / 2) * cbCrBytesPerRow + (px / 2) * 2
                let cb = Float(cbCrPlane[uvIdx]) / 255.0 - 0.5
                let cr = Float(cbCrPlane[uvIdx + 1]) / 255.0 - 0.5

                let r = max(0.0, min(1.0, yVal + 1.402 * cr))
                let g = max(0.0, min(1.0, yVal - 0.344136 * cb - 0.714136 * cr))
                let b = max(0.0, min(1.0, yVal + 1.772 * cb))
                colors.append(SIMD4<Float>(r, g, b, 1.0))
            } else {
                colors.append(neutralColor)
            }
        }

        return colors
    }
}
