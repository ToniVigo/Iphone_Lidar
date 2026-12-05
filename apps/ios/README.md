# `LidarMapper` (iOS)

Cliente nativo para iPhone con escáner LiDAR (**Swift + SwiftUI + ARKit + RealityKit + CoreLocation**).

## Flujo de desarrollo desde Windows (sin Mac ni cuenta Developer de pago)
1. La definición del proyecto Xcode se mantiene declarativa en `apps/ios/project.yml` (**XcodeGen**), evitando editar ficheros `.pbxproj` manualmente.
2. El workflow de **GitHub Actions (`macos-15`)** genera el proyecto Xcode y compila la aplicación con `CODE_SIGNING_ALLOWED=NO`.
3. Se empaqueta `Payload/LidarMapper.app` en `LidarMapper-unsigned.ipa` como artefacto descargable.
4. La instalación en el iPhone desde Windows se realiza con **Sideloadly**, **AltStore** o **SideStore** usando un Apple ID gratuito (solo permisos estándar en `Info.plist`, sin *entitlements* de pago).

## Capacidades previstas
- Captura de malla 3D con clasificación y muestreo de color desde cámara (`ARWorldTrackingConfiguration`).
- Registro de coordenadas GPS y rumbo (`CoreLocation`) alineado al Norte.
- Exportación local a `.glb` (glTF 2.0 binario) y miniatura.
- Cola offline en dispositivo y sincronización autenticada con el servidor por LAN o Tailscale.
