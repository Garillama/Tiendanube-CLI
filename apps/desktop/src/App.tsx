import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { TiendanubeLogo } from "./TiendanubeLogo";
import { AgentsSettings } from "./components/AgentsSettings";
import { CodeViewerPane } from "./components/CodeViewerPane";
import { CommandPalette, type PaletteItem } from "./components/CommandPalette";
import { Icon } from "./components/Icons";
import { InspectorPane } from "./components/InspectorPane";
import { TerminalPane, type TerminalPaneHandle, type TerminalTab } from "./components/TerminalPane";
import {
  nativeBridge,
  type ChatMessage,
  type ChatSession,
  type LocalAgentKind,
  type LocalAgentStatus,
  type ModelProfile,
  type OrchestrationProgressEvent,
  type OrchestrationStrategy,
  type StudioBridge,
  type TiendanubeCliAction,
  type TiendanubeCliStatus,
  type TiendanubeStore,
  type TiendanubeTheme,
  type WorkspaceFileContent,
  type WorkspaceFileEntry,
  type WorkspaceGitStatus
} from "./lib/bridge";

type WorkspaceMode = "terminal" | "split" | "chat" | "agents";
type ChatExecutionMode = "single" | "orchestrate";
type OrchestrationPair = "agy-codex" | "codex-agy";

const agentShortNames: Record<LocalAgentKind, string> = {
  antigravity: "Antigravity (agy)",
  codex: "Codex (codex)",
  claude: "Claude Code"
};

function ThemePublicationBadge({ productive }: { productive: boolean }) {
  return (
    <span
      className={productive ? "live-tag live-tag--on" : "live-tag"}
      aria-label={productive ? "Plantilla publicada" : "Plantilla no publicada"}
      title={productive ? "Plantilla publicada en la tienda" : "Plantilla no publicada"}
    >
      <i aria-hidden="true" />
      {productive ? "LIVE" : "NO LIVE"}
    </span>
  );
}

