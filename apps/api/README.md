# `@lidar-mapper/api`

Servidor backend basado en **Fastify** + **TypeScript**.

## Responsabilidades previstas
- Autenticación JWT y gestión del usuario administrador inicial.
- Persistencia relacional con **Prisma** y **PostgreSQL 16** (zonas, activos de escaneo, mediciones 3D, anotaciones y adjuntos).
- Almacenamiento S3 compatible con **MinIO** para modelos `.glb` / `.obj`, miniaturas y fotografías adjuntas a puntos de interés.
- Pipeline de validación, extracción de metadatos (*bounding box*, conteo de vértices/triángulos) y optimización opcional de modelos con `@gltf-transform`.
