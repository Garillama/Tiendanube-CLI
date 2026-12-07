import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { StudioBridge, TiendanubeCliAction } from "../lib/bridge";

export type TerminalTab = {
  id: string;
  sessionId: string;
  title: string;
  cwd: string;
  running: boolean;
  exitCode: number | null;
  kind: "shell" | TiendanubeCliAction;
};

export type TerminalPaneHandle = {
  launchTiendanube: (action: TiendanubeCliAction) => Promise<void>;
  sendCommand: (command: string) => Promise<void>;
};

export const TerminalPane = forwardRef<TerminalPaneHandle, {
  bridge: StudioBridge;
  workspacePath: string;
  selectedAlias: string;
  selectedThemeId: string;
  selectedThemeTitle: string;
  onSessionFinished?: (action: TerminalTab["kind"], exitCode: number | null) => void;
  onRequestAction: (action: TiendanubeCliAction) => void;
}>(function TerminalPane(
  {
    bridge,
    workspacePath,
    selectedAlias,
    selectedThemeId,
    selectedThemeTitle,
    onSessionFinished,
    onRequestAction
  },
  ref
) {
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("");
  const [ptyError, setPtyError] = useState("");

  const containerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const instancesRef = useRef<Map<string, { term: Terminal; fit: FitAddon }>>(new Map());
  const tabsRef = useRef<TerminalTab[]>([]);
  const autoBootstrappedRef = useRef(false);
  const finishedCallbackRef = useRef(onSessionFinished);

  tabsRef.current = tabs;
  finishedCallbackRef.current = onSessionFinished;

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;

  const fitTab = useCallback((tabId: string) => {
    const instance = instancesRef.current.get(tabId);
    const tab = tabsRef.current.find((item) => item.id === tabId);
    if (!instance || !tab) return;
    try {
      instance.fit.fit();
      if (tab.running) {
        void bridge.ptyResize(tab.sessionId, instance.term.cols, instance.term.rows).catch(() => undefined);
      }
    } catch {
      // Ignorar en entornos sin canvas como jsdom
    }
  }, [bridge]);

  const mountTerminal = useCallback((tab: TerminalTab, element: HTMLDivElement | null) => {
    if (!element) {
      containerRefs.current.delete(tab.id);
      return;
    }
    containerRefs.current.set(tab.id, element);
    if (instancesRef.current.has(tab.id)) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 5000,
      fontFamily: "JetBrains Mono, Fira Code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.35,
      theme: {
        background: "#050b12",
        foreground: "#dce9f8",
        cursor: "#3b9eff",
        cursorAccent: "#050b12",
        selectionBackground: "rgba(59, 158, 255, 0.3)",
        black: "#0d1623",
        red: "#ff7b72",
        green: "#58d59b",
        yellow: "#e8c26d",
        blue: "#3b9eff",
        magenta: "#c695ff",
        cyan: "#66d9ef",
        white: "#dce9f8",
        brightBlack: "#556c86",
        brightRed: "#ffa198",
        brightGreen: "#7ee7b3",
        brightYellow: "#f5d78c",
        brightBlue: "#79c0ff",
        brightMagenta: "#d9b8ff",
        brightCyan: "#8be9fd",
        brightWhite: "#ffffff"
      }
    });

    const fit = new FitAddon();
    term.loadAddon(fit);

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      if (event.ctrlKey && event.shiftKey && event.code === "KeyC") {
        const selection = term.getSelection();
        if (selection) void navigator.clipboard?.writeText(selection).catch(() => undefined);
        return false;
      }
      if (event.ctrlKey && event.shiftKey && event.code === "KeyV") {
        void navigator.clipboard?.readText().then((text) => {
          if (text) void bridge.ptyWrite(tab.sessionId, text).catch(() => undefined);
        }).catch(() => undefined);
        return false;
      }
      return true;
    });

    try {
      term.open(element);
      fit.fit();
      term.focus();
    } catch {
      // jsdom en pruebas unitarias
    }

    term.onData((data) => {
      const current = tabsRef.current.find((item) => item.id === tab.id);
      if (current?.running) {
        void bridge.ptyWrite(current.sessionId, data).catch(() => undefined);
      }
    });

    instancesRef.current.set(tab.id, { term, fit });
  }, [bridge]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void bridge.onPtyOutput((event) => {
      const target = tabsRef.current.find((item) => item.sessionId === event.sessionId);
      if (!target) return;
      const instance = instancesRef.current.get(target.id);
      if (event.chunk && instance) {
        instance.term.write(event.chunk);
      }
      if (!event.running) {
        setTabs((current) =>
          current.map((item) =>
            item.sessionId === event.sessionId
              ? { ...item, running: false, exitCode: event.exitCode }
              : item
          )
        );
        finishedCallbackRef.current?.(target.kind, event.exitCode);
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, [bridge]);

  useEffect(() => {
    const instances = instancesRef.current;
    return () => {
      for (const { term } of instances.values()) {
        term.dispose();
      }
      instances.clear();
    };
  }, []);

  useEffect(() => {
    if (!activeTab) return;
    fitTab(activeTab.id);
    const el = containerRefs.current.get(activeTab.id);
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fitTab(activeTab.id));
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeTab, fitTab]);

  const openShellTab = useCallback(async (customCwd?: string) => {
    const cwd = customCwd || workspacePath;
    if (!cwd) {
      setPtyError("Configura una carpeta raíz de workspace para abrir la terminal.");
      return;
    }
    setPtyError("");
    try {
      const info = await bridge.ptyStart({
        mode: "shell",
        workspacePath: cwd,
        cols: 110,
        rows: 30
      });
      const label = selectedAlias && selectedThemeId
        ? `${selectedAlias} · #${selectedThemeId}`
        : info.title;
      const newTab: TerminalTab = {
        id: info.sessionId,
        sessionId: info.sessionId,
        title: label,
        cwd: info.cwd,
        running: info.running,
        exitCode: info.exitCode,
        kind: "shell"
      };
      setTabs((current) => [...current, newTab]);
      setActiveTabId(newTab.id);
    } catch (error) {
      setPtyError(error instanceof Error ? error.message : "No se pudo abrir la terminal PTY");
    }
  }, [bridge, selectedAlias, selectedThemeId, workspacePath]);

  const launchTiendanube = useCallback(async (action: TiendanubeCliAction) => {
    if (!workspacePath) {
      setPtyError("Prepara una carpeta de trabajo antes de ejecutar Tiendanube CLI.");
      return;
    }
    setPtyError("");
    try {
      const info = await bridge.ptyStart({
        mode: "tiendanube",
        workspacePath,
        action,
        themeId: action === "login" ? undefined : selectedThemeId || undefined,
        alias: action === "login" ? undefined : selectedAlias || undefined,
        cols: 110,
        rows: 30
      });
      const newTab: TerminalTab = {
        id: info.sessionId,
        sessionId: info.sessionId,
        title: `tiendanube ${action}`,
        cwd: info.cwd,
        running: info.running,
        exitCode: info.exitCode,
        kind: action
      };
      setTabs((current) => [...current, newTab]);
      setActiveTabId(newTab.id);
    } catch (error) {
      setPtyError(error instanceof Error ? error.message : "No se pudo ejecutar Tiendanube CLI");
    }
  }, [bridge, selectedAlias, selectedThemeId, workspacePath]);

  const sendCommand = useCallback(async (command: string) => {
    if (activeTab?.running && activeTab.kind === "shell") {
      await bridge.ptyWrite(activeTab.sessionId, `${command}\r`);
      instancesRef.current.get(activeTab.id)?.term.focus();
      return;
    }
    await openShellTab();
  }, [activeTab, bridge, openShellTab]);

  useImperativeHandle(ref, () => ({
    launchTiendanube,
    sendCommand
  }), [launchTiendanube, sendCommand]);

  useEffect(() => {
    if (autoBootstrappedRef.current || !workspacePath) return;
    autoBootstrappedRef.current = true;
    void openShellTab(workspacePath);
  }, [openShellTab, workspacePath]);

  const closeTab = async (tab: TerminalTab) => {
    if (tab.running) {
      await bridge.ptyStop(tab.sessionId).catch(() => undefined);
    }
    instancesRef.current.get(tab.id)?.term.dispose();
    instancesRef.current.delete(tab.id);
    containerRefs.current.delete(tab.id);
    setTabs((current) => {
      const remaining = current.filter((item) => item.id !== tab.id);
      if (activeTabId === tab.id) {
        setActiveTabId(remaining[remaining.length - 1]?.id ?? "");
      }
      return remaining;
    });
  };

  const sendInterrupt = async () => {
    if (!activeTab?.running) return;
    await bridge.ptyWrite(activeTab.sessionId, "\x03").catch(() => undefined);
    instancesRef.current.get(activeTab.id)?.term.focus();
  };

  const copySelection = async () => {
    if (!activeTab) return;
    const text = instancesRef.current.get(activeTab.id)?.term.getSelection();
    if (text) await navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const pasteClipboard = async () => {
    if (!activeTab?.running) return;
    const text = await navigator.clipboard?.readText().catch(() => "");
    if (text) {
      await bridge.ptyWrite(activeTab.sessionId, text).catch(() => undefined);
      instancesRef.current.get(activeTab.id)?.term.focus();
    }
  };

  return (
    <section className="pty-pane" aria-label="Terminal PTY Tiendanube">
      <div className="pty-tabs-bar">
        <div className="pty-tabs-list" role="tablist" aria-label="Pestañas de terminal">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`pty-tab ${activeTab?.id === tab.id ? "is-active" : ""}`}
            >
              <button
                role="tab"
                aria-selected={activeTab?.id === tab.id}
                onClick={() => {
                  setActiveTabId(tab.id);
                  requestAnimationFrame(() => instancesRef.current.get(tab.id)?.term.focus());
                }}
              >
                <span className={`pty-dot ${tab.running ? "is-running" : ""}`} aria-hidden="true" />
                <span>{tab.title}</span>
              </button>
              <button
                className="pty-tab__close"
                aria-label={`Cerrar ${tab.title}`}
                onClick={() => void closeTab(tab)}
              >
                ×
              </button>
            </div>
          ))}
          <button
            className="pty-tab-add"
            onClick={() => void openShellTab()}
            disabled={!workspacePath}
            title="Abrir nueva pestaña de terminal en el workspace activo"
          >
            + Nueva terminal
          </button>
        </div>

        <div className="pty-quick-actions">
          <button
            className="tn-chip"
            onClick={() => void sendCommand("tiendanube auth list")}
            disabled={!workspacePath}
          >
            auth list
          </button>
          <button
            className="tn-chip"
            onClick={() => void sendCommand(`tiendanube theme list --alias ${selectedAlias}`)}
            disabled={!selectedAlias}
          >
            theme list
          </button>
          <button
            className="tn-chip tn-chip--accent"
            onClick={() => onRequestAction("pull")}
            disabled={!selectedAlias || !selectedThemeId}
          >
            theme pull
          </button>
          <button
            className="tn-chip tn-chip--accent"
            onClick={() => onRequestAction("watch")}
            disabled={!selectedAlias || !selectedThemeId}
          >
            theme watch
          </button>
          <button
            className="tn-chip"
            onClick={() => void copySelection()}
            disabled={!activeTab}
            title="Copiar selección (Ctrl+Shift+C)"
          >
            Copiar
          </button>
          <button
            className="tn-chip"
            onClick={() => void pasteClipboard()}
            disabled={!activeTab?.running}
            title="Pegar (Ctrl+Shift+V)"
          >
            Pegar
          </button>
          <button
            className="tn-chip tn-chip--warn"
            onClick={() => void sendInterrupt()}
            disabled={!activeTab?.running}
            title="Enviar Ctrl+C al proceso activo"
          >
            Ctrl+C
          </button>
          <button
            className="tn-chip"
            onClick={() => activeTab && instancesRef.current.get(activeTab.id)?.term.clear()}
            disabled={!activeTab}
          >
            Limpiar
          </button>
        </div>
      </div>

      <div className="pty-cwd-bar">
        <span>
          {selectedAlias ? `${selectedAlias}` : "sin tienda"}
          {selectedThemeTitle ? ` / ${selectedThemeTitle} (#${selectedThemeId})` : ""}
        </span>
        <code>{activeTab?.cwd || workspacePath || "Preparando carpeta…"}</code>
      </div>

      {ptyError && <p className="tn-inline-error" role="alert">{ptyError}</p>}

      <div className="pty-stage">
        {tabs.length ? (
          tabs.map((tab) => (
            <div
              key={tab.id}
              className={`pty-instance ${activeTab?.id === tab.id ? "is-visible" : ""}`}
            >
              <div
                className="pty-pane__xterm"
                ref={(el) => mountTerminal(tab, el)}
                onClick={() => instancesRef.current.get(tab.id)?.term.focus()}
              />
              {!tab.running && (
                <div className="pty-exited-bar">
                  <span>Proceso finalizado (código {tab.exitCode ?? 0})</span>
                  <button className="tn-btn tn-btn--primary" onClick={() => void openShellTab(tab.cwd)}>
                    Abrir nueva shell aquí
                  </button>
                </div>
              )}
            </div>
          ))
        ) : (
          <div className="pty-empty">
            <p>Preparando terminal PTY…</p>
            <button className="tn-btn tn-btn--primary" onClick={() => void openShellTab()} disabled={!workspacePath}>
              Iniciar terminal en {workspacePath || "workspace"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
});