export function App({ bridge = nativeBridge }: { bridge?: StudioBridge }) {
  const [mode, setMode] = useState<WorkspaceMode>("terminal");
  const [showExplorer, setShowExplorer] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [cliStatus, setCliStatus] = useState<TiendanubeCliStatus | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [editingRoot, setEditingRoot] = useState(false);
  const [rootDraft, setRootDraft] = useState("");

  const [stores, setStores] = useState<TiendanubeStore[]>([]);
  const [storesLoading, setStoresLoading] = useState(false);
  const [storesBooted, setStoresBooted] = useState(false);
  const [selectedAlias, setSelectedAlias] = useState("");

  const [themes, setThemes] = useState<TiendanubeTheme[]>([]);
  const [themesLoading, setThemesLoading] = useState(false);
  const [themesBooted, setThemesBooted] = useState(false);
  const [selectedThemeId, setSelectedThemeId] = useState("");
  const [themeWorkspacePath, setThemeWorkspacePath] = useState("");

  const [pendingAction, setPendingAction] = useState<TiendanubeCliAction | null>(null);
  const [authExpiredAlias, setAuthExpiredAlias] = useState("");
  const [cliError, setCliError] = useState("");

  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [previewFile, setPreviewFile] = useState<WorkspaceFileContent | null>(null);
  const [codeExpanded, setCodeExpanded] = useState(false);
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);

  const [profiles, setProfiles] = useState<ModelProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState("");
  const [agentStatuses, setAgentStatuses] = useState<LocalAgentStatus[]>([]);
  const [chatExecutionMode, setChatExecutionMode] = useState<ChatExecutionMode>("single");
  const [orchestrationStrategy, setOrchestrationStrategy] = useState<OrchestrationStrategy>("plan-implement-review");
  const [orchestrationPair, setOrchestrationPair] = useState<OrchestrationPair>("agy-codex");
  const [orchestrationProgress, setOrchestrationProgress] = useState<OrchestrationProgressEvent | null>(null);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState("");
  const skipMessagesLoadForRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const terminalRef = useRef<TerminalPaneHandle>(null);

  const selectedTheme = themes.find((item) => item.id === selectedThemeId);
  const enabledProfiles = profiles.filter((item) => item.enabled);
  const activeProfile = enabledProfiles.find((item) => item.id === activeProfileId) ?? enabledProfiles[0];
  const terminalVisible = mode === "terminal" || mode === "split";
  const chatVisible = mode === "chat" || mode === "split";

  const agyStatus = agentStatuses.find((item) => item.kind === "antigravity");
  const codexStatus = agentStatuses.find((item) => item.kind === "codex");
  const orchestrationReady = Boolean(
    agyStatus?.installed && agyStatus?.permissionGranted &&
    codexStatus?.installed && codexStatus?.permissionGranted
  );

  const toggleTerminalVisibility = useCallback(() => {
    setMode((current) => {
      if (current === "terminal" || current === "split") return "chat";
      if (current === "chat") return "split";
      return "terminal";
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setShowExplorer((prev) => !prev);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        setShowInspector((prev) => !prev);
      } else if ((event.ctrlKey || event.metaKey) && (event.key === "`" || event.code === "Backquote")) {
        event.preventDefault();
        toggleTerminalVisibility();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleTerminalVisibility]);

  const loadAgentStatuses = useCallback(async () => {
    try {
      setAgentStatuses(await bridge.localAgentStatuses());
    } catch {
      setAgentStatuses([]);
    }
  }, [bridge]);

  const loadProfiles = useCallback(async () => {
    try {
      const list = await bridge.modelProfilesList();
      setProfiles(list);
      const firstEnabled = list.find((item) => item.enabled);
      setActiveProfileId((current) =>
        list.some((item) => item.id === current && item.enabled) ? current : firstEnabled?.id ?? ""
      );
    } catch {
      setProfiles([]);
    }
  }, [bridge]);

  const loadStores = useCallback(async () => {
    setStoresLoading(true);
    setCliError("");
    try {
      const next = await bridge.stores();
      setStores(next);
      setSelectedAlias((current) =>
        next.some((s) => s.alias === current)
          ? current
          : next.find((s) => s.isDefault)?.alias || next[0]?.alias || ""
      );
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudieron cargar las tiendas autorizadas");
    } finally {
      setStoresLoading(false);
      setStoresBooted(true);
    }
  }, [bridge]);

  const refreshWorkspaceInspector = useCallback(async (path: string) => {
    if (!path) {
      setFiles([]);
      setGitStatus(null);
      return;
    }
    const [filesRes, gitRes] = await Promise.allSettled([
      bridge.workspaceFiles(path),
      bridge.workspaceGitStatus(path)
    ]);
    setFiles(filesRes.status === "fulfilled" ? filesRes.value : []);
    if (gitRes.status === "fulfilled") {
      setGitStatus(gitRes.value);
    }
  }, [bridge]);

  useEffect(() => {
    void loadProfiles();
    void loadAgentStatuses();
    void bridge.workspaceRootGet().then((path) => {
      setWorkspaceRoot(path);
      setRootDraft(path);
    }).catch(() => undefined);

    void bridge.cliStatus().then((status) => {
      setCliStatus(status);
      if (status.multiStore) void loadStores();
    }).catch(() => {
      setCliStatus({ installed: false, version: null, multiStore: false, binaryPath: "tiendanube" });
    });
  }, [bridge, loadAgentStatuses, loadProfiles, loadStores]);

  useEffect(() => {
    if (!bridge.onOrchestrationProgress) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void bridge.onOrchestrationProgress((event) => {
      if (active) setOrchestrationProgress(event);
    }).then((fn) => {
      if (!active) fn();
      else unlisten = fn;
    }).catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, [bridge]);

  useEffect(() => {
    if (!selectedAlias || !cliStatus?.multiStore) {
      setThemes([]);
      return;
    }
    let active = true;
    setThemesLoading(true);
    setCliError("");
    setAuthExpiredAlias("");
    void bridge.themes(selectedAlias).then((list) => {
      if (!active) return;
      setThemes(list);
      setSelectedThemeId((current) =>
        list.some((item) => item.id === current)
          ? current
          : list.find((item) => item.productive)?.id || list[0]?.id || ""
      );
    }).catch(async (error) => {
      if (!active) return;
      const code = error instanceof Error ? error.message : String(error);
      if (code === "cli_auth_expired") {
        setAuthExpiredAlias(selectedAlias);
      } else {
        setCliError(code || "No se pudieron listar las plantillas");
      }
      const fallback = await bridge.localThemes?.(selectedAlias).catch(() => []) ?? [];
      if (!active) return;
      setThemes(fallback);
      setSelectedThemeId((current) =>
        fallback.some((item) => item.id === current) ? current : fallback[0]?.id || ""
      );
    }).finally(() => {
      if (active) {
        setThemesLoading(false);
        setThemesBooted(true);
      }
    });
    return () => { active = false; };
  }, [bridge, cliStatus?.multiStore, selectedAlias]);

  useEffect(() => {
    if (!workspaceRoot || !selectedAlias || !selectedThemeId) {
      setThemeWorkspacePath("");
      if (workspaceRoot) void refreshWorkspaceInspector(workspaceRoot);
      return;
    }
    let active = true;
    void bridge.prepareThemeWorkspace({
      basePath: workspaceRoot,
      alias: selectedAlias,
      themeId: selectedThemeId
    }).then((prepared) => {
      if (!active) return;
      setThemeWorkspacePath(prepared.path);
      setPreviewFile(null);
      void refreshWorkspaceInspector(prepared.path);
    }).catch((error) => {
      if (active) setCliError(error instanceof Error ? error.message : "No se pudo preparar la carpeta del tema");
    });
    return () => { active = false; };
  }, [bridge, refreshWorkspaceInspector, selectedAlias, selectedThemeId, workspaceRoot]);

  useEffect(() => {
    const chatAlias = selectedAlias || "local";
    const chatThemeId = selectedThemeId || "local";
    let active = true;
    void bridge.chatSessionsList(chatAlias, chatThemeId).then((list) => {
      if (!active) return;
      setSessions(list);
      setActiveSessionId((current) => (list.some((s) => s.id === current) ? current : list[0]?.id ?? ""));
    }).catch(() => {
      if (active) setSessions([]);
    });
    return () => { active = false; };
  }, [bridge, selectedAlias, selectedThemeId]);

  useEffect(() => {
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    if (skipMessagesLoadForRef.current === activeSessionId) {
      skipMessagesLoadForRef.current = null;
      return;
    }
    let active = true;
    void bridge.chatMessagesList(activeSessionId).then((list) => {
      if (active) setMessages(list);
    }).catch(() => {
      if (active) setMessages([]);
    });
    return () => { active = false; };
  }, [activeSessionId, bridge]);

  const saveWorkspaceRoot = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const saved = await bridge.workspaceRootSet(rootDraft);
      setWorkspaceRoot(saved);
      setRootDraft(saved);
      setEditingRoot(false);
      setCliError("");
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudo guardar la carpeta raíz");
    }
  };

  const executeCliAction = useCallback(async (action: TiendanubeCliAction) => {
    setPendingAction(null);
    setCliError("");
    if (action !== "login" && selectedTheme && !selectedTheme.sectionable) {
      setCliError("Esta plantilla es clásica; esta versión opera solo sobre plantillas seccionables Ipanema.");
      return;
    }
    setMode((prev) => (prev === "split" ? "split" : "terminal"));
    if (action === "pull" || action === "fork") {
      if (!themeWorkspacePath || !selectedThemeId || !selectedAlias) return;
      const command = `cd "${themeWorkspacePath}" && tiendanube --yes theme ${action} --theme-id ${selectedThemeId} --alias ${selectedAlias}`;
      await terminalRef.current?.sendCommand(command);
      if (action === "pull") {
        window.setTimeout(() => void refreshWorkspaceInspector(themeWorkspacePath), 3000);
        window.setTimeout(() => void refreshWorkspaceInspector(themeWorkspacePath), 7000);
      }
      return;
    }
    await terminalRef.current?.launchTiendanube(action);
  }, [refreshWorkspaceInspector, selectedAlias, selectedTheme, selectedThemeId, themeWorkspacePath]);

  const requestCliAction = useCallback((action: TiendanubeCliAction) => {
    if (action === "login") {
      void executeCliAction("login");
      return;
    }
    setPendingAction(action);
  }, [executeCliAction]);

  const handlePtyFinished = useCallback((kind: TerminalTab["kind"]) => {
    if (kind === "login") void loadStores();
    if (themeWorkspacePath) void refreshWorkspaceInspector(themeWorkspacePath);
  }, [loadStores, refreshWorkspaceInspector, themeWorkspacePath]);

  const terminalAutoStartReady = Boolean(
    cliStatus &&
    workspaceRoot &&
    (
      !cliStatus.multiStore ||
      (
        storesBooted &&
        (stores.length === 0 || (themesBooted && (themes.length === 0 || Boolean(themeWorkspacePath))))
      )
    )
  );

  const inspectorTargetPath = themeWorkspacePath || workspaceRoot;

  useEffect(() => {
    if (!inspectorTargetPath) return;
    const onFocus = () => void refreshWorkspaceInspector(inspectorTargetPath);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [inspectorTargetPath, refreshWorkspaceInspector]);

  const createNewSession = useCallback(async () => {
    const chatAlias = selectedAlias || "local";
    const chatThemeId = selectedTheme?.id || "local";
    const chatThemeTitle = selectedTheme?.title || "Workspace local";
    const created = await bridge.chatSessionCreate({
      alias: chatAlias,
      themeId: chatThemeId,
      themeTitle: chatThemeTitle,
      title: `Sesión ${sessions.length + 1} · ${chatThemeTitle}`,
      profileId: activeProfile?.id ?? null
    });
    setSessions((current) => [created, ...current]);
    setActiveSessionId(created.id);
    setMessages([]);
    setMode((prev) => (prev === "split" ? "split" : "chat"));
  }, [activeProfile?.id, bridge, selectedAlias, selectedTheme, sessions.length]);

  const sendChatPrompt = async () => {
    const text = prompt.trim();
    const isOrchestrate = chatExecutionMode === "orchestrate";
    if (!text || sending) return;
    if (!isOrchestrate && !activeProfile) return;
    if (isOrchestrate && (!orchestrationReady || !bridge.chatOrchestrate)) {
      setChatError("Instala y autoriza Antigravity (agy) y Codex en la pestaña Agentes para orquestar.");
      return;
    }

    const chatAlias = selectedAlias || "local";
    const chatThemeId = selectedTheme?.id || "local";
    const chatThemeTitle = selectedTheme?.title || "Workspace local";
    const plannerKind: LocalAgentKind = orchestrationPair === "agy-codex" ? "antigravity" : "codex";
    const implementerKind: LocalAgentKind = orchestrationPair === "agy-codex" ? "codex" : "antigravity";
    const plannerProfile = enabledProfiles.find((p) => p.provider === "local-cli" && p.agentKind === plannerKind);
    const implementerProfile = enabledProfiles.find((p) => p.provider === "local-cli" && p.agentKind === implementerKind);

    setSending(true);
    setChatError("");
    setOrchestrationProgress(null);
    setPrompt("");
    const optimisticUser: ChatMessage = {
      id: `pending-${Date.now()}`,
      sessionId: activeSessionId || "pending",
      role: "user",
      content: text,
      providerLabel: null,
      createdAt: String(Date.now())
    };
    setMessages((current) => [...current, optimisticUser]);
    try {
      let targetSessionId = activeSessionId;
      if (!targetSessionId) {
        const created = await bridge.chatSessionCreate({
          alias: chatAlias,
          themeId: chatThemeId,
          themeTitle: chatThemeTitle,
          title: (isOrchestrate ? `Orq · ${text}` : text).slice(0, 56),
          profileId: activeProfile?.id ?? plannerProfile?.id ?? null
        });
        targetSessionId = created.id;
        skipMessagesLoadForRef.current = created.id;
        setSessions((current) => [created, ...current]);
        setActiveSessionId(created.id);
      }

      const updated = isOrchestrate && bridge.chatOrchestrate
        ? await bridge.chatOrchestrate({
            sessionId: targetSessionId,
            strategy: orchestrationStrategy,
            plannerKind,
            plannerModel: plannerProfile?.model || "default",
            implementerKind,
            implementerModel: implementerProfile?.model || "default",
            prompt: text,
            workspacePath: themeWorkspacePath || workspaceRoot || undefined,
            storeAlias: chatAlias,
            themeId: chatThemeId,
            themeTitle: chatThemeTitle,
            themeProductive: selectedTheme?.productive ?? false
          })
        : await bridge.chatSendMessage({
            sessionId: targetSessionId,
            profileId: activeProfile!.id,
            prompt: text,
            workspacePath: themeWorkspacePath || workspaceRoot || undefined,
            storeAlias: chatAlias,
            themeId: chatThemeId,
            themeTitle: chatThemeTitle,
            themeProductive: selectedTheme?.productive ?? false
          });
      setMessages(updated);
      if (inspectorTargetPath) void refreshWorkspaceInspector(inspectorTargetPath);
    } catch (error) {
      setMessages((current) => current.filter((item) => item.id !== optimisticUser.id));
      setPrompt(text);
      setChatError(error instanceof Error ? error.message : "Error al ejecutar el agente");
    } finally {
      setSending(false);
      setOrchestrationProgress(null);
    }
  };

  const submitChat = async (event: FormEvent) => {
    event.preventDefault();
    await sendChatPrompt();
  };

  const openFilePreview = async (entry: WorkspaceFileEntry) => {
    if (entry.isDirectory || !inspectorTargetPath) return;
    try {
      setPreviewFile(await bridge.workspaceReadFile(inspectorTargetPath, entry.path));
    } catch {
      setPreviewFile(null);
    }
  };

  const initLocalGit = async () => {
    if (!inspectorTargetPath) return;
    try {
      setGitStatus(await bridge.workspaceGitInit(inspectorTargetPath));
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudo inicializar Git local");
    }
  };

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      { id: "new-term", label: "Nueva pestaña de terminal", hint: themeWorkspacePath || workspaceRoot, group: "Terminal", icon: "terminal", run: () => { setMode("terminal"); void terminalRef.current?.openShell(); } },
      { id: "toggle-term", label: terminalVisible ? "Ocultar terminal y mostrar agentes" : "Mostrar terminal", hint: "Ctrl+`", group: "Vista", icon: terminalVisible ? "eyeOff" : "terminal", run: toggleTerminalVisibility },
      { id: "mode-split", label: "Vista Split (Terminal + Agentes)", group: "Vista", icon: "split", run: () => setMode("split") },
      { id: "mode-chat", label: "Agentes y Orquestación (sin terminal)", group: "Vista", icon: "workflow", run: () => setMode("chat") },
      { id: "mode-agents", label: "Instalar y configurar Agentes", group: "Vista", icon: "cpu", run: () => setMode("agents") },
      { id: "toggle-left", label: showExplorer ? "Ocultar explorador" : "Mostrar explorador", hint: "Ctrl+B", group: "Vista", icon: "panelLeft", run: () => setShowExplorer((v) => !v) },
      { id: "toggle-right", label: showInspector ? "Ocultar inspector" : "Mostrar inspector", hint: "Ctrl+J", group: "Vista", icon: "panelRight", run: () => setShowInspector((v) => !v) },
      { id: "tn-login", label: "Conectar nueva tienda Tiendanube", hint: "tiendanube auth login --no-link", group: "Tiendanube", icon: "plus", run: () => requestCliAction("login") },
      { id: "tn-partner", label: "Abrir Portal Partner", hint: "partners.tiendanube.com", group: "Tiendanube", icon: "external", run: () => void bridge.openPartnerPortal() },
      { id: "ws-root", label: "Cambiar carpeta raíz de workspaces", hint: workspaceRoot, group: "Workspace", icon: "folder", run: () => setEditingRoot(true) }
    ];
    if (selectedTheme) {
      items.push(
        { id: "tn-pull", label: `Descargar plantilla (${selectedTheme.title})`, hint: "theme pull", group: "Tiendanube", icon: "download", run: () => requestCliAction("pull") },
        { id: "tn-watch", label: `Iniciar watch (${selectedTheme.title})`, hint: "theme watch", group: "Tiendanube", icon: "eye", run: () => requestCliAction("watch") },
        { id: "tn-fork", label: `Hacer fork (${selectedTheme.title})`, hint: "theme fork", group: "Tiendanube", icon: "fork", run: () => requestCliAction("fork") }
      );
    }
    for (const store of stores) {
      items.push({
        id: `store-${store.alias}`,
        label: `Cambiar a tienda: ${store.alias}`,
        hint: store.host || store.storeUrl || undefined,
        group: "Tiendas",
        icon: "folder",
        run: () => { setSelectedAlias(store.alias); setSelectedThemeId(""); setThemeWorkspacePath(""); }
      });
    }
    return items;
  }, [bridge, requestCliAction, selectedTheme, showExplorer, showInspector, stores, terminalVisible, themeWorkspacePath, toggleTerminalVisibility, workspaceRoot]);

  return (
    <div className="studio-shell">
      <header className="studio-topbar">
        <div className="studio-brand">
          <div className="studio-brand__mark" aria-hidden="true">
            <TiendanubeLogo variant="mark" />
          </div>
          <strong>Tiendanube CLI</strong>
          <span className="version-chip">{cliStatus?.installed ? `v${cliStatus.version}` : "sin CLI"}</span>
        </div>

        <div className="studio-breadcrumb" aria-label="Contexto activo">
          <span>{selectedAlias || "sin tienda"}</span>
          <em>/</em>
          <span>{selectedTheme?.title || "sin plantilla"}</span>
          {selectedTheme && <ThemePublicationBadge productive={selectedTheme.productive} />}
        </div>

        <nav className="segmented-nav" aria-label="Modos del estudio">
          <button className={mode === "terminal" ? "is-active" : ""} onClick={() => setMode("terminal")}>
            <Icon name="terminal" />
            <span>Terminal</span>
          </button>
          <button className={mode === "split" ? "is-active" : ""} onClick={() => setMode("split")}>
            <Icon name="split" />
            <span>Split</span>
          </button>
          <button className={mode === "chat" ? "is-active" : ""} onClick={() => setMode("chat")}>
            <Icon name="sparkles" />
            <span>Chat</span>
          </button>
          <button className={mode === "agents" ? "is-active" : ""} onClick={() => setMode("agents")}>
            <Icon name="cpu" />
            <span>Agentes</span>
          </button>
        </nav>

        <div className="topbar-controls">
          <button className="palette-trigger" onClick={() => setPaletteOpen(true)} title="Abrir paleta de comandos (Ctrl+K)">
            <Icon name="command" />
            <span>Comandos</span>
            <kbd>Ctrl+K</kbd>
          </button>
          <button
            className={`icon-btn ${terminalVisible ? "is-toggled" : ""}`}
            onClick={toggleTerminalVisibility}
            aria-label="Alternar terminal"
            title={terminalVisible ? "Ocultar terminal y mostrar agentes (Ctrl+`)" : "Mostrar terminal (Ctrl+`)"}
          >
            <Icon name={terminalVisible ? "terminal" : "eyeOff"} />
          </button>
          <button
            className={`icon-btn ${showExplorer ? "is-toggled" : ""}`}
            onClick={() => setShowExplorer((v) => !v)}
            aria-label="Alternar explorador"
            title="Explorador (Ctrl+B)"
          >
            <Icon name="panelLeft" />
          </button>
          <button
            className={`icon-btn ${showInspector ? "is-toggled" : ""}`}
            onClick={() => setShowInspector((v) => !v)}
            aria-label="Alternar inspector"
            title="Inspector (Ctrl+J)"
          >
            <Icon name="panelRight" />
          </button>
        </div>
      </header>

      {editingRoot && (
        <form className="root-drawer" onSubmit={(event) => void saveWorkspaceRoot(event)}>
          <Icon name="folder" />
          <label htmlFor="workspace-root-input">Carpeta raíz de tiendas</label>
          <input
            id="workspace-root-input"
            value={rootDraft}
            onChange={(event) => setRootDraft(event.target.value)}
            placeholder="/home/usuario/tiendanube-workspaces"
          />
          <button className="btn-primary">Guardar</button>
          <button type="button" className="btn-ghost" onClick={() => setEditingRoot(false)}>Cerrar</button>
        </form>
      )}

      {cliStatus && !cliStatus.multiStore && (
        <div className="inline-alert inline-alert--warn" role="status">
          {cliStatus.installed
            ? `Se detectó Tiendanube CLI ${cliStatus.version}. Para selector multi-tienda se recomienda CLI >= 3.0.0.`
            : "Tiendanube CLI no detectado. Instálalo o configura TIENDANUBE_CLI_BIN."}
        </div>
      )}

      <div className={`studio-body ${!showExplorer ? "no-left" : ""} ${!showInspector ? "no-right" : ""}`}>
        {showExplorer && (
          <aside className="studio-rail" aria-label="Explorador Tiendanube">
            <section className="rail-block">
              <header>
                <span>Tienda</span>
                <div className="rail-actions">
                  <button className="icon-btn" onClick={() => requestCliAction("login")} title="Conectar nueva tienda" aria-label="Conectar tienda">
                    <Icon name="plus" />
                  </button>
                  <button className="icon-btn" onClick={() => void loadStores()} disabled={storesLoading || !cliStatus?.multiStore} title="Actualizar tiendas" aria-label="Actualizar tiendas">
                    <Icon name="refresh" />
                  </button>
                  <button className="icon-btn" onClick={() => void bridge.openPartnerPortal()} title="Abrir Portal Partner" aria-label="Abrir Portal Partner">
                    <Icon name="external" />
                  </button>
                </div>
              </header>

              {stores.length ? (
                <div className="store-switcher">
                  <select
                    aria-label="Tienda activa"
                    value={selectedAlias}
                    onChange={(event) => {
                      setSelectedAlias(event.target.value);
                      setSelectedThemeId("");
                      setThemeWorkspacePath("");
                    }}
                  >
                    {stores.map((store) => (
                      <option key={store.alias} value={store.alias}>
                        {store.alias} {store.host ? `· ${store.host}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p className="muted-copy">Sin tiendas autorizadas. Pulsa + para conectar.</p>
              )}
            </section>

            <section className="rail-block rail-block--scroll">
              <header>
                <span>Plantillas</span>
                <small>{themes.length}</small>
              </header>
              {themesLoading ? (
                <p className="muted-copy">Cargando plantillas…</p>
              ) : themes.length ? (
                <ul className="rail-list">
                  {themes.map((theme) => (
                    <li key={theme.id}>
                      <button
                        className={selectedThemeId === theme.id ? "is-selected" : ""}
                        onClick={() => {
                          setSelectedThemeId(theme.id);
                          setThemeWorkspacePath("");
                        }}
                      >
                        <span className="rail-list__meta">
                          <strong>{theme.title}</strong>
                          <small>#{theme.id} · {theme.sectionable ? "ipanema" : "clásica"}</small>
                        </span>
                        <ThemePublicationBadge productive={theme.productive} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted-copy">Selecciona una tienda para listar plantillas.</p>
              )}
            </section>

            <section className="rail-block">
              <header>
                <span>Acciones CLI</span>
              </header>
              <div className="cli-dock">
                <button disabled={!selectedTheme || !selectedTheme.sectionable} onClick={() => requestCliAction("pull")}>
                  <Icon name="download" />
                  <span>Descargar plantilla</span>
                  <code>pull</code>
                </button>
                <button disabled={!selectedTheme || !themeWorkspacePath} onClick={() => requestCliAction("fork")}>
                  <Icon name="fork" />
                  <span>Hacer fork</span>
                  <code>fork</code>
                </button>
                <button disabled={!selectedTheme || !themeWorkspacePath} onClick={() => requestCliAction("watch")}>
                  <Icon name="eye" />
                  <span>Iniciar watch</span>
                  <code>watch</code>
                </button>
              </div>
            </section>

            <section className="rail-block rail-block--sessions">
              <header>
                <span>Hilos de chat</span>
                <button className="icon-btn" onClick={() => void createNewSession()} disabled={!selectedTheme} aria-label="Nuevo hilo">
                  <Icon name="plus" />
                </button>
              </header>
              {sessions.length ? (
                <ul className="rail-list rail-list--compact">
                  {sessions.map((session) => (
                    <li key={session.id}>
                      <button
                        className={activeSessionId === session.id ? "is-selected" : ""}
                        onClick={() => {
                          setActiveSessionId(session.id);
                          setMode((prev) => (prev === "split" ? "split" : "chat"));
                        }}
                      >
                        <span className="rail-list__meta">
                          <strong>{session.title}</strong>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted-copy">Sin hilos aún.</p>
              )}
            </section>

            <footer className="rail-footer">
              <button className="rail-footer__btn" onClick={() => setEditingRoot((v) => !v)} title={workspaceRoot}>
                <Icon name="folder" />
                <span>{workspaceRoot || "Configurar carpeta"}</span>
              </button>
            </footer>
          </aside>
        )}

        <main className="studio-stage">
          {authExpiredAlias && (
            <div className="inline-alert inline-alert--warn inline-alert--action" role="status">
              <span>
                La sesión de <strong>{authExpiredAlias}</strong> expiró (401). Reconéctala para ver
                todas tus plantillas remotas.
              </span>
              <button
                className="btn-primary"
                onClick={() => {
                  setMode("terminal");
                  void terminalRef.current?.sendCommand(`tiendanube auth login --no-link --alias ${authExpiredAlias}`);
                }}
              >
                Reconectar {authExpiredAlias}
              </button>
            </div>
          )}
          {cliError && <p className="inline-alert inline-alert--error" role="alert">{cliError}</p>}

          {mode === "agents" ? (
            <AgentsSettings
              bridge={bridge}
              profiles={profiles}
              onProfilesChanged={() => void loadProfiles()}
              onAgentsChanged={() => void loadAgentStatuses()}
            />
          ) : (
            <div className="stage-workspace">
              {previewFile && (
                <CodeViewerPane
                  file={previewFile}
                  expanded={codeExpanded}
                  onToggleExpand={() => setCodeExpanded((v) => !v)}
                  onClose={() => {
                    setPreviewFile(null);
                    setCodeExpanded(false);
                  }}
                />
              )}
              <div className={`stage-panes ${terminalVisible && chatVisible ? "is-split" : ""} ${previewFile && codeExpanded ? "is-hidden" : ""}`}>
                <div className={`stage-pane ${terminalVisible ? "is-shown" : ""}`}>
                  <div className="terminal-host">
                    <TerminalPane
                      ref={terminalRef}
                      bridge={bridge}
                      workspacePath={themeWorkspacePath || workspaceRoot}
                      autoStartReady={terminalAutoStartReady}
                      selectedAlias={selectedAlias}
                      selectedThemeId={selectedThemeId}
                      selectedThemeTitle={selectedTheme?.title ?? ""}
                      onSessionFinished={handlePtyFinished}
                      onRequestAction={requestCliAction}
                      onHideTerminal={() => setMode("chat")}
                    />
                  </div>
                </div>

                {chatVisible && (
                  <section className="chat-pane" aria-label="Estudio de agentes y orquestación">
                    <header className="agents-stage-bar">
                      <div className="agents-stage-bar__pills" aria-label="Estado de agentes CLI">
                        {(["antigravity", "codex"] as LocalAgentKind[]).map((kind) => {
                          const st = agentStatuses.find((item) => item.kind === kind);
                          const ready = Boolean(st?.installed && st?.permissionGranted);
                          return (
                            <button
                              key={kind}
                              type="button"
                              className={`agent-pill ${ready ? "is-ready" : "is-pending"}`}
                              onClick={() => setMode("agents")}
                              title={ready ? `${agentShortNames[kind]} conectado` : `Configurar o instalar ${agentShortNames[kind]}`}
                            >
                              <i aria-hidden="true" />
                              <span>{agentShortNames[kind]}</span>
                              <small>
                                {!st?.installed
                                  ? "Instalar"
                                  : !st.permissionGranted
                                    ? "Permitir"
                                    : st.authenticated
                                      ? "Listo"
                                      : "Login"}
                              </small>
                            </button>
                          );
                        })}
                      </div>

                      <div className="exec-mode-switch" role="group" aria-label="Modo de agentes">
                        <button
                          type="button"
                          className={chatExecutionMode === "single" ? "is-active" : ""}
                          onClick={() => setChatExecutionMode("single")}
                        >
                          Agente único
                        </button>
                        <button
                          type="button"
                          className={chatExecutionMode === "orchestrate" ? "is-active" : ""}
                          onClick={() => setChatExecutionMode("orchestrate")}
                        >
                          <Icon name="workflow" />
                          <span>Orquestación (agy + codex)</span>
                        </button>
                      </div>
                    </header>

                    {chatExecutionMode === "orchestrate" && (
                      <div className="orchestrate-bar">
                        <label>
                          Flujo
                          <select
                            aria-label="Flujo de orquestación"
                            value={orchestrationStrategy}
                            onChange={(e) => setOrchestrationStrategy(e.target.value as OrchestrationStrategy)}
                          >
                            <option value="plan-implement-review">Planifica → Implementa → Revisa QA</option>
                            <option value="dual-council">Doble análisis sin editar (Consejo Dual)</option>
                          </select>
                        </label>
                        <label>
                          Roles
                          <select
                            aria-label="Asignación de roles"
                            value={orchestrationPair}
                            onChange={(e) => setOrchestrationPair(e.target.value as OrchestrationPair)}
                          >
                            <option value="agy-codex">Antigravity (agy) planifica/revisa · Codex implementa</option>
                            <option value="codex-agy">Codex planifica/revisa · Antigravity (agy) implementa</option>
                          </select>
                        </label>
                        {!orchestrationReady && (
                          <button type="button" className="btn-primary" onClick={() => setMode("agents")}>
                            Instalar / conectar CLIs
                          </button>
                        )}
                      </div>
                    )}

                    <div className="chat-scroll">
                      {messages.length ? (
                        <>
                          {messages.map((msg) => (
                            <article key={msg.id} className={`msg-bubble msg-bubble--${msg.role}`}>
                              <header>
                                <strong>{msg.role === "user" ? "Tú" : msg.providerLabel || "Agente"}</strong>
                              </header>
                              <pre>{msg.content}</pre>
                            </article>
                          ))}
                          {sending && (
                            <article className="msg-bubble msg-bubble--assistant msg-bubble--thinking" aria-live="polite">
                              <header>
                                <strong>
                                  {chatExecutionMode === "orchestrate"
                                    ? orchestrationProgress?.roleLabel || "Orquestador (agy + codex)"
                                    : activeProfile?.label || "Agente"}
                                </strong>
                              </header>
                              <pre>
                                {chatExecutionMode === "orchestrate"
                                  ? orchestrationProgress?.status || "Ejecutando orquestación entre Antigravity (agy) y Codex…"
                                  : "Pensando y analizando el workspace…"}
                              </pre>
                            </article>
                          )}
                        </>
                      ) : (
                        <div className="chat-hero">
                          <div className="chat-hero__orb">
                            <Icon name={chatExecutionMode === "orchestrate" ? "workflow" : "sparkles"} />
                          </div>
                          <h2>
                            {chatExecutionMode === "orchestrate"
                              ? "Orquestación Antigravity (agy) + Codex"
                              : "Asistente sobre tu plantilla"}
                          </h2>
                          <p>
                            {selectedTheme
                              ? `Contexto activo: ${selectedAlias} / ${selectedTheme.title} (#${selectedTheme.id}). ${
                                  chatExecutionMode === "orchestrate"
                                    ? "Los agentes colaboran localmente por pasos (plan → ejecución → revisión QA) y nunca publican ni inician watch."
                                    : "El agente trabaja localmente y nunca publica ni inicia watch."
                                }`
                              : "Selecciona una tienda y una plantilla en el panel izquierdo."}
                          </p>
                        </div>
                      )}
                    </div>

                    <form className="chat-box" onSubmit={(event) => void submitChat(event)}>
                      {chatExecutionMode === "single" && (
                        <div className="chat-box__top">
                          <select
                            aria-label="Perfil de modelo"
                            value={activeProfile?.id ?? ""}
                            onChange={(event) => setActiveProfileId(event.target.value)}
                          >
                            {!enabledProfiles.length && <option value="">Sin perfil activo — Configura en Agentes</option>}
                            {enabledProfiles.map((profile) => (
                              <option key={profile.id} value={profile.id}>
                                {profile.label} ({profile.provider === "local-cli" ? profile.agentKind : profile.model})
                              </option>
                            ))}
                          </select>
                          {!enabledProfiles.length && profiles.length > 0 ? (
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => void bridge.modelProfileToggle(profiles[0].id, true).then(loadProfiles)}
                            >
                              Activar {profiles[0].label}
                            </button>
                          ) : (
                            <button type="button" className="text-link" onClick={() => setMode("agents")}>
                              Configurar modelos
                            </button>
                          )}
                        </div>
                      )}

                      <textarea
                        rows={3}
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void sendChatPrompt();
                          }
                        }}
                        placeholder={
                          chatExecutionMode === "orchestrate"
                            ? "Describe la tarea para orquestar entre Antigravity (agy) y Codex… (Enter envía)"
                            : "Describe el cambio para la plantilla o pide revisar un archivo… (Enter envía, Shift+Enter salto de línea)"
                        }
                        disabled={sending}
                      />

                      <footer>
                        <span>{themeWorkspacePath || workspaceRoot || "workspace pendiente"}</span>
                        <button
                          className="btn-primary"
                          disabled={
                            sending ||
                            !prompt.trim() ||
                            (chatExecutionMode === "single" ? !activeProfile : !orchestrationReady)
                          }
                        >
                          <Icon name="send" />
                          <span>
                            {sending
                              ? "Ejecutando…"
                              : chatExecutionMode === "orchestrate"
                                ? "Orquestar"
                                : "Enviar"}
                          </span>
                        </button>
                      </footer>
                      {chatError && <p className="inline-alert inline-alert--error" role="alert">{chatError}</p>}
                    </form>
                  </section>
                )}
              </div>
            </div>
          )}
        </main>

        {showInspector && (
          <InspectorPane
            files={files}
            activeFilePath={previewFile?.path ?? null}
            gitStatus={gitStatus}
            themeWorkspacePath={inspectorTargetPath}
            onSelectFile={(entry) => void openFilePreview(entry)}
            onInitGit={() => void initLocalGit()}
            onRefresh={() => inspectorTargetPath && void refreshWorkspaceInspector(inspectorTargetPath)}
          />
        )}
      </div>

      <footer className="studio-statusbar">
        <span><i aria-hidden="true" />PTY Local</span>
        <span>{selectedAlias || "—"}</span>
        <span>{selectedTheme ? `${selectedTheme.title} (#${selectedTheme.id})` : "sin plantilla"}</span>
        <span><Icon name="shield" /> Sin publicación automática</span>
      </footer>

      <CommandPalette open={paletteOpen} items={paletteItems} onClose={() => setPaletteOpen(false)} />

      {pendingAction && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="tn-confirm-title">
            <strong id="tn-confirm-title">
              {pendingAction === "pull"
                ? "¿Descargar esta plantilla en la terminal?"
                : pendingAction === "watch"
                  ? "¿Iniciar sincronización automática (`watch`)?"
                  : "¿Hacer fork de la plantilla?"}
            </strong>
            <p>
              {pendingAction === "pull"
                ? "Tiendanube reemplazará los archivos sincronizados del tema con la versión remota."
                : pendingAction === "watch"
                  ? "Cada cambio guardado localmente en el tema se subirá a la tienda seleccionada."
                  : "El fork modifica el estado remoto de la plantilla en Tiendanube para habilitar su código."}
            </p>
            <div className="modal-card__actions">
              <button className="btn-ghost" onClick={() => setPendingAction(null)}>Cancelar</button>
              <button className="btn-primary" onClick={() => void executeCliAction(pendingAction)}>
                Confirmar acción
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
