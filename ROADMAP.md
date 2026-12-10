# Roadmap del Proyecto — LidarMapper

## Resumen Ejecutivo
Construir una plataforma completa de mapeo 3D compuesta por:
1. **App nativa iOS (`apps/ios`)** en Swift (`SwiftUI` + `ARKit` + `RealityKit` + `CoreLocation`) que utiliza el escáner LiDAR del iPhone para capturar mallas 3D con color/textura, georreferenciarlas y enviarlas (con soporte de cola offline) a un servidor propio por **LAN o Tailscale**. Compilada en la nube mediante **GitHub Actions (`macos-15`)** y **XcodeGen** en formato `.ipa` sin firma para instalar desde Windows con **Sideloadly / AltStore / SideStore**.
2. **Servidor web (`apps/api`)** en TypeScript (**Fastify + Prisma + PostgreSQL 16 + MinIO**) con autenticación JWT, validación/procesamiento GLB (`@gltf-transform`), almacenamiento de modelos 3D, mediciones y anotaciones con fotos adjuntas.
3. **Plataforma web (`apps/web`)** en **React + Vite + Three.js (`@react-three/fiber` + `three-mesh-bvh`) + MapLibre GL JS** con visor 3D (órbita y primera persona), mediciones de distancia y área, anotaciones/POIs 3D y mapa 2D GPS.

---

## Fase 0 — Cimientos, Monorepo e Infraestructura Docker
**Objetivo:** Tener la estructura del monorepo, documentación, repositorio Git, servicios Docker locales y contratos de datos compartidos listos.

- [x] Inicializar repositorio Git en `D:\lidar-mapper` (rama `main`), `.gitignore`, `.gitattributes` (LF para CI en macOS/Linux) y `pnpm-workspace.yaml`.
- [x] Documentar la arquitectura (`docs/ARCHITECTURE.md`) y el plan maestro (`ROADMAP.md`).
- [x] Configurar la arquitectura multiagente de 3 niveles (`AGENTS.md`, `.agents/skills/lidar-orchestration/`, `.opencode/agents/lidar-*.md` y `tools/agents/` con pool `$0.00` de `opencode/*` + `nvidia/*`).
- [x] Configurar `infra/docker/docker-compose.yml` con **PostgreSQL 16** y almacenamiento S3 **RustFS** (con creación automática de buckets `lidar-models` y `lidar-attachments` al arrancar la API).
- [x] Configurar `tsconfig.base.json` y crear el paquete `packages/shared` con esquemas **Zod** y tipos TypeScript para auth, zonas, activos 3D, mediciones y anotaciones.

**Criterio de validación:** `docker compose up -d` levanta PostgreSQL y RustFS S3 saludables, y `pnpm --filter @lidar-mapper/shared typecheck` compila sin errores.

---

## Fase 1 — Servidor Base (Fastify + Prisma + RustFS S3 + JWT)
**Objetivo:** Disponer de una API REST funcional y segura capaz de recibir modelos `.glb`/`.obj`, almacenarlos en S3 (RustFS), extraer metadatos y gestionar mediciones y anotaciones.

- [x] Inicializar `apps/api` con Fastify, TypeScript, variables de entorno tipadas y endpoint `/api/health`.
- [x] Definir `schema.prisma` (`User`, `Zone`, `ScanAsset`, `ZoneMeasurement`, `ZoneAnnotation`, `AnnotationAttachment`), ejecutar migración inicial y crear *seed* idempotente del administrador desde `.env`.
- [x] Implementar autenticación **JWT** (`POST /api/auth/login`, `GET /api/auth/me`) y middleware de protección de rutas (`Bearer` + `?token=` para descargas GET).
- [x] Implementar CRUD de Zonas (`GET/POST/PATCH/DELETE /api/zones`) y subida *multipart* de modelos `.glb`/`.obj` + miniatura hacia S3 (`RustFS`).
- [x] Integrar `@gltf-transform/core` (y parser `.obj`) para validar el modelo subido, calcular automáticamente el *bounding box* métrico y contar vértices/triángulos.
- [x] Implementar CRUD de **Mediciones 3D** (`/api/zones/:id/measurements`) y **Anotaciones / POIs 3D** (`/api/zones/:id/annotations`), incluyendo subida y descarga de fotos adjuntas en S3.

