# Arquitectura de Agentes de 3 Niveles — LidarMapper

## 1. Visión General

Para maximizar la calidad arquitectónica y mantener un **coste operativo mínimo** al construir la app iOS LiDAR, el servidor Fastify y el visor 3D Web, `LidarMapper` utiliza una arquitectura de **3 niveles** autocontenida en `D:\lidar-mapper`:

```mermaid
flowchart TB
    User["Usuario (Toni)"] <-->|"Requisitos, dudas y aprobacion"| Orchestrator["Nivel 1: Orchestrator / Arquitecto Jefe (Plan Mode)"]
    Orchestrator -->|"Plan estructurado y Work Orders"| Executor["Nivel 2: Modelo Asignado / Integrador (Execution Mode)"]
    Executor -->|"Escala bloqueos y plan review"| Orchestrator

    Executor -->|"pnpm agents delegate / pair"| Runner["Motor Node.js (tools/agents/lidar-agents.mjs)"]
    Runner -->|"Copia aislada + OPENCODE_CONFIG_CONTENT ($0.00)"| Workers["Nivel 3: Subagentes Gratuitos OpenCode (opencode/* + nvidia/*)"]

    subgraph Specialists["Especialistas Nivel 3 (Copias Aisladas sin Shell)"]
        W1["lidar-backend (Shared Zod, Fastify, Prisma, MinIO)"]
        W2["lidar-web3d (React, R3F, BVH, MapLibre)"]
        W3["lidar-ios (SwiftUI, ARKit LiDAR, GLB, XcodeGen)"]
        W4["lidar-qa (Vitest, Fixtures GLB sinteticos)"]
        W5["lidar-research (Solo lectura)"]
        W6["lidar-review (Auditoria diff solo lectura)"]
    end

    Workers --- Specialists
    Workers -->|"report.md + changes.diff"| Executor
    Executor -->|"status --full -> preflight -> verify -> integrate"| Repo[("Repositorio Vivo D:\lidar-mapper")]
```

---

## 2. Especialistas y Colas de Modelos `$0.00`

El selector (`tools/agents/lib/catalog.mjs`) consulta en vivo `opencode api get /api/model` y **solo admite** modelos de los proveedores `opencode` y `nvidia` que tengan:
- `enabled: true` y `status: "active"`
- `cost` igual a `0` en todos los tramos (`input`, `output`, `cache.read`, `cache.write`)
- `capabilities.tools === true` y entrada/salida de texto

Los modelos candidatos se ordenan por salud y afinidad al rol, **intercalando `opencode/*` y `nvidia/*`** para que ante un fallo o límite de cuota el reintento cambie automáticamente de proveedor:

| Perfil Local (`.opencode/agents/`) | Rol CLI | Modo | Especialidad en `LidarMapper` |
| :--- | :--- | :--- | :--- |
| `lidar-backend.md` | `backend` | Lectura/Edición acotada | `packages/shared` (Zod), `apps/api` (Fastify, Prisma, MinIO, JWT, `@gltf-transform`) |
| `lidar-web3d.md` | `web3d` | Lectura/Edición acotada | `apps/web` (React, `@react-three/fiber`, `three-mesh-bvh`, mediciones 3D, POIs, `MapLibre GL JS`) |
| `lidar-ios.md` | `ios` | Lectura/Edición acotada | `apps/ios` (SwiftUI, ARKit LiDAR, CoreLocation, exportador `.glb`, cola offline, `project.yml`, `ios-build.yml`) |
| `lidar-qa.md` | `qa` | Lectura/Edición acotada | Suites Vitest, fixtures binarios `.glb` sintéticos, pruebas de geometría y contratos |
| `lidar-research.md` | `research` | Solo lectura | Análisis de código/docs con citas exactas de archivo y línea |
| `lidar-review.md` | `review` | Solo lectura | Auditoría independiente de diffs, seguridad JWT/S3, `Y-up` métrico y guardia Apple ID gratuito |

---

## 3. Aislamiento, Seguridad y Garantías de Coste Cero

1. **Copia aislada por encargo (`.local/agent-jobs/<jobId>/`)**:
   - Se excluyen `.git`, `.local`, `node_modules`, artefactos de compilación y cualquier fichero `.env` real (solo se conserva `.env.example`).
   - Dentro de `baseline/` se inicializa un repositorio Git temporal para que OpenCode reconozca el *workspace* aislado como raíz sin escalar a `D:\lidar-mapper`.
2. **Permisos cerrados en tiempo de ejecución (`OPENCODE_CONFIG_CONTENT`)**:
   - `shell: deny`, `subagent: deny`, `question: deny`, `browser: deny`.
   - `edit: deny` por defecto, habilitando únicamente las rutas exactas pasadas en `--files` (en sus variantes POSIX y Windows).
   - Los subagentes auxiliares internos de OpenCode (`title`, `summary`, `compaction`) se fijan explícitamente al mismo modelo `$0.00` seleccionado.
3. **Verificación previa a la integración**:
   - Si el evento `step_finish` reporta `cost > 0`, el encargo se aborta inmediatamente con estado `pricing_error`.
   - `preflight` comprueba que los archivos en `D:\lidar-mapper` no hayan cambiado desde el snapshot `baseline`.
   - `verify` valida sintaxis JSON/ESM, ejecuta `pnpm typecheck` / `test` / `build` (enlazando temporalmente `node_modules` mediante *junction* de solo ejecución) y comprueba la ausencia de *entitlements* de pago en `apps/ios/`.
