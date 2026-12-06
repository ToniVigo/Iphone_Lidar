# Infraestructura Docker (`infra/docker`)

Contiene la definición de servicios locales en `docker-compose.yml` para soportar el desarrollo y despliegue del servidor web.

## Servicios incluidos
- **PostgreSQL 16 (`postgres:16-alpine`)**: base de datos relacional en el puerto `5432` para usuarios, zonas georreferenciadas, mediciones y anotaciones 3D.
- **RustFS (`rustfs/rustfs:latest`)**: almacenamiento de objetos compatible con S3 (API S3 en el puerto `9000` y consola web en el puerto `9001`). Al iniciar el servidor, `ensureBuckets()` en `apps/api/src/lib/storage.ts` crea de forma idempotente los buckets `lidar-models` y `lidar-attachments`.