**Criterio de validación:** Pruebas de endpoints (login, creación de zona, subida de `.glb` de prueba, creación de medición y anotación con foto) respondiendo `2xx` y persistiendo en PostgreSQL + RustFS S3.

---

## Fase 2 — Plataforma Web Base y Mapa 2D GPS
**Objetivo:** Tener la aplicación web operativa con autenticación, catálogo de zonas, subida manual desde escritorio y mapa 2D geolocalizado.

- [x] Inicializar `apps/web` con React, Vite, TypeScript, Tailwind CSS, router y cliente HTTP con gestión de token JWT.
- [x] Crear pantalla de Login y Layout principal con navegación entre **Catálogo**, **Mapa 2D** y **Visor 3D**.
- [x] Implementar galería/catálogo de zonas mapeadas (miniatura, fecha, vértices/triángulos, coordenadas) y modal de subida manual de `.glb`/`.obj` + coordenadas opcionales para pruebas desde PC.
- [x] Implementar vista de **Mapa 2D (`MapLibre GL JS`)** mostrando todas las zonas georreferenciadas con marcador, indicador de rumbo norte y acceso directo al visor 3D.

**Criterio de validación:** Un usuario inicia sesión en la web, sube un `.glb` de prueba con coordenadas, lo ve listado en el catálogo y ubicado en el mapa 2D.

---

## Fase 3 — Visor 3D Interactivo, Mediciones y Anotaciones
**Objetivo:** Construir la experiencia completa de inspección 3D en el navegador sobre las zonas mapeadas.

- [x] Implementar escena 3D con `@react-three/fiber` + `@react-three/drei` e indexación `three-mesh-bvh` para *raycasting* preciso sobre mallas densas.
- [x] Añadir selector de modos de cámara: **Órbita** (inspección libre) y **Primera Persona** (movimiento WASD + ratón + ajuste de velocidad/altura).
- [x] Añadir panel de controles visuales: modo de sombreado (color/textura original, sólido arcilla, *wireframe*), intensidad/ángulo de iluminación y grilla métrica.
- [x] Implementar herramienta de **Medición 3D**:
  - Distancia punto a punto sobre la superficie de la malla.
  - Cálculo de área poligonal cerrada (3+ puntos).
  - Etiquetas flotantes en metros / m² y persistencia en el servidor.
- [x] Implementar herramienta de **Anotaciones / POIs 3D**:
  - Colocación de pines interactivos en coordenadas `(x, y, z)` de la malla.
  - Panel lateral con título, categoría, notas y galería/subida de fotografías adjuntas.

**Criterio de validación:** Sobre un modelo `.glb` cargado en la web se puede alternar entre Órbita y Primera Persona, medir distancias/áreas, guardar anotaciones con foto y recuperarlas tras recargar la página.

---

## Fase 4 — App iOS Nativa LiDAR y Pipeline CI sin Mac
**Objetivo:** Generar el cliente iPhone nativo compilado automáticamente en GitHub Actions y listo para capturar mallas LiDAR en formato `.glb`.

- [x] Crear `apps/ios/project.yml` (**XcodeGen**) e `Info.plist` con permisos compatibles con Apple ID gratuito (cámara, ubicación, red local y `NSAppTransportSecurity` para LAN/Tailscale).
- [x] Crear el workflow `.github/workflows/ios-build.yml` (`macos-15`) que genera el proyecto Xcode, compila sin firma (`CODE_SIGNING_ALLOWED=NO`) y publica `LidarMapper-unsigned.ipa`.
- [ ] Verificar la generación e instalación del `.ipa` en el iPhone usando **Sideloadly / AltStore / SideStore** desde Windows. *(pendiente de validación manual en iPhone físico tras push a GitHub)*
- [x] Implementar `LidarScannerManager` (`ARKit` con `.meshWithClassification` y `.gravityAndHeading`) + captura de GPS/rumbo (`CoreLocation`) y muestreo de color desde `ARFrame.capturedImage`.
- [x] Implementar interfaz SwiftUI de escaneo en tiempo real (previsualización de malla, contador de polígonos, pausar/reanudar/reiniciar) y exportador local a **GLB** (glTF 2.0 binario) + miniatura.

