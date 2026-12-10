# Arquitectura del Sistema — LidarMapper

Este documento describe la arquitectura técnica de extremo a extremo para capturar zonas 3D mediante el sensor LiDAR del iPhone, almacenarlas en un servidor web propio (accesible por LAN o VPN Tailscale) y explorarlas desde un visor web interactivo con herramientas de medición, mapa GPS y anotaciones 3D.

---

## 1. Diagrama General de Arquitectura

```mermaid
flowchart LR
    subgraph iPhone["Cliente iOS (SwiftUI + ARKit + CoreLocation)"]
        LiDAR["Captura LiDAR (.meshWithClassification)"]
        Color["Muestreo de Color (ARFrame.capturedImage)"]
        GLBExport["Exportador GLB + Miniatura"]
        OfflineQueue["Cola Local Offline (FileManager + JSON)"]
        SyncClient["Cliente HTTP + Keychain JWT"]

        LiDAR --> GLBExport
        Color --> GLBExport
        GLBExport --> OfflineQueue
        OfflineQueue --> SyncClient
    end

    subgraph Network["Conectividad"]
        LAN["Red Local (LAN) / Tailscale VPN"]
    end

    subgraph Server["Servidor Web (Monorepo TypeScript + Docker)"]
        API["Fastify API (apps/api)"]
        GLTF["Pipeline @gltf-transform (Validacion / BBox)"]
        PG[("PostgreSQL 16 + Prisma")]
        MinIO[("MinIO S3 (Modelos GLB, Miniaturas, Fotos)")]

        API --> GLTF
        API --> PG
        API --> MinIO
    end

    subgraph Web["Plataforma Web (apps/web)"]
        AuthUI["Login JWT y Catalogo"]
        Map2D["Mapa 2D GPS (MapLibre GL JS)"]
        Viewer3D["Visor 3D (React Three Fiber + BVH)"]
        Measure["Mediciones 3D (Distancia y Area)"]
        POI["Anotaciones / POIs 3D + Fotos"]

        AuthUI --> Map2D
        AuthUI --> Viewer3D
        Viewer3D --> Measure
        Viewer3D --> POI
    end

    SyncClient -->|"HTTPS / HTTP + JWT (Multipart GLB)"| LAN
    LAN --> API
    API <-->|"REST JSON + Presigned / Stream Assets"| Web
```

---

## 2. Convención Espacial y Georreferenciación

Para evitar transformaciones inconsistentes entre la captura en el dispositivo móvil y la visualización en el navegador, todo el sistema adopta la misma convención espacial:

1. **Sistema de coordenadas 3D**:
   - **Mano derecha, eje vertical `Y-up`** y **escala métrica real (`1.0 unidad = 1.0 metro`)**.
   - Coincide de forma nativa con **ARKit**, la especificación **glTF 2.0 (`.glb`)** y **Three.js**.
2. **Alineación al mundo real (Norte + Gravedad)**:
   - Durante el escaneo se configura `ARWorldTrackingConfiguration.worldAlignment = .gravityAndHeading`.
   - Esto garantiza que el eje `+Y` apunte verticalmente hacia arriba (opuesto a la gravedad) y el eje `-Z` esté alineado con el Norte geográfico.
3. **Georreferenciación en mapa 2D**:
   - Al iniciar o finalizar el escaneo, `CoreLocation` registra `latitude`, `longitude`, `altitude` (metros sobre el nivel del mar), `horizontalAccuracy` y `heading` (rumbo en grados respecto al Norte verdadero).
   - Estos metadatos permiten situar cada zona sobre el mapa 2D (`MapLibre GL JS`) con su orientación real y saltar directamente al modelo 3D.

---

## 3. Modelo de Datos Relacional (PostgreSQL + Prisma)

El servidor almacena los metadatos estructurados en **PostgreSQL** y los binarios pesados (`.glb`, `.obj`, miniaturas y fotos adjuntas) en **MinIO**:

