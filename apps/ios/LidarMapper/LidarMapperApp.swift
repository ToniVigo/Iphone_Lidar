// LidarMapperApp.swift
// Punto de entrada de la aplicación LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import SwiftUI

@main
@MainActor
struct LidarMapperApp: App {
    
    // MARK: - State Objects (Stores)
    
    @StateObject private var settingsStore = AppSettingsStore()
    @StateObject private var offlineStore = OfflineScanStore()
    @StateObject private var locationManager = LocationHeadingManager()
    @StateObject private var scannerManager = LidarScannerManager()
    @StateObject private var visionCaptureManager = LowLightVisionCaptureManager()
    
    // MARK: - Body
    
    var body: some Scene {
        WindowGroup {
            TabView {
                // Pestaña 1: Scanner
                ScannerView()
                    .tabItem {
                        Label("Escanear", systemImage: "viewfinder")
                    }
                    .environmentObject(scannerManager)
                    .environmentObject(locationManager)
                    .environmentObject(offlineStore)
                    .environmentObject(visionCaptureManager)
                
                // Pestaña 2: Biblioteca
                ScanLibraryView()
                    .tabItem {
                        Label("Biblioteca", systemImage: "cube.transparent")
                    }
                    .environmentObject(offlineStore)
                    .environmentObject(settingsStore)
                
                // Pestaña 3: Servidor
                ServerSettingsView()
                    .tabItem {
                        Label("Servidor", systemImage: "server.rack")
                    }
                    .environmentObject(settingsStore)
            }
            .environmentObject(settingsStore)
            .environmentObject(offlineStore)
            .environmentObject(locationManager)
            .environmentObject(scannerManager)
            .environmentObject(visionCaptureManager)
            .onAppear {
                // Solicitar permisos de ubicación al iniciar
                locationManager.requestPermissionsAndStart()
                
                // Restaurar sesión desde Keychain si hay token y no hay usuario cargado
                if let token = settingsStore.token, settingsStore.currentUser == nil {
                    Task {
                        if let user = try? await ApiClient.fetchMe(baseURL: settingsStore.normalizedBaseURL, token: token) {
                            settingsStore.setSession(token: token, user: user)
                        }
                    }
                }
            }
        }
    }
}