**Criterio de validación:** La app compilada por GitHub Actions se instala en el iPhone, escanea una habitación o zona exterior, genera un archivo `.glb` válido con color y coordenadas GPS.

---

## Fase 5 — Sincronización Campo ↔ Servidor (LAN / Tailscale) y Pulido
**Objetivo:** Cerrar el ciclo completo de campo a web con resiliencia offline y pruebas reales extremo a extremo.

- [x] Implementar almacenamiento local offline en iOS (galería de escaneos guardados en el dispositivo antes de subir, con vista previa rápida).
- [x] Crear pantalla de configuración de servidor y login en iOS: URL configurable (IP LAN o hostname/IP **Tailscale**), test de conectividad (`/api/health`), login JWT guardado en `Keychain` y subida *multipart* con estado por escaneo y reintentos.
- [ ] Realizar pruebas extremo a extremo: escanear zona en iPhone -> subir por LAN/Tailscale -> verificar ubicación en Mapa 2D -> inspeccionar, medir y anotar en el Visor 3D web. *(pendiente de validación manual en iPhone físico con LiDAR)*
- [x] Completar optimización base (streams/archivos binarios GLB compactos, malla 3D con BVH en visor) y guía de instalación y uso en `README.md`.

**Criterio de validación:** Flujo completo verificado en dispositivo físico iPhone con LiDAR conectado al servidor en Windows por LAN y por Tailscale.
    ---

    ## Fase 6 — Mapeado 3D de Instancias en Baja Luminosidad para Dispositivos sin LiDAR (Cliente RGB+VIO + Servidor IA TSDF)

    **Objetivo:** Implementar un pipeline de reconstrucción 3D en baja luminosidad que use captura RGB+VIO en el cliente iOS y reconstrucción TSDF semántica en el servidor mediante IA, habilitando modelado de instancias para dispositivos sin sensor LiDAR.

    - [ ] Diseñar y exponer `POST /api/zones/reconstruct` en Fastify API para recibir `rawFeaturePoints` y metadatos de captura RGB desde el cliente iOS.
    - [ ] Implementar el worker Python `services/recon-worker` con módulos integrados:
      - Módulo C: ONNX Runtime Depth Anything V2 Small para estimación densa de profundidad a partir de `rawFeaturePoints`.
      - Módulo D: YOLOv8n-seg para segmentación de zonas iluminadas dentro de la captura.
      - Módulo E: Sparse TSDF Voxel Hashing Semántico con Marching Cubes para generar malla `.glb` y colocar instancias 3D.
    - [ ] Definir el esquema Prisma `ReconstructionJob` y `ZoneDetectedInstance` en `schema.prisma` para persistir trabajos de reconstrucción y resultados de instancias.
    - [ ] Configurar bucket MinIO `lidar-reconstructions` para almacenar mallas `.glb` resultantes y fotos de diagnóstico.
    - [ ] Implementar el módulo de coordenadas cámara ARKit `.landscapeRight` ↔ pinhole/OpenCV ↔ mundo `Y-up` en el pipeline de transferencia.
    - [ ] Desarrollar el visor 3D en `apps/web` con malla reconstruida, cajas delimitadoras 3D de instancias y polling en vivo en `/api/zones/:id/reconstruct/status`.
    - [ ] Probar el extremo a extremo: captura RGB+VIO en iOS sin LiDAR -> subida multipart -> procesamiento worker IA -> visualización web con malla y cajas 3D.

    **Criterio de validación:** Flujo completo verificado sintéticamente: envío de `rawFeaturePoints` desde cliente sin LiDAR, reconstrucción TSDF semántica en worker Python, persistencia en PostgreSQL/MinIO y visualización correcta en el visor web con malla y cajas delimitadoras alineadas a la convención Y-up.

    ---
