import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { PtySessionInfo, StudioBridge, TiendanubeCliAction } from "../lib/bridge";

export function TerminalPane({
  bridge,
  workspacePath,
  selectedAlias,
  selectedThemeId,
  activeCliSessionLines,
  onStartTiendanubeAction
}: {
  bridge: StudioBridge;
  workspacePath: string;
  selectedAlias: string;
  selectedThemeId: string;
  activeCliSessionLines: string[];
  onStartTiendanubeAction: (action: TiendanubeCliAction) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [ptySession, setPtySession] = useState<PtySessionInfo | null>(null);
  const [ptyError, setPtyError] = useState("");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 12,
      theme: {
        background: "#050b12",
        foreground: "#cde2f7",
        cursor: "#2589ff",
        selectionBackground: "rgba(37, 137, 255, 0.35)"
      }
    });
    const fit = new FitAddon();
    term.loadAddon(fit);

    try {
      term.open(container);
      fit.fit();
    } catch {
      // jsdom en pruebas no implementa canvas completo
    }

    term.writeln("\x1b[34mTIENDANUBE CLI STUDIO · Terminal PTY\x1b[0m");
    term.writeln("Usa los botones superiores para abrir una shell en el tema o ejecutar tiendanube.");

    const disposableData = term.onData((data) => {
      if (sessionIdRef.current) {
        void bridge.ptyWrite(sessionIdRef.current, data).catch(() => undefined);
      }
    });

    const onResize = () => {
      try {
        fit.fit();
        if (sessionIdRef.current) {
          void bridge.ptyResize(sessionIdRef.current, term.cols, term.rows).catch(() => undefined);
        }
      } catch {
        // noop
      }
    };
    window.addEventListener("resize", onResize);

    terminalRef.current = term;
    fitRef.current = fit;

    let unlisten: (() => void) | undefined;
    void bridge.onPtyOutput((event) => {
      if (event.sessionId !== sessionIdRef.current) return;
      if (event.chunk) term.write(event.chunk);
      if (!event.running) {
        setPtySession((current) => (current ? { ...current, running: false, exitCode: event.exitCode } : null));
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      window.removeEventListener("resize", onResize);
      disposableData.dispose();
      unlisten?.();
      term.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [bridge]);

  const startShell = async () => {
    if (!workspacePath) {
      setPtyError("Selecciona primero una tienda y plantilla para preparar la carpeta local.");
      return;
    }
    setPtyError("");
    try {
      const cols = terminalRef.current?.cols ?? 100;
      const rows = terminalRef.current?.rows ?? 28;
      const session = await bridge.ptyStart({
        mode: "shell",
        workspacePath,
        cols,
        rows
      });
      sessionIdRef.current = session.sessionId;
      setPtySession(session);
      terminalRef.current?.clear();
      terminalRef.current?.focus();
    } catch (error) {
      setPtyError(error instanceof Error ? error.message : "No se pudo abrir la terminal PTY");
    }
  };

  const stopPty = async () => {
    if (!ptySession) return;
    try {
      const stopped = await bridge.ptyStop(ptySession.sessionId);
      setPtySession(stopped);
    } catch (error) {
      setPtyError(error instanceof Error ? error.message : "No se pudo detener la terminal");
    }
  };

  return (
    <section className="pty-pane" aria-label="Terminal PTY Tiendanube">
      <header className="pty-pane__toolbar">
        <div>
          <strong>Terminal interactiva</strong>
          <span>{ptySession?.running ? `PTY activo · ${ptySession.title}` : workspacePath || "Sin workspace activo"}</span>
        </div>
        <div className="pty-pane__actions">
          <button className="tn-btn tn-btn--primary" onClick={() => void startShell()} disabled={!workspacePath}>
            Abrir shell en el tema
          </button>
          {ptySession?.running && (
            <button className="tn-btn tn-btn--danger" onClick={() => void stopPty()}>
              Detener PTY
            </button>
          )}
          <button
            className="tn-btn"
            onClick={() => onStartTiendanubeAction("pull")}
            disabled={!selectedAlias || !selectedThemeId}
          >
            theme pull
          </button>
          <button
            className="tn-btn"
            onClick={() => onStartTiendanubeAction("watch")}
            disabled={!selectedAlias || !selectedThemeId}
          >
            theme watch
          </button>
        </div>
      </header>

      {ptyError && <p className="tn-inline-error" role="alert">{ptyError}</p>}

      <div className="pty-pane__xterm" ref={containerRef} />

      {activeCliSessionLines.length > 0 && (
        <section className="pty-pane__cli-log" aria-label="Ultima salida de Tiendanube CLI">
          <header>Última salida Tiendanube CLI</header>
          <pre role="log" aria-live="polite">{activeCliSessionLines.slice(-40).join("\n")}</pre>
        </section>
      )}
    </section>
  );
}
