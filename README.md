# LidarMapper

Plataforma para **escanear zonas 3D con el sensor LiDAR del iPhone**, almacenarlas y georreferenciarlas en un **servidor web propio**, y visualizarlas, medirlas y anotarlas desde el navegador.

## Características principales
- **App iOS nativa (`apps/ios`)**: SwiftUI + ARKit (`.meshWithClassification`, `.gravityAndHeading`) + CoreLocation, con muestreo de color, exportación local a `.glb` y cola offline. Compilada en la nube con GitHub Actions (`macos-15` + XcodeGen) para instalar desde Windows mediante **Sideloadly / AltStore / SideStore** sin necesidad de Mac ni cuenta Apple Developer de pago.
- **Servidor Web (`apps/api`)**: Fastify + TypeScript + Prisma + PostgreSQL 16 + MinIO (almacenamiento S3 local) + `@gltf-transform` para validación y metadatos espaciales, protegido con JWT para uso por **LAN o Tailscale**.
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
- **Docker Desktop** (para PostgreSQL 16 y MinIO)
- **Git**
- **Tailscale** *(opcional, recomendado para conectar el iPhone fuera de la red local)*
- **Sideloadly** o **AltStore / SideStore** *(para instalar el `.ipa` compilado por GitHub Actions en el iPhone)*

## Documentación
- [Roadmap del Proyecto](ROADMAP.md)
- [Arquitectura Técnica](docs/ARCHITECTURE.md)
- [Arquitectura de Agentes (3 Niveles)](docs/AGENTS_ARCHITECTURE.md)
- [Reglas de Orquestación](AGENTS.md)

## Orquestación de Agentes (CLI)
```powershell
pnpm agents:doctor   # Verifica OpenCode, catálogo $0.00 (opencode/nvidia) y perfiles
pnpm agents models   # Lista modelos gratuitos activos con herramientas
pnpm agents:status   # Estado de trabajos aislados
```
