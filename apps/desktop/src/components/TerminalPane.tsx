import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { StudioBridge, TiendanubeCliAction } from "../lib/bridge";
import { Icon } from "./Icons";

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
  openShell: () => Promise<void>;
  sendCommand: (command: string) => Promise<void>;
};

export const TerminalPane = forwardRef<TerminalPaneHandle, {
  bridge: StudioBridge;
  workspacePath: string;
  autoStartReady: boolean;
  selectedAlias: string;
  selectedThemeId: string;
  selectedThemeTitle: string;
  onSessionFinished?: (action: TerminalTab["kind"], exitCode: number | null) => void;
  onRequestAction: (action: TiendanubeCliAction) => void;
  onHideTerminal?: () => void;
}>(function TerminalPane(
  {
    bridge,
    workspacePath,
    autoStartReady,
    selectedAlias,
    selectedThemeId,
    selectedThemeTitle,
    onSessionFinished,
    onRequestAction,
    onHideTerminal
  },
  ref
) {
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("");
  const [listenerReady, setListenerReady] = useState(false);
  const [ptyError, setPtyError] = useState("");

  const containerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const instancesRef = useRef<Map<string, { term: Terminal; fit: FitAddon }>>(new Map());
  const pendingOutputRef = useRef<Map<string, string[]>>(new Map());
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
      // jsdom sin canvas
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
      cursorWidth: 2,
      scrollback: 6000,
      fontFamily: "JetBrains Mono, Fira Code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.4,
      letterSpacing: 0.2,
      theme: {
        background: "#05070b",
        foreground: "#e2eaf4",
        cursor: "#2b8eff",
        cursorAccent: "#05070b",
        selectionBackground: "rgba(43, 142, 255, 0.28)",
        black: "#10141c",
        red: "#ff7b72",
        green: "#34d399",
        yellow: "#f5b942",
        blue: "#3b9eff",
        magenta: "#c695ff",
        cyan: "#38bdf8",
        white: "#dce6f2",
        brightBlack: "#5b687c",
        brightRed: "#ffa198",
        brightGreen: "#6ee7b7",
        brightYellow: "#fcd34d",
        brightBlue: "#7dd3fc",
        brightMagenta: "#e2c6ff",
        brightCyan: "#7dd3fc",
        brightWhite: "#ffffff"
      }
    });

    const fit = new FitAddon();
    term.loadAddon(fit);

    term.onData((data) => {
      void bridge.ptyWrite(tab.sessionId, data).catch(() => undefined);
    });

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
      const buffered = pendingOutputRef.current.get(tab.sessionId);
      if (buffered?.length) {
        for (const chunk of buffered) {
          term.write(chunk);
        }
        pendingOutputRef.current.delete(tab.sessionId);
      }
      term.focus();
    } catch {
      // jsdom
    }

    instancesRef.current.set(tab.id, { term, fit });
  }, [bridge]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void bridge.onPtyOutput((event) => {
      const target = tabsRef.current.find((item) => item.sessionId === event.sessionId);
      const instance = target ? instancesRef.current.get(target.id) : undefined;
      if (event.chunk) {
        if (instance) {
          instance.term.write(event.chunk);
        } else {
          const list = pendingOutputRef.current.get(event.sessionId) ?? [];
          list.push(event.chunk);
          pendingOutputRef.current.set(event.sessionId, list);
        }
      }
      if (!event.running && target) {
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
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;
      setListenerReady(true);
    }).catch(() => {
      if (active) setListenerReady(true);
    });

    return () => {
      active = false;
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
      setPtyError("Configura una carpeta raíz de workspace para iniciar la terminal.");
      return null;
    }
    setPtyError("");
    try {
      const info = await bridge.ptyStart({
        mode: "shell",
        workspacePath: cwd,
        cols: 112,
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
      return newTab;
    } catch (error) {
      setPtyError(error instanceof Error ? error.message : "No se pudo abrir la terminal PTY");
      return null;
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
        cols: 112,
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
    const existingShell = tabsRef.current.find((tab) => tab.running && tab.kind === "shell");
    if (existingShell) {
      setActiveTabId(existingShell.id);
      await bridge.ptyWrite(existingShell.sessionId, `${command}\r`);
      requestAnimationFrame(() => instancesRef.current.get(existingShell.id)?.term.focus());
      return;
    }
    const created = await openShellTab();
    if (created) {
      await bridge.ptyWrite(created.sessionId, `${command}\r`);
    }
  }, [activeTab, bridge, openShellTab]);

  useImperativeHandle(ref, () => ({
    launchTiendanube,
    openShell: async () => { await openShellTab(); },
    sendCommand
  }), [launchTiendanube, openShellTab, sendCommand]);

  useEffect(() => {
    if (autoBootstrappedRef.current || !listenerReady || !autoStartReady || !workspacePath) return;
    autoBootstrappedRef.current = true;
    void openShellTab(workspacePath);
  }, [autoStartReady, listenerReady, openShellTab, workspacePath]);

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

  const cwdOutOfSync = Boolean(activeTab?.running && activeTab.kind === "shell" && workspacePath && activeTab.cwd !== workspacePath);

  return (
    <section className="pty-shell" aria-label="Terminal PTY Tiendanube">
      <header className="pty-tabbar">
        <div className="pty-tabs" role="tablist" aria-label="Sesiones de terminal">
          {tabs.map((tab) => (
            <div key={tab.id} className={`pty-tab ${activeTab?.id === tab.id ? "is-active" : ""}`}>
              <button
                role="tab"
                aria-selected={activeTab?.id === tab.id}
                onClick={() => {
                  setActiveTabId(tab.id);
                  requestAnimationFrame(() => instancesRef.current.get(tab.id)?.term.focus());
                }}
              >
                <span className={`pty-dot ${tab.running ? "is-live" : ""}`} aria-hidden="true" />
                <span>{tab.title}</span>
              </button>
              <button
                className="pty-tab__close"
                aria-label={`Cerrar ${tab.title}`}
                onClick={() => void closeTab(tab)}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <button
            className="pty-add-btn"
            onClick={() => void openShellTab()}
            disabled={!workspacePath}
            aria-label="Nueva terminal"
            title="Nueva pestaña de terminal"
          >
            <Icon name="plus" />
          </button>
        </div>

        <div className="pty-tools">
          {cwdOutOfSync && (
            <button
              className="cmd-chip cmd-chip--accent"
              onClick={() => void sendCommand(`cd "${workspacePath}"`)}
              title={`Cambiar shell actual a ${workspacePath}`}
            >
              cd al tema
            </button>
          )}
          <button
            className="icon-btn"
            onClick={() => void copySelection()}
            disabled={!activeTab}
            aria-label="Copiar selección"
            title="Copiar selección (Ctrl+Shift+C)"
          >
            <Icon name="copy" />
          </button>
          <button
            className="icon-btn"
            onClick={() => void pasteClipboard()}
            disabled={!activeTab?.running}
            aria-label="Pegar"
            title="Pegar (Ctrl+Shift+V)"
          >
            <Icon name="paste" />
          </button>
          <button
            className="icon-btn icon-btn--warn"
            onClick={() => void sendInterrupt()}
            disabled={!activeTab?.running}
            aria-label="Enviar Ctrl+C"
            title="Interrumpir proceso (Ctrl+C)"
          >
            <Icon name="stop" />
          </button>
          <button
            className="icon-btn"
            onClick={() => activeTab && instancesRef.current.get(activeTab.id)?.term.clear()}
            disabled={!activeTab}
            aria-label="Limpiar terminal"
            title="Limpiar pantalla"
          >
            <Icon name="trash" />
          </button>
          {onHideTerminal && (
            <button
              className="btn-ghost pty-hide-btn"
              onClick={onHideTerminal}
              aria-label="Ocultar terminal"
              title="Ocultar terminal y mostrar agentes (Ctrl+`)"
            >
              <Icon name="eyeOff" />
              <span>Ocultar</span>
            </button>
          )}
        </div>
      </header>

      {ptyError && <p className="inline-alert inline-alert--error" role="alert">{ptyError}</p>}

      <div className="pty-canvas-wrap">
        {tabs.length ? (
          tabs.map((tab) => (
            <div key={tab.id} className={`pty-instance ${activeTab?.id === tab.id ? "is-visible" : ""}`}>
              <div
                className="pty-xterm"
                ref={(el) => mountTerminal(tab, el)}
                onClick={() => instancesRef.current.get(tab.id)?.term.focus()}
              />
              {!tab.running && (
                <div className="pty-exit-banner">
                  <span>Sesión finalizada (código {tab.exitCode ?? 0})</span>
                  <button className="btn-ghost" onClick={() => void openShellTab(tab.cwd)}>
                    Reiniciar shell
                  </button>
                </div>
              )}
            </div>
          ))
        ) : (
          <div className="pty-placeholder">
            <Icon name="terminal" />
            <p>Iniciando shell interactiva en {workspacePath || "tu workspace"}…</p>
            <button className="btn-primary" onClick={() => void openShellTab()} disabled={!workspacePath}>
              Abrir terminal
            </button>
          </div>
        )}
      </div>

      <footer className="pty-dock">
        <div className="pty-dock__meta">
          <span className="pty-dock__cwd" title={activeTab?.cwd || workspacePath}>
            {activeTab?.cwd || workspacePath || "—"}
          </span>
          {selectedThemeTitle && <small>{selectedAlias} / {selectedThemeTitle}</small>}
        </div>
        <div className="pty-dock__commands">
          <button className="cmd-chip" onClick={() => void sendCommand("tiendanube auth list")} disabled={!workspacePath}>
            <span>$</span> auth list
          </button>
          <button className="cmd-chip" onClick={() => void sendCommand(`tiendanube theme list --alias ${selectedAlias}`)} disabled={!selectedAlias}>
            <span>$</span> theme list
          </button>
          <button className="cmd-chip" onClick={() => void sendCommand("git status -s")} disabled={!workspacePath}>
            <span>$</span> git status
          </button>
          <button className="cmd-chip cmd-chip--accent" onClick={() => onRequestAction("pull")} disabled={!selectedAlias || !selectedThemeId}>
            theme pull
          </button>
          <button className="cmd-chip cmd-chip--accent" onClick={() => onRequestAction("watch")} disabled={!selectedAlias || !selectedThemeId}>
            theme watch
          </button>
        </div>
      </footer>
    </section>
  );
});
