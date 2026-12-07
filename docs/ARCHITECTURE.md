# Arquitectura de Tiendanube-CLI

## Principio rector

`Tiendanube-CLI` es un fork minimalista y local-first de `Aplicacion-IA-tiendanube` dedicado exclusivamente a trabajar con **Tiendanube CLI (`>= 3.x`)** en una interfaz de escritorio **tipo Orca**, sin Docker, PostgreSQL externo, Redis ni conectores de terceros ajenos.

## Capas

1. **Frontend (`apps/desktop/src`, React 19 + TypeScript + Vite + xterm.js)**
   - Ventana única tipo IDE/Estudio con tres paneles principales y barra de estado.
   - **Explorador izquierdo:** tiendas autorizadas, plantillas (`LIVE` / `NO LIVE`, `ipanema` / `clasica`), hilos de sesión persistidos por plantilla.
   - **Espacio central:** alternancia fluida entre **Chat de Agente** y **Terminal PTY en vivo** (`xterm.js`).
   - **Inspector derecho:** árbol de archivos seguro y visor de **Cambios / Diff Git** local.

2. **Host Nativo (`apps/desktop/src-tauri/src`, Rust + Tauri 2)**
   - `tiendanube.rs`: detección de CLI, `auth list --json`, `auth login --no-link`, `theme list --json --alias`, preparación de carpetas `<workspace>/<alias>/theme-<id>`, `theme pull`, `theme fork`, `theme watch` y detención segura.
   - `pty.rs`: sesiones PTY reales (`portable-pty`) con emisión de eventos en tiempo real al frontend y redimensionado de terminal.
   - `workspace.rs`: canonicalización de rutas, listado seguro de archivos (excluyendo `.git`, `.nuvem`, `node_modules`, symlinks y archivos sensibles), `git status` y `git diff`.
   - `agents.rs`: detección y login oficial de CLIs locales (`codex`, `claude`, `agy`), además de ejecución de turnos de chat por CLI local o por API HTTP directa (OpenAI / Anthropic).
   - `storage.rs`: base SQLite embebida (`rusqlite`) + almacén local cifrado con AES-256-GCM y clave maestra de dispositivo (`0600`) para API keys y perfiles de modelo.

## Seguridad

- Sin `shell` en `std::process::Command` ni interpolación de argumentos.
- Todas las acciones mutantes de Tiendanube (`pull`, `fork`, `watch`) requieren confirmación humana explícita.
- Ningún secreto sale hacia el frontend ni hacia archivos exportados.