```mermaid
erDiagram
    User ||--o{ Zone : "crea"
    Zone ||--o{ ScanAsset : "contiene"
    Zone ||--o{ ZoneMeasurement : "tiene"
    Zone ||--o{ ZoneAnnotation : "tiene"
    ZoneAnnotation ||--o{ AnnotationAttachment : "adjunta"

    User {
        string id PK
        string email UK
        string passwordHash
        string role
        datetime createdAt
    }

    Zone {
        string id PK
        string name
        string description
        float latitude
        float longitude
        float altitude
        float headingDeg
        float horizontalAccuracyM
        string ownerId FK
        datetime capturedAt
        datetime createdAt
        datetime updatedAt
    }

    ScanAsset {
        string id PK
        string zoneId FK
        string format "GLB | OBJ"
        string objectKey "Clave en MinIO"
        string thumbnailKey "Clave miniatura en MinIO"
        int fileSizeBytes
        int vertexCount
        int triangleCount
        json boundingBox "min/max x,y,z en metros"
        datetime createdAt
    }

    ZoneMeasurement {
        string id PK
        string zoneId FK
        string type "DISTANCE | AREA"
        string label
        json points "Array de {x, y, z}"
        float valueMetersOrSqMeters
        datetime createdAt
    }

    ZoneAnnotation {
        string id PK
        string zoneId FK
        string title
        string category
        string description
        float posX
        float posY
        float posZ
        datetime createdAt
    }

    AnnotationAttachment {
        string id PK
        string annotationId FK
        string objectKey "Clave foto en MinIO"
        string mimeType
        int fileSizeBytes
        datetime createdAt
    }
```

---

## 4. Stack del Servidor y Plataforma Web

### Monorepo (`pnpm` workspaces)
- **`packages/shared`**: contratos **Zod** y tipos TypeScript compartidos entre API y frontend para garantizar validación consistente en ambos extremos.
- **`apps/api`**:
  - **Fastify** + TypeScript con soporte *multipart/streaming* para cargas de hasta ~250 MB configurables por `.env`.
  - **Prisma ORM** sobre **PostgreSQL 16**.
  - **MinIO** (API compatible S3) para almacenar modelos `.glb`/`.obj`, miniaturas y fotos de anotaciones.
  - **`@gltf-transform`** para validar integridad del `.glb`, calcular el *bounding box* exacto, contabilizar vértices/triángulos y optimizar mallas cuando sea necesario.
  - **Autenticación JWT** sencilla con usuario administrador sembrado desde variables de entorno (`ADMIN_EMAIL` / `ADMIN_PASSWORD`), adecuada para red local (LAN) o VPN **Tailscale**.
- **`apps/web`**:
  - **React + Vite + TypeScript + Tailwind CSS + Zustand**.
  - **Visor 3D**: `@react-three/fiber`, `@react-three/drei` y `three-mesh-bvh` para acelerar el *raycasting* sobre mallas densas en las herramientas de medición y colocación de anotaciones.
  - **Modos de cámara**: Órbita y Primera Persona (WASD + ratón), además de selector de visualización (malla con color de vértice/textura, sólido arcilla, *wireframe*, clasificación), grilla métrica e iluminación ajustable.
  - **Mapa 2D**: `MapLibre GL JS` para visualizar las zonas georreferenciadas y navegar a su vista 3D.
  - **Carga manual desde escritorio**: permite subir ficheros `.glb` / `.obj` directamente desde el navegador para probar y desarrollar sin depender del iPhone en cada iteración.

---

## 5. Flujo de Compilación iOS sin Mac ni Cuenta Apple Developer de Pago

Dado que el desarrollo principal se realiza en Windows y sin cuenta Apple Developer de pago:

1. **Definición declarativa con XcodeGen (`apps/ios/project.yml`)**:
   - Todo el proyecto iOS (targets, fuentes Swift, capacidades, `Info.plist`, versión mínima de iOS con soporte LiDAR) se describe en `project.yml`.
   - Permite mantener y versionar la app desde Windows sin manipular ficheros `.pbxproj` binarios o propensos a conflictos.
