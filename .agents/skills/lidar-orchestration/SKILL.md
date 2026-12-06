---
name: lidar-orchestration
description: >-
  Use this skill when the Modelo Asignado (Executor) needs to delegate tasks to zero-cost
  OpenCode/NVIDIA subagents, run parallel disjoint pairs, inspect isolated diffs, verify
  changes, or integrate completed work orders in LidarMapper.
---

# Orquestación de Subagentes Gratuitos (`pnpm agents`)

El CLI `tools/agents/lidar-agents.mjs` gestiona copias aisladas en `.local/agent-jobs/` y selecciona automáticamente modelos `$0.00` activos con herramientas de `opencode/*` y `nvidia/*` (intercalando proveedores en los reintentos).

## Comandos principales

```powershell
# 1. Diagnóstico de binario OpenCode, catálogo $0.00 y perfiles locales
pnpm agents:doctor

# 2. Listar modelos $0.00 disponibles (general o ordenados para un rol)
pnpm agents models --refresh
pnpm agents models --role backend

# 3. Delegar un encargo constructor (requiere --files exactos, sin comodines)
pnpm agents delegate --role backend --files packages/shared/src/zone.ts,packages/shared/src/index.ts --task @tmp_order.md

# 4. Delegar investigación o revisión (solo lectura, sin --files)
pnpm agents delegate --role research --task "Analiza las rutas existentes en apps/api"
pnpm agents delegate --role review --task "Audita invariantes Y-up y JWT en apps/api/src/routes/zones.ts"

# 5. Ejecutar dos encargos paralelos disjuntos (ej. orders.json)
pnpm agents pair --file .local/orders.json --background

# 6. Inspeccionar estado, informe completo y diff antes de integrar
pnpm agents:status
pnpm agents status <jobId> --full

# 7. Verificar conflictos de hashes, sintaxis, typecheck y guardias iOS en la copia aislada
pnpm agents preflight <jobId>
pnpm agents verify --job <jobId> --suite quick

# 8. Integrar al repositorio vivo (ejecuta preflight obligatorio antes de copiar)
pnpm agents integrate <jobId>
```

## Formato de archivo para `pair --file`

```json
[
  {
    "role": "backend",
    "files": ["apps/api/src/routes/zones.ts"],
    "task": "Implementa GET/POST /api/zones usando los contratos de @lidar-mapper/shared..."
  },
  {
    "role": "qa",
    "files": ["apps/api/test/zones.test.ts"],
    "task": "Crea pruebas Vitest contra el contrato ZoneSchema en @lidar-mapper/shared..."
  }
]
```

## Plantilla recomendada para `--task`

1. **Objetivo concreto** (1-2 frases).
2. **Contexto mínimo**: rutas de contratos/archivos que debe leer (nunca pegues historiales de chat ni archivos completos).
3. **Criterios de aceptación**: tipos, validaciones, manejo de errores o invariantes (`Y-up`, métrico, sin entitlements de pago).
4. **Exclusiones**: qué no debe tocar ni asumir.

## Árbol de decisión tras `status <jobId> --full`

- **`completed`**: Lee `report` y `diff` completos -> ejecuta `verify --job <jobId> --suite quick` (o `full`) -> si pasa, ejecuta `integrate <jobId>`.
- **`blocked_needs_decision`**: El subagente devolvió `BLOQUEADO:`. No reintentes a ciegas; llama a `enter_plan_mode` para que el Orchestrator resuelva la duda.
- **`scope_violation`**: El modelo intentó tocar archivos fuera de `--files`. No intentes integrar; revisa si faltó un archivo en `--files` o re-delega con instrucciones más claras.
- **`pricing_error`**: Aborto automático por reporte de coste `> 0`. El modelo queda penalizado 24h en `health.json`. Re-delega sin `--model` fijo.
- **`models_exhausted`**: Todos los modelos gratuitos de `opencode` y `nvidia` fallaron o están en cooldown. Conserva el trabajo y comunica el bloqueo al Orchestrator/usuario; nunca uses un modelo de pago.
