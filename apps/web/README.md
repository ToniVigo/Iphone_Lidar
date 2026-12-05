# `@lidar-mapper/web`

Plataforma web en **React + Vite + TypeScript** para explorar, medir y anotar zonas mapeadas.

## Responsabilidades previstas
- **Catálogo y carga manual**: listado de zonas y subida de ficheros `.glb` / `.obj` desde escritorio para desarrollo y pruebas sin depender del iPhone.
- **Mapa 2D GPS (`MapLibre GL JS`)**: visualización cartográfica de zonas georreferenciadas y su rumbo norte.
- **Visor 3D interactivo (`@react-three/fiber` + `three-mesh-bvh`)**: modos de cámara Órbita y Primera Persona (WASD + ratón), estilos de renderizado, iluminación y grilla métrica.
- **Mediciones y POIs 3D**: cálculo de distancias punto a punto, áreas poligonales y anotaciones ancladas con imágenes adjuntas.