2. **Compilación en la nube con GitHub Actions (`macos-15`)**:
   - El workflow `.github/workflows/ios-build.yml` instala `xcodegen`, genera `LidarMapper.xcodeproj` y ejecuta `xcodebuild` con `CODE_SIGNING_ALLOWED=NO` y `CODE_SIGNING_REQUIRED=NO`.
   - El binario resultante (`LidarMapper.app`) se empaqueta en la estructura estándar `Payload/LidarMapper.app` dentro de `LidarMapper-unsigned.ipa` y se publica como artefacto descargable del workflow.
3. **Instalación en el iPhone desde Windows**:
   - Se descarga `LidarMapper-unsigned.ipa` en Windows y se instala en el iPhone mediante **Sideloadly**, **AltStore** o **SideStore** usando un Apple ID gratuito.
   - Con Apple ID gratuito la firma local tiene validez de **7 días** (autorrenovable con AltStore/SideStore vía Wi-Fi o Tailscale, o re-firmando con Sideloadly).
4. **Restricciones de permisos compatibles con Apple ID gratuito**:
   - Se evitan *entitlements* restringidos a cuentas de pago (como Push Notifications, iCloud, Associated Domains o App Groups avanzados).
   - Solo se usan permisos estándar en `Info.plist`:
     - `NSCameraUsageDescription` (cámara y LiDAR para ARKit).
     - `NSLocationWhenInUseUsageDescription` (coordenadas GPS y rumbo norte).
     - `NSLocalNetworkUsageDescription` (descubrimiento y envío hacia el servidor en LAN).
     - `NSAppTransportSecurity` (`NSAllowsLocalNetworking = true` / excepción controlada para HTTP en red local o IP de Tailscale si no se usa HTTPS`).

---

## 6. Pipeline sin LiDAR en Baja Luminosidad (Captura RGB+VIO Cliente ↔ Reconstrucción IA TSDF Servidor)

```mermaid
flowchart LR
    subgraph iOS["Cliente iOS (sin LiDAR)"]
        A["Módulo A: AVFoundation\n Exposición fija \"1/60s-1/100s\"\n Linterna torchMode\n Filtro luminancia Y 10%-95%"]
        B["Módulo B: ARKit VIO\n Poses 6DoF\n rawFeaturePoints\n Cola offline multipart\n POST \"/api/zones/reconstruct\""]
    end
    subgraph Server["Servidor Fastify + S3 + PostgreSQL"]
        J["ReconstructionJob"]
        Z["ZoneDetectedInstance"]
    end
    subgraph Worker["Worker Python IA (services/recon-worker)"]
        C["Módulo C: ONNX Runtime Depth Anything V2 Small\n Calibración lineal D_metric = a * D_rel + b\n rawFeaturePoints"]
        D["Módulo D: YOLOv8n-seg\n sobre zonas iluminadas"]
        E["Módulo E: Sparse TSDF Voxel Hashing Semántico\n Marching Cubes → .glb\n Instancias 3D"]
    end
    Web["Plataforma Web (apps/web)\n Visor 3D con malla reconstruida\n Cajas delimitadoras 3D de instancias\n Polling en vivo"]

    A -->|Imágenes RGB| B
    B -->|Multipart POST| J
    J -->|Solicitud| Worker
    C -->|Depth estimates| E
    D -->|Segmentation masks| E
    E -->|Semantic TSDF| Web
    Web -->|Polling| J
```

**Convención de coordenadas cámara ARKit `.landscapeRight` ↔ pinhole/OpenCV ↔ mundo `Y-up`**:
- La cámara frontal/trasera de iOS en modo `.landscapeRight` entrega imágenes con orientación de retrato invertido desde el punto de vista de OpenCV: el eje X aumenta a la derecha, Y hacia abajo y Z hacia adelante (profundidad).
- ARKit utiliza un sistema de coordenadas `Y-up` con mano derecha para el mundo 3D (eje vertical hacia arriba, -Z al Norte, escala 1 unidad = 1 metro).
- La conversión de cámara a mundo aplica la transformación de calibración intrínseca (matriz de distorsión y focal length ARKit) seguida de un cambio de base: se invierte el eje Y de la cámara (ARKit Y-up → OpenCV Y-down) y se rota -90° alrededor del eje X para alinear el eje Z de la cámara con el eje -Z del mundo ARKit, quedando finalmente el sistema compatible con glTF 2.0 y Three.js.

---
