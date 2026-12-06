# Arquitectura Multiagente de LidarMapper

Este proyecto opera bajo una jerarquía estricta de **3 niveles** descrita en detalle en [docs/AGENTS_ARCHITECTURE.md](docs/AGENTS_ARCHITECTURE.md) y [ROADMAP.md](ROADMAP.md).

## 1. Niveles y Responsabilidades

1. **Nivel 1 — Orchestrator (Modelo de Planificación)**
   - Define la arquitectura, resuelve dudas de diseño con el usuario y descompone cada fase del roadmap en **Work Orders** pequeños con archivos exactos y criterios de aceptación.
   - Revisa el progreso y valida desviaciones cuando el Modelo Asignado devuelve el control (`enter_plan_mode`).

2. **Nivel 2 — Modelo Asignado (Ejecutor e Integrador Operativo)**
   - Ejecuta el plan aprobado paso a paso.
   - Gestiona infraestructura y comandos locales (`docker`, `pnpm`, `prisma`, `git`, suites de test).
   - Delega la construcción o análisis de piezas acotadas a los **subagentes gratuitos de OpenCode** mediante `pnpm agents ...` (`node tools/agents/lidar-agents.mjs`).
   - **Nunca integra a ciegas**: antes de `integrate`, inspecciona `status <jobId> --full` (`report.md` y `changes.diff`), ejecuta `preflight <jobId>` y `verify --job <jobId>`.
   - Si un subagente devuelve `BLOQUEADO:` o requiere una decisión fuera del plan, llama a `enter_plan_mode` para consultar al Orchestrator.

3. **Nivel 3 — Subagentes Gratuitos OpenCode (`$0.00` estricto: `opencode/*` + `nvidia/*`)**
   - Especialistas disponibles: `backend`, `web3d`, `ios`, `qa`, `research`, `review`.
   - Trabajan en **copias aisladas** (`.local/agent-jobs/<jobId>/attempts/<nn>/workspace`) sin shell, sin subagentes anidados y con permiso `edit` limitado exclusivamente a la lista exacta de `--files`.
   - **Prohibido usar modelos de pago o routers automáticos de terceros (`kilo/*`, `openai/*`, etc.) como constructores.** El motor rechaza cualquier coste `> 0`.

## 2. Reglas de Delegación y Paralelismo

- Usa `delegate` secuencial cuando una tarea dependa del resultado o contratos de otra.
- Usa `pair` para lanzar **dos encargos independientes en paralelo** únicamente cuando sus listas `--files` sean **exactas y completamente disjuntas** (p. ej., `backend` en `apps/api/...` y `web3d` en `apps/web/...` sobre un contrato `packages/shared` ya integrado).
- Para lectura o auditoría sin cambios usa `research` o `review` (sin `--files`).
- Para consultar los comandos exactos del CLI y formatos de orden, activa la skill `.agents/skills/lidar-orchestration/SKILL.md`.

## 3. Invariantes Técnicos del Proyecto

- **Convención espacial 3D**: Sistema mano derecha `Y-up`, escala métrica real (`1 unidad = 1 metro`), ARKit con `worldAlignment = .gravityAndHeading` (`-Z` al Norte), compatible 1:1 con glTF 2.0 (`.glb`) y Three.js.
- **Compilación iOS desde Windows sin Mac ni cuenta de pago**: Todo el proyecto iOS se mantiene declarativo en `apps/ios/project.yml` (XcodeGen) para compilar `.ipa` sin firma en GitHub Actions (`macos-15`). **Prohibido** añadir *entitlements* de cuentas Apple Developer de pago (`aps-environment`, iCloud, Associated Domains, App Groups).
- **Red y seguridad**: Acceso por LAN o Tailscale protegido con JWT; nunca versionar `.env` reales ni artefactos `.local/`.
