# Tiendanube-CLI

Estudio de escritorio local tipo Orca enfocado exclusivamente en el **CLI oficial de Tiendanube (`>= 3.x`)**, sin Docker, sin PostgreSQL ni Redis externos y sin conectores ajenos.

## Características principales

- **100% Local-First (Tauri 2 + Rust + SQLite + React/TypeScript):** toda la persistencia de sesiones, configuración y credenciales locales vive en tu dispositivo.
- **Integración nativa con Tiendanube CLI 3+:**
  - Detección de versión y soporte multi-tienda.
  - Apertura del Portal Partner y conexión mediante `tiendanube auth login --no-link`.
  - Explorador de tiendas autorizadas (`auth list --json`) y plantillas (`theme list --json --alias`) con badge accesible **`LIVE` / `NO LIVE`**, tipo (`ipanema` / `clasica`), `fork` y `archivada`.
  - Preparación aislada de workspaces `<workspace>/<alias>/theme-<id>`.
  - Acciones protegidas con confirmación humana explícita: `theme pull`, `theme fork` y `theme watch` (con detención segura y limpieza de procesos hijos al cerrar).
- **Terminal PTY real (`portable-pty` + `xterm.js`):** salida ANSI completa, prompts interactivos y control de sesión en vivo.
- **Chat tipo Orca con agentes locales o API Key:**
  - **CLIs locales oficiales:** detección, consentimiento explícito y login oficial de `codex`, `claude` y `agy` (Antigravity) sin copiar tokens ni autoaprobar publicaciones.
  - **API Key directa:** perfiles OpenAI y Anthropic con clave cifrada localmente mediante AES-256-GCM en el almacén local de la aplicación.
  - **Hilos persistentes en SQLite** ligados a cada `(tienda, plantilla)`.
- **Inspector de archivos y Diff Git local:** explora los archivos del tema (ocultando `.git`, `.nuvem`, `node_modules`, credenciales y symlinks) y revisa cambios con `git status` / `git diff` antes de iniciar `watch`.

## Política de seguridad local

- Ningún comando usa shell libre ni interpolación de argumentos.
- Todas las rutas del workspace se validan de forma canónica dentro de la carpeta raíz autorizada.
- Ningún agente ni acción automática inicia `watch`, hace `fork` o publica cambios sin confirmación humana explícita.
- Las API keys se cifran localmente con AES-256-GCM (`0600`) y nunca se envían al frontend.

## Requisitos

- **Node.js** `>= 24.22.1` (requerido por Tiendanube CLI multi-tienda)
- **pnpm** `>= 9`
- **Tiendanube CLI** `>= 3.0.0`
- **Rust estable + Cargo** y dependencias de sistema de **Tauri 2** (en Linux: WebKitGTK 4.1)
- **Git** (para inspección de cambios en el workspace del tema)

## Primeros pasos

```bash
pnpm install
pnpm run doctor
pnpm desktop:dev
```

## Instalar en tu equipo (lanzador + comando de terminal)

```bash
pnpm install:app
```

Después de instalar, puedes abrirla desde tu menú de aplicaciones (**Tiendanube CLI Studio**) o directamente desde tu terminal:

```bash
tiendanube-studio
# o apuntando a una carpeta existente de tiendas:
tiendanube-studio /ruta/a/tus-tiendas
```
