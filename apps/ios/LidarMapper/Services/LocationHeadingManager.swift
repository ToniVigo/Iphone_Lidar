// LocationHeadingManager.swift
// Gestor de ubicación y rumbo (heading) para LidarMapper iOS
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import Foundation
import CoreLocation
import Combine

@MainActor
final class LocationHeadingManager: NSObject, ObservableObject, CLLocationManagerDelegate {
    
    // MARK: - Public Published Properties
    
    @Published private(set) var lastLocation: CLLocation?
    @Published private(set) var headingDegrees: Double?
    @Published private(set) var authorizationStatus: CLAuthorizationStatus
    
    // MARK: - Private Properties
    
    private let manager = CLLocationManager()
    
    // MARK: - Initialization
    
    override init() {
        self.authorizationStatus = .notDetermined
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.headingFilter = 1.0 // 1 grado de filtro
        self.authorizationStatus = manager.authorizationStatus
    }
    
    // MARK: - Public Methods
    
    /// Solicita permisos de ubicación y rumbo, y comienza a recibir actualizaciones
    func requestPermissionsAndStart() {
        // Solicitar permiso de ubicación cuando está en uso
        manager.requestWhenInUseAuthorization()
        
        // Iniciar actualizaciones de ubicación
        manager.startUpdatingLocation()
        
        // Iniciar actualizaciones de rumbo (si el dispositivo las soporta)
        if CLLocationManager.headingAvailable() {
            manager.startUpdatingHeading()
        }
    }
    
    /// Detiene todas las actualizaciones
    func stop() {
        manager.stopUpdatingLocation()
        manager.stopUpdatingHeading()
    }
    
    // MARK: - CLLocationManagerDelegate
    
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in
            self.authorizationStatus = status
            if status == .authorizedWhenInUse || status == .authorizedAlways {
                self.manager.startUpdatingLocation()
                if CLLocationManager.headingAvailable() {
                    self.manager.startUpdatingHeading()
                }
            }
        }
    }
    
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last else { return }
        Task { @MainActor in
            self.lastLocation = latest
        }
    }
    
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateHeading heading: CLHeading) {
        // Ignorar lecturas inválidas
        guard heading.headingAccuracy >= 0 else { return }
        let deg = heading.trueHeading >= 0 ? heading.trueHeading : heading.magneticHeading
        Task { @MainActor in
            // Publicar únicamente ángulos en rango 0...360
            if (0.0...360.0).contains(deg) {
                self.headingDegrees = deg
            }
        }
    }
    
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        print("LocationHeadingManager error: \(error.localizedDescription)")
    }
}