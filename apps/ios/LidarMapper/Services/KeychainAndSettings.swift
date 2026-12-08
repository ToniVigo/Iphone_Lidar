// KeychainAndSettings.swift
// Almacenamiento de token JWT en Keychain y configuración en UserDefaults
// LidarMapper iOS - Compatibilidad con Apple ID gratuito (sin entitlements de pago)

import Foundation
import Security
import Combine

// MARK: - Keychain Helper

enum KeychainHelper {
    private static let service = "com.lidarmapper.app"
    private static let account = "jwt_token"
    
    /// Guarda el token JWT en el Keychain
    /// - Parameter token: Token JWT a almacenar
    /// - Returns: true si se guardó correctamente
    @discardableResult
    static func saveToken(_ token: String) -> Bool {
        let data = Data(token.utf8)
        
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock
        ]
        
        // Eliminar item existente
        SecItemDelete(query as CFDictionary)
        
        // Guardar nuevo item
        let status = SecItemAdd(query as CFDictionary, nil)
        return status == errSecSuccess
    }
    
    /// Carga el token JWT desde el Keychain
    /// - Returns: Token JWT si existe, nil si no hay token guardado
    static func loadToken() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        
        guard status == errSecSuccess,
              let data = item as? Data,
              let token = String(data: data, encoding: .utf8) else {
            return nil
        }
        
        return token
    }
    
    /// Elimina el token JWT del Keychain
    /// - Returns: true si se eliminó correctamente
    @discardableResult
    static func deleteToken() -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

// MARK: - App Settings Store

@MainActor
final class AppSettingsStore: ObservableObject {
    
    static let defaultServerURL = "http://192.168.1.100:3000"
    
    // Claves para UserDefaults
    private enum DefaultsKey {
        static let serverBaseURL = "lidar_mapper_server_url"
        static let currentUser = "lidar_mapper_current_user"
    }
    
    @Published var serverBaseURL: String = "http://192.168.1.100:3000" {
        didSet {
            UserDefaults.standard.set(serverBaseURL, forKey: DefaultsKey.serverBaseURL)
        }
    }
    @Published var token: String? = nil
    @Published var currentUser: AuthUser? = nil
    
    /// URL base normalizada (sin espacios ni barras finales)
    var normalizedBaseURL: String {
        let trimmed = serverBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let needsScheme = !trimmed.isEmpty &&
            !trimmed.lowercased().hasPrefix("http://") &&
            !trimmed.lowercased().hasPrefix("https://")
        if needsScheme {
            return "http://" + trimmed
        }
        return trimmed
    }
    
    // MARK: - Init
    
    init() {
        // Cargar URL desde UserDefaults (fallback al valor por defecto)
        let storedURL = UserDefaults.standard.string(forKey: DefaultsKey.serverBaseURL) ?? AppSettingsStore.defaultServerURL
        self.serverBaseURL = storedURL
        // Cargar token desde Keychain
        self.token = KeychainHelper.loadToken()
        // Si hay token, intentar decodificar currentUser desde UserDefaults
        if self.token != nil {
            if let userData = UserDefaults.standard.data(forKey: DefaultsKey.currentUser),
               let user = try? JSONDecoder().decode(AuthUser.self, from: userData) {
                self.currentUser = user
            }
        }
    }
    
    // MARK: - Session Management
    
    /// Establece la sesión con token y usuario
    /// - Parameters:
    ///   - token: Token JWT
    ///   - user: Usuario autenticado
    func setSession(token: String, user: AuthUser) {
        // Guardar token en Keychain
        KeychainHelper.saveToken(token)
        
        // Codificar usuario y guardarlo en UserDefaults
        if let userData = try? JSONEncoder().encode(user) {
            UserDefaults.standard.set(userData, forKey: DefaultsKey.currentUser)
        }
        
        // Actualizar propiedades publicadas
        self.token = token
        self.currentUser = user
    }
    
    /// Cierra la sesión eliminando token y usuario
    func clearSession() {
        // Eliminar token del Keychain
        KeychainHelper.deleteToken()
        
        // Eliminar currentUser de UserDefaults
        UserDefaults.standard.removeObject(forKey: DefaultsKey.currentUser)
        
        // Limpiar propiedades
        self.token = nil
        self.currentUser = nil
    }
}
