# GitHub Actions Workflows

Workflows de integración continua previstos para el repositorio:

- **`ios-build.yml`**: ejecutado en `macos-15`, instala XcodeGen, genera el `.xcodeproj` a partir de `apps/ios/project.yml`, compila `LidarMapper` sin firma (`CODE_SIGNING_ALLOWED=NO`) y publica `LidarMapper-unsigned.ipa` como artefacto para su instalación con Sideloadly / AltStore / SideStore.
- **`ci-typescript.yml`**: verificación de tipos (`typecheck`), *lint* y compilación (`build`) para `packages/shared`, `apps/api` y `apps/web`.
