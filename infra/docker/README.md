# Infraestructura Docker (`infra/docker`)

Contiene la definición de servicios locales en `docker-compose.yml` para soportar el desarrollo y despliegue del servidor web.

## Servicios previstos
- **PostgreSQL 16**: base de datos relacional para usuarios, zonas georreferenciadas, mediciones y anotaciones 3D.
- **MinIO**: almacenamiento de objetos compatible con S3 para almacenar modelos `.glb` / `.obj`, miniaturas y fotografías de anotaciones, con creación automática de buckets al arrancar.
