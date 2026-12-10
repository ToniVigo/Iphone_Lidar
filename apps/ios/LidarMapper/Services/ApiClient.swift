// ApiClient.swift
// Cliente HTTP asincrónico para LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation

// MARK: - ApiClient Errors

enum ApiClientError: Error, LocalizedError {
    case invalidURL
    case httpError(statusCode: Int, message: String)
    case decodingError
    
    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "URL inválida"
        case .httpError(let statusCode, let message):
            return "Error HTTP \(statusCode): \(message)"
        case .decodingError:
            return "Error al decodificar respuesta"
        }
    }
}

// MARK: - ApiClient

enum ApiClient {
    
    // MARK: - Health Check
    
    static func checkHealth(baseURL: String) async throws -> HealthResponse {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/health"

        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }

        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url))
        
        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }
        
        guard 200..<300 ~= httpResponse.statusCode else {
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: "Health check fallido")
        }
        
        do {
            let healthResponse = try JSONDecoder().decode(HealthResponse.self, from: data)
            return healthResponse
        } catch {
            throw ApiClientError.decodingError
        }
    }
    
    // MARK: - Login
    
    static func login(baseURL: String, email: String, password: String) async throws -> LoginResponse {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/auth/login"
        
        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }
        
        let requestObject = LoginRequest(email: email, password: password)
        let requestData = try JSONEncoder().encode(requestObject)
        
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = requestData
        
        let (data, response) = try await URLSession.shared.data(for: request)
        
        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }
        
        guard 200..<300 ~= httpResponse.statusCode else {
            // Intentar extraer mensaje de error del cuerpo
            let message = String(data: data, encoding: .utf8) ?? "Error desconocido"
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: message)
        }
        
        do {
            let loginResponse = try JSONDecoder().decode(LoginResponse.self, from: data)
            return loginResponse
        } catch {
            throw ApiClientError.decodingError
        }
    }
    
    // MARK: - Fetch Me
    
    static func fetchMe(baseURL: String, token: String) async throws -> AuthUser {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/auth/me"
        
        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        
        let (data, response) = try await URLSession.shared.data(for: request)
        
        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }
        
        guard 200..<300 ~= httpResponse.statusCode else {
            let message = String(data: data, encoding: .utf8) ?? "Error desconocido"
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: message)
        }
        
        do {
            let user = try JSONDecoder().decode(AuthUser.self, from: data)
            return user
        } catch {
            throw ApiClientError.decodingError
        }
    }
    
    // MARK: - Upload Scan (Multipart)
    
    static func uploadScanMultipart(
        baseURL: String,
        token: String,
        record: LocalScanRecord,
        glbData: Data,
        thumbnailData: Data?
    ) async throws -> UploadedZoneResponse {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/zones"
        
        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }
        
        // Generar boundary único
        let boundary = "Boundary-\(UUID().uuidString)"
        
        // Construir payload multipart
        var multipartData = Data()
        
        // Parte 1: metadata (campo texto JSON)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let capturedAtString = formatter.string(from: record.capturedAt)
        
        let metadata = CreateZoneMetadataPayload(
            name: record.name,
            description: record.description,
            latitude: record.latitude,
            longitude: record.longitude,
            altitude: record.altitude,
            headingDeg: record.headingDeg,
            horizontalAccuracyM: record.horizontalAccuracyM,
            capturedAt: capturedAtString,
            captureSource: "LIDAR_IOS"
        )
        
        let metadataJSON = try JSONEncoder().encode(metadata)
        let metadataString = String(data: metadataJSON, encoding: .utf8) ?? "{}"
        
        multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
        multipartData.append("Content-Disposition: form-data; name=\"metadata\"\r\n\r\n".data(using: .utf8)!)
        multipartData.append(metadataString.data(using: .utf8)!)
        multipartData.append("\r\n".data(using: .utf8)!)
        
        // Parte 2: model (archivo GLB)
        multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
        multipartData.append("Content-Disposition: form-data; name=\"model\"; filename=\"\(record.glbFilename)\"\r\n".data(using: .utf8)!)
        multipartData.append("Content-Type: model/gltf-binary\r\n\r\n".data(using: .utf8)!)
        multipartData.append(glbData)
        multipartData.append("\r\n".data(using: .utf8)!)
        
        // Parte 3: thumbnail (si existe)
        if let thumbnailData = thumbnailData {
            multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
            multipartData.append("Content-Disposition: form-data; name=\"thumbnail\"; filename=\"thumb.jpg\"\r\n".data(using: .utf8)!)
            multipartData.append("Content-Type: image/jpeg\r\n\r\n".data(using: .utf8)!)
            multipartData.append(thumbnailData)
            multipartData.append("\r\n".data(using: .utf8)!)
        }
        
        // Cierre del multipart
        multipartData.append("--\(boundary)--\r\n".data(using: .utf8)!)
        
        // Crear request
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = multipartData
        
        let (data, response) = try await URLSession.shared.data(for: request)
        
        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }
        
        guard 200..<300 ~= httpResponse.statusCode else {
            let message = String(data: data, encoding: .utf8) ?? "Error desconocido"
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: message)
        }
        
        do {
            let uploadedResponse = try JSONDecoder().decode(UploadedZoneResponse.self, from: data)
            return uploadedResponse
        } catch {
            throw ApiClientError.decodingError
        }
    }

    // MARK: - Upload Vision Capture (Multipart)

    static func uploadVisionCaptureMultipart(
        baseURL: String,
        token: String,
        record: LocalScanRecord,
        visionManifestData: Data,
        frameURLs: [URL],
        thumbnailData: Data?
    ) async throws -> ReconstructZoneResponse {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/zones/reconstruct"

        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }

        let boundary = "Boundary-\(UUID().uuidString)"
        var multipartData = Data()

        // Parte 1: metadata (campo texto JSON)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let capturedAtString = formatter.string(from: record.capturedAt)

        let metadata = CreateZoneMetadataPayload(
            name: record.name,
            description: record.description,
            latitude: record.latitude,
            longitude: record.longitude,
            altitude: record.altitude,
            headingDeg: record.headingDeg,
            horizontalAccuracyM: record.horizontalAccuracyM,
            capturedAt: capturedAtString,
            captureSource: "RGB_VIO_IOS"
        )

        let metadataJSON = try JSONEncoder().encode(metadata)
        let metadataString = String(data: metadataJSON, encoding: .utf8) ?? "{}"

        multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
        multipartData.append("Content-Disposition: form-data; name=\"metadata\"\r\n\r\n".data(using: .utf8)!)
        multipartData.append(metadataString.data(using: .utf8)!)
        multipartData.append("\r\n".data(using: .utf8)!)

        // Parte 2: visionManifest (JSON UTF-8)
        multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
        multipartData.append("Content-Disposition: form-data; name=\"visionManifest\"; filename=\"vision_manifest.json\"\r\n".data(using: .utf8)!)
        multipartData.append("Content-Type: application/json\r\n\r\n".data(using: .utf8)!)
        multipartData.append(visionManifestData)
        multipartData.append("\r\n".data(using: .utf8)!)

        // Parte 3: thumbnail opcional
        if let thumbnailData = thumbnailData {
            multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
            multipartData.append("Content-Disposition: form-data; name=\"thumbnail\"; filename=\"thumb.jpg\"\r\n".data(using: .utf8)!)
            multipartData.append("Content-Type: image/jpeg\r\n\r\n".data(using: .utf8)!)
            multipartData.append(thumbnailData)
            multipartData.append("\r\n".data(using: .utf8)!)
        }

        // Parte 4: frames
        for frameURL in frameURLs {
            let frameData = try Data(contentsOf: frameURL)
            multipartData.append("--\(boundary)\r\n".data(using: .utf8)!)
            multipartData.append("Content-Disposition: form-data; name=\"frames\"; filename=\"\(frameURL.lastPathComponent)\"\r\n".data(using: .utf8)!)
            multipartData.append("Content-Type: image/jpeg\r\n\r\n".data(using: .utf8)!)
            multipartData.append(frameData)
            multipartData.append("\r\n".data(using: .utf8)!)
        }

        multipartData.append("--\(boundary)--\r\n".data(using: .utf8)!)

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = multipartData

        let (data, response) = try await URLSession.shared.data(for: request)

        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }

        guard 200..<300 ~= httpResponse.statusCode else {
            let message = String(data: data, encoding: .utf8) ?? "Error desconocido"
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: message)
        }

        do {
            let decoded = try JSONDecoder().decode(ReconstructZoneResponse.self, from: data)
            return decoded
        } catch {
            throw ApiClientError.decodingError
        }
    }

    // MARK: - Fetch Zone Reconstruction Status

    static func fetchZoneReconstructionStatus(baseURL: String, token: String, zoneId: String) async throws -> ZoneReconstructionStatusResponse {
        guard var urlComponents = URLComponents(string: baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
            throw ApiClientError.invalidURL
        }
        urlComponents.path = "/api/zones/\(zoneId)/reconstruction"

        guard let url = urlComponents.url else {
            throw ApiClientError.invalidURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        let (data, response) = try await URLSession.shared.data(for: request)

        guard let httpResponse = response as? HTTPURLResponse else {
            throw ApiClientError.httpError(statusCode: -1, message: "Respuesta HTTP inválida")
        }

        guard 200..<300 ~= httpResponse.statusCode else {
            let message = String(data: data, encoding: .utf8) ?? "Error desconocido"
            throw ApiClientError.httpError(statusCode: httpResponse.statusCode, message: message)
        }

        do {
            let decoded = try JSONDecoder().decode(ZoneReconstructionStatusResponse.self, from: data)
            return decoded
        } catch {
            throw ApiClientError.decodingError
        }
    }
}