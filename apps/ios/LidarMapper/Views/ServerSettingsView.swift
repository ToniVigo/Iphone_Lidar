// ServerSettingsView.swift
// Vista de configuración del servidor y autenticación
// Convención: coordenadas 3D Y-up en metros (ARKit .gravityAndHeading)

import SwiftUI

struct ServerSettingsView: View {
    
    @EnvironmentObject var settingsStore: AppSettingsStore
    
    // Estado para login
    @State private var email = ""
    @State private var password = ""
    @State private var isLoginLoading = false
    @State private var loginError = ""
    @State private var showLoginAlert = false
    
    // Estado para health check
    @State private var isHealthLoading = false
    @State private var showHealthResult = false
    @State private var healthMessage = ""
    
    var body: some View {
        NavigationStack {
            Form {
                // SECCIÓN: Servidor (LAN / Tailscale)
                Section(header: Text("Servidor (LAN / Tailscale)")) {
                    TextField("URL del servidor", text: $settingsStore.serverBaseURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    
                    Text("Ejemplo: http://192.168.1.x:3000 o http://100.x.y.z:3000")
                        .font(.caption)
                        .foregroundColor(.secondary)
                    
                    Button {
                        checkHealth()
                    } label: {
                        Label("Probar conexión (/api/health)", systemImage: "checkmark.circle")
                    }
                    .disabled(isHealthLoading)
                }
                
                // SECCIÓN: Autenticación JWT
                Section(header: Text("Autenticación JWT")) {
                    if settingsStore.token != nil {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Usuario activo")
                                .font(.caption)
                                .foregroundColor(.secondary)
                            Text(settingsStore.currentUser?.email ?? "Sesión activa (token guardado en Keychain)")
                                .font(.body)
                        }
                        
                        Button("Cerrar sesión") {
                            settingsStore.clearSession()
                        }
                        .foregroundColor(.red)
                    } else {
                        VStack(alignment: .leading, spacing: 12) {
                            TextField("Email", text: $email)
                                .keyboardType(.emailAddress)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            
                            SecureField("Contraseña", text: $password)
                            
                            Button {
                                login()
                            } label: {
                                if isLoginLoading {
                                    ProgressView()
                                        .progressViewStyle(CircularProgressViewStyle())
                                } else {
                                    Text("Iniciar sesión")
                                        .frame(maxWidth: .infinity)
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(isLoginLoading || email.isEmpty || password.isEmpty)
                        }
                    }
                }
                
                // SECCIÓN: Información de instalación
                Section(header: Text("Instalación sin Mac (Sideloadly / SideStore)")) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("La firma de la app con Apple ID gratuito caduca cada 7 días.")
                        Text("Puedes renovarla automáticamente usando SideStore o AltStore.")
                        Text("Estas herramientas permiten instalar apps sin necesidad de Mac ni cuenta de desarrollador de pago.")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }
            }
            .navigationTitle("Servidor")
            .alert("Resultado de conexión", isPresented: $showHealthResult) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(healthMessage)
            }
            .alert("Error de autenticación", isPresented: $showLoginAlert) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(loginError)
            }
        }
    }
    
    // MARK: - Actions
    
    private func checkHealth() {
        isHealthLoading = true
        healthMessage = ""
        
        Task {
            do {
                let response = try await ApiClient.checkHealth(baseURL: settingsStore.normalizedBaseURL)
                await MainActor.run {
                    healthMessage = "Conexión exitosa\nServicio: \(response.service)\nEstado: \(response.status)"
                    showHealthResult = true
                    isHealthLoading = false
                }
            } catch {
                await MainActor.run {
                    healthMessage = error.localizedDescription
                    showHealthResult = true
                    isHealthLoading = false
                }
            }
        }
    }
    
    private func login() {
        isLoginLoading = true
        loginError = ""
        
        Task {
            do {
                let response = try await ApiClient.login(
                    baseURL: settingsStore.normalizedBaseURL,
                    email: email,
                    password: password
                )
                
                // Obtener datos del usuario
                let user = try await ApiClient.fetchMe(
                    baseURL: settingsStore.normalizedBaseURL,
                    token: response.token
                )
                
                await MainActor.run {
                    settingsStore.setSession(token: response.token, user: user)
                    email = ""
                    password = ""
                    isLoginLoading = false
                }
            } catch {
                await MainActor.run {
                    loginError = error.localizedDescription
                    showLoginAlert = true
                    isLoginLoading = false
                }
            }
        }
    }
}

// MARK: - Preview

struct ServerSettingsView_Previews: PreviewProvider {
    static var previews: some View {
        ServerSettingsView()
            .environmentObject(AppSettingsStore())
    }
}