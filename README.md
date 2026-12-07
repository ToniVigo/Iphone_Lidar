# LidarMapper

Plataforma para **escanear zonas 3D con el sensor LiDAR del iPhone**, almacenarlas y georreferenciarlas en un **servidor web propio**, y visualizarlas, medirlas y anotarlas desde el navegador.

## Características principales
- **App iOS nativa (`apps/ios`)**: SwiftUI + ARKit (`.meshWithClassification`, `.gravityAndHeading`) + CoreLocation, con muestreo de color, exportación local a `.glb` y cola offline. Compilada en la nube con GitHub Actions (`macos-15` + XcodeGen) para instalar desde Windows mediante **Sideloadly / AltStore / SideStore** sin necesidad de Mac ni cuenta Apple Developer de pago.
- **Servidor Web (`apps/api`)**: Fastify + TypeScript + Prisma + PostgreSQL 16 + RustFS (S3 compatible en Docker) + `@gltf-transform` para validación y metadatos espaciales, protegido con JWT para uso por **LAN o Tailscale**.
- **Visor y Plataforma Web (`apps/web`)**: React + Vite + Tailwind CSS + Three.js (`@react-three/fiber` + `three-mesh-bvh`) + MapLibre GL JS:
  - Visor 3D con cámara en **Órbita** y **Primera Persona (WASD + ratón)**, modos de sombreado e iluminación.
  - Herramientas de **medición 3D** (distancias punto a punto y áreas poligonales).
  - **Mapa 2D GPS** con ubicación y rumbo de cada zona mapeada.
  - **Anotaciones / POIs 3D** ancladas a la malla con fotografías adjuntas.

## Estructura del Repositorio

```text
lidar-mapper/
├── .github/workflows/    # CI de compilación iOS (macos-15) y TypeScript
├── apps/
│   ├── api/              # Servidor Fastify + Prisma + MinIO + @gltf-transform
│   ├── ios/              # App Swift/ARKit + project.yml (XcodeGen)
│   └── web/              # Frontend React + Three.js + MapLibre GL JS
├── docs/
│   └── ARCHITECTURE.md   # Diseño técnico, coordenadas, BD y flujo iOS sin Mac
├── infra/
│   └── docker/           # Docker Compose (PostgreSQL 16 + MinIO)
├── packages/
│   └── shared/           # Esquemas Zod y tipos TypeScript compartidos
├── .env.example          # Plantilla de variables de entorno
├── package.json          # Scripts raíz del monorepo
├── pnpm-workspace.yaml   # Definición de workspaces
└── ROADMAP.md            # Plan de desarrollo por fases y checklists
```

## Requisitos Previos (Entorno Windows)
- **Node.js** `>= 22` (verificado `v24.x`)
- **pnpm** `>= 9` (verificado `v12.x`)
- **Docker Desktop** (para PostgreSQL 16 y RustFS S3)
- **Git**
- **Tailscale** *(opcional, recomendado para conectar el iPhone fuera de la red local)*
- **Sideloadly** o **AltStore / SideStore** *(para instalar el `.ipa` compilado por GitHub Actions en el iPhone)*

## Documentación
- [Roadmap del Proyecto](ROADMAP.md)
- [Arquitectura Técnica](docs/ARCHITECTURE.md)
- [Arquitectura de Agentes (3 Niveles)](docs/AGENTS_ARCHITECTURE.md)
- [Reglas de Orquestación](AGENTS.md)

## Guía de Arranque Rápido (Windows + Tailscale + iPhone)

### 1. Infraestructura y Backend en Windows
1. Copia `.env.example` a `.env` (y `apps/api/.env` si aplica) con tus credenciales locales y un `JWT_SECRET` propio.
2. Inicia PostgreSQL 16 y RustFS (S3):
   ```powershell
   docker compose -f infra/docker/docker-compose.yml up -d
   ```
3. Instala dependencias, aplica migraciones, carga el usuario inicial y arranca API + Web:
   ```powershell
   pnpm install
   pnpm --filter @lidar-mapper/api prisma:migrate
   pnpm --filter @lidar-mapper/api prisma:seed
   pnpm dev
   ```
   - Backend API: `http://localhost:3000` (escucha en `0.0.0.0:3000` para aceptar conexiones LAN/Tailscale).
   - Healthcheck: `http://localhost:3000/api/health`.

### 2. Plataforma Web (`http://localhost:5173`)
1. Abre `http://localhost:5173` en tu navegador.
2. Inicia sesión con la cuenta generada por el seed (`admin@lidar.local` / `Admin1234!`).
3. Explora el catálogo de zonas, el **Mapa 2D GPS** y el **Visor 3D** (Órbita, Primera Persona WASD, mediciones de distancia/área y POIs 3D con fotos adjuntas).

### 3. Compilar e Instalar App iOS sin Mac (Sideloadly / SideStore)
1. Sube este repositorio a tu cuenta de GitHub (`git push -u origin main`).
2. En GitHub → pestaña **Actions** → workflow **`Build iOS Unsigned IPA`** (`.github/workflows/ios-build.yml`), ejecuta *Run workflow* (o haz cambios en `apps/ios/**`).
3. Descarga el artifact `LidarMapper-unsigned-ipa` y descomprímelo para obtener `LidarMapper-unsigned.ipa`.
4. Instálalo en el iPhone desde Windows usando **Sideloadly** o **AltStore / SideStore** con tu Apple ID gratuito (renovación cada 7 días, compatible automáticamente con SideStore).

### 4. Conectar iPhone por LAN o Tailscale
1. Asegúrate de que el puerto TCP `3000` esté permitido en el Firewall de Windows (en red Privada o Tailscale).
2. En el iPhone, abre la app **LidarMapper** → pestaña **Servidor**:
   - Introduce `http://<IP-LAN-Windows>:3000` (mismo Wi-Fi) o `http://<IP-o-Hostname-Tailscale>:3000` (desde cualquier lugar con Tailscale activo).
   - Pulsa **Probar conexión (`/api/health`)** para confirmar conectividad.
   - Inicia sesión con tu usuario y contraseña JWT.
3. Escanea una zona en la pestaña **Escanear**, guárdala localmente y súbela desde **Biblioteca** para inspeccionarla al instante en la web.

## Orquestación de Agentes (CLI)
```powershell
pnpm agents:doctor   # Verifica OpenCode, catálogo $0.00 (opencode/nvidia) y perfiles
pnpm agents models   # Lista modelos gratuitos activos con herramientas
pnpm agents:status   # Estado de trabajos aislados
```
