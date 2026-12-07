import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { TiendanubeLogo } from "./TiendanubeLogo";
import { AgentsSettings } from "./components/AgentsSettings";
import { TerminalPane } from "./components/TerminalPane";
import {
  nativeBridge,
  type ChatMessage,
  type ChatSession,
  type ModelProfile,
  type StudioBridge,
  type TiendanubeCliAction,
  type TiendanubeCliSession,
  type TiendanubeCliStatus,
  type TiendanubeStore,
  type TiendanubeTheme,
  type WorkspaceFileContent,
  type WorkspaceFileEntry,
  type WorkspaceGitStatus
} from "./lib/bridge";

type CenterTab = "chat" | "terminal" | "agents";
type InspectorTab = "files" | "git";

function ThemePublicationBadge({ productive }: { productive: boolean }) {
  return (
    <span
      className={productive ? "pub-badge pub-badge--live" : "pub-badge pub-badge--draft"}
      aria-label={productive ? "Plantilla publicada" : "Plantilla no publicada"}
      title={productive ? "Plantilla publicada en la tienda" : "Plantilla no publicada"}
    >
      {productive ? "LIVE" : "NO LIVE"}
    </span>
  );
}

export function App({ bridge = nativeBridge }: { bridge?: StudioBridge }) {
  const [centerTab, setCenterTab] = useState<CenterTab>("chat");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("files");

  const [cliStatus, setCliStatus] = useState<TiendanubeCliStatus | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [editingRoot, setEditingRoot] = useState(false);
  const [rootDraft, setRootDraft] = useState("");

  const [stores, setStores] = useState<TiendanubeStore[]>([]);
  const [storesLoading, setStoresLoading] = useState(false);
  const [selectedAlias, setSelectedAlias] = useState("");

  const [themes, setThemes] = useState<TiendanubeTheme[]>([]);
  const [themesLoading, setThemesLoading] = useState(false);
  const [selectedThemeId, setSelectedThemeId] = useState("");
  const [themeWorkspacePath, setThemeWorkspacePath] = useState("");

  const [cliSession, setCliSession] = useState<TiendanubeCliSession | null>(null);
  const [pendingAction, setPendingAction] = useState<TiendanubeCliAction | null>(null);
  const [cliError, setCliError] = useState("");

  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [fileFilter, setFileFilter] = useState("");
  const [previewFile, setPreviewFile] = useState<WorkspaceFileContent | null>(null);
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);

  const [profiles, setProfiles] = useState<ModelProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState("");

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState("");
  const skipMessagesLoadForRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const selectedTheme = themes.find((item) => item.id === selectedThemeId);
  const enabledProfiles = profiles.filter((item) => item.enabled);
  const activeProfile = enabledProfiles.find((item) => item.id === activeProfileId) ?? enabledProfiles[0];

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
    }
  }, [bridge]);

  const refreshWorkspaceInspector = useCallback(async (path: string) => {
    if (!path) {
      setFiles([]);
      setGitStatus(null);
      return;
    }
    try {
      const [entries, git] = await Promise.all([
        bridge.workspaceFiles(path),
        bridge.workspaceGitStatus(path)
      ]);
      setFiles(entries);
      setGitStatus(git);
    } catch {
      setFiles([]);
    }
  }, [bridge]);

  useEffect(() => {
    void loadProfiles();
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
  }, [bridge, loadProfiles, loadStores]);

  useEffect(() => {
    if (!selectedAlias || !cliStatus?.multiStore) {
      setThemes([]);
      return;
    }
    let active = true;
    setThemesLoading(true);
    setCliError("");
    void bridge.themes(selectedAlias).then((list) => {
      if (!active) return;
      setThemes(list);
      setSelectedThemeId((current) =>
        list.some((item) => item.id === current)
          ? current
          : list.find((item) => item.productive)?.id || list[0]?.id || ""
      );
    }).catch((error) => {
      if (active) setCliError(error instanceof Error ? error.message : "No se pudieron listar las plantillas");
    }).finally(() => {
      if (active) setThemesLoading(false);
    });
    return () => { active = false; };
  }, [bridge, cliStatus?.multiStore, selectedAlias]);

  useEffect(() => {
    if (!workspaceRoot || !selectedAlias || !selectedThemeId) {
      setThemeWorkspacePath("");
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
    if (!selectedAlias || !selectedThemeId) {
      setSessions([]);
      setActiveSessionId("");
      setMessages([]);
      return;
    }
    let active = true;
    void bridge.chatSessionsList(selectedAlias, selectedThemeId).then((list) => {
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

  useEffect(() => {
    if (!cliSession?.running) return;
    const timer = window.setInterval(() => {
      void bridge.cliPoll(cliSession.sessionId).then((next) => {
        setCliSession(next);
        if (!next.running && next.exitCode === 0) {
          if (next.action === "login") void loadStores();
          if (next.action === "pull" && themeWorkspacePath) void refreshWorkspaceInspector(themeWorkspacePath);
        }
      }).catch((error) => {
        setCliError(error instanceof Error ? error.message : "No se pudo consultar la sesión CLI");
      });
    }, 650);
    return () => window.clearInterval(timer);
  }, [bridge, cliSession?.running, cliSession?.sessionId, loadStores, refreshWorkspaceInspector, themeWorkspacePath]);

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

  const executeCliAction = async (action: TiendanubeCliAction) => {
    setPendingAction(null);
    setCliError("");
    const targetPath = action === "login" ? workspaceRoot : themeWorkspacePath;
    if (!targetPath) {
      setCliError("Prepara una carpeta de trabajo antes de ejecutar el CLI.");
      return;
    }
    if (action !== "login" && selectedTheme && !selectedTheme.sectionable) {
      setCliError("Esta plantilla es clásica; esta versión opera solo sobre plantillas seccionables Ipanema.");
      return;
    }
    try {
      const next = await bridge.cliStart({
        action,
        workspacePath: targetPath,
        themeId: action === "login" ? undefined : selectedThemeId,
        alias: action === "login" ? undefined : selectedAlias || undefined
      });
      setCliSession(next);
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudo iniciar Tiendanube CLI");
    }
  };

  const requestCliAction = (action: TiendanubeCliAction) => {
    if (action === "login") {
      void executeCliAction("login");
      return;
    }
    setPendingAction(action);
  };

  const sendCliInput = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!cliSession) return;
    const form = event.currentTarget;
    const value = String(new FormData(form).get("cliInput") ?? "").trim();
    if (!value) return;
    form.reset();
    try {
      await bridge.cliInput(cliSession.sessionId, value);
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudo enviar respuesta al CLI");
    }
  };

  const createNewSession = async () => {
    if (!selectedAlias || !selectedTheme) return;
    const created = await bridge.chatSessionCreate({
      alias: selectedAlias,
      themeId: selectedTheme.id,
      themeTitle: selectedTheme.title,
      title: `Sesión ${sessions.length + 1} · ${selectedTheme.title}`,
      profileId: activeProfile?.id ?? null
    });
    setSessions((current) => [created, ...current]);
    setActiveSessionId(created.id);
    setMessages([]);
    setCenterTab("chat");
  };

  const submitChat = async (event: FormEvent) => {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || !selectedAlias || !selectedTheme || !activeProfile) return;
    setSending(true);
    setChatError("");
    try {
      let targetSessionId = activeSessionId;
      if (!targetSessionId) {
        const created = await bridge.chatSessionCreate({
          alias: selectedAlias,
          themeId: selectedTheme.id,
          themeTitle: selectedTheme.title,
          title: text.slice(0, 56),
          profileId: activeProfile.id
        });
        targetSessionId = created.id;
        skipMessagesLoadForRef.current = created.id;
        setSessions((current) => [created, ...current]);
        setActiveSessionId(created.id);
      }

      const updated = await bridge.chatSendMessage({
        sessionId: targetSessionId,
        profileId: activeProfile.id,
        prompt: text,
        workspacePath: themeWorkspacePath || undefined,
        storeAlias: selectedAlias,
        themeId: selectedTheme.id,
        themeTitle: selectedTheme.title,
        themeProductive: selectedTheme.productive
      });
      setMessages(updated);
      setPrompt("");
      if (themeWorkspacePath) void refreshWorkspaceInspector(themeWorkspacePath);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : "Error al ejecutar el agente");
    } finally {
      setSending(false);
    }
  };

  const openFilePreview = async (entry: WorkspaceFileEntry) => {
    if (entry.isDirectory || !themeWorkspacePath) return;
    try {
      setPreviewFile(await bridge.workspaceReadFile(themeWorkspacePath, entry.path));
    } catch {
      setPreviewFile(null);
    }
  };

  const initLocalGit = async () => {
    if (!themeWorkspacePath) return;
    try {
      setGitStatus(await bridge.workspaceGitInit(themeWorkspacePath));
    } catch (error) {
      setCliError(error instanceof Error ? error.message : "No se pudo inicializar Git local");
    }
  };

  const visibleFiles = files.filter((entry) =>
    entry.path.toLowerCase().includes(fileFilter.trim().toLowerCase())
  );
  const watchActive = cliSession?.running && cliSession.action === "watch";

  return (
    <div className="tn-orca">
      <header className="tn-topbar">
        <div className="tn-topbar__brand">
          <TiendanubeLogo />
          <span className="cli-pill">{cliStatus?.installed ? `CLI ${cliStatus.version}` : "CLI no detectado"}</span>
        </div>

        <nav className="tn-topbar__tabs" aria-label="Modos del estudio">
          <button className={centerTab === "chat" ? "is-active" : ""} onClick={() => setCenterTab("chat")}>
            Estudio (Chat)
          </button>
          <button className={centerTab === "terminal" ? "is-active" : ""} onClick={() => setCenterTab("terminal")}>
            Terminal PTY
          </button>
          <button className={centerTab === "agents" ? "is-active" : ""} onClick={() => setCenterTab("agents")}>
            Modelos y Agentes
          </button>
        </nav>

        <div className="tn-topbar__actions">
          <button className="tn-btn" onClick={() => void bridge.openPartnerPortal().catch(() => setCliError("No se pudo abrir Portal Partner"))}>
            Portal Partner
          </button>
          <button
            className="tn-btn tn-btn--primary"
            onClick={() => requestCliAction("login")}
            disabled={!cliStatus?.installed || !!cliSession?.running}
          >
            + Conectar tienda
          </button>
          <button className="tn-btn" onClick={() => setEditingRoot((value) => !value)}>
            Workspace
          </button>
        </div>
      </header>

      {editingRoot && (
        <form className="root-bar" onSubmit={(event) => void saveWorkspaceRoot(event)}>
          <label htmlFor="workspace-root-input">Carpeta raíz de workspaces Tiendanube</label>
          <input
            id="workspace-root-input"
            value={rootDraft}
            onChange={(event) => setRootDraft(event.target.value)}
            placeholder="/home/usuario/tiendanube-workspaces"
          />
          <button className="tn-btn tn-btn--primary">Guardar</button>
          <button type="button" className="tn-btn" onClick={() => setEditingRoot(false)}>Cerrar</button>
        </form>
      )}

      {cliStatus && !cliStatus.multiStore && (
        <div className="tn-banner" role="status">
          {cliStatus.installed
            ? `Se detectó Tiendanube CLI ${cliStatus.version}. Para selector multi-tienda necesitas CLI >= 3.0.0 y Node >= 24.22.1.`
            : "Tiendanube CLI no detectado en el sistema. Instálalo o configura TIENDANUBE_CLI_BIN para habilitar tiendas y plantillas."}
        </div>
      )}

      <div className="tn-workspace-grid">
        <aside className="tn-explorer" aria-label="Explorador Tiendanube">
          <section className="explorer-section">
            <header>
              <h2>01 · Tiendas</h2>
              <button className="tn-link" onClick={() => void loadStores()} disabled={storesLoading || !cliStatus?.multiStore}>
                {storesLoading ? "…" : "Actualizar"}
              </button>
            </header>
            {stores.length ? (
              <ul className="explorer-list">
                {stores.map((store) => (
                  <li key={store.alias}>
                    <button
                      className={selectedAlias === store.alias ? "is-selected" : ""}
                      onClick={() => {
                        setSelectedAlias(store.alias);
                        setSelectedThemeId("");
                        setThemeWorkspacePath("");
                      }}
                    >
                      <span className="store-badge">{store.alias.slice(0, 1).toUpperCase()}</span>
                      <span>
                        <strong>{store.alias}</strong>
                        <small>{store.host || store.storeUrl || `#${store.storeId ?? "—"}`}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted-empty">Sin tiendas autorizadas. Usa "+ Conectar tienda".</p>
            )}
          </section>

          <section className="explorer-section">
            <header>
              <h2>02 · Plantillas</h2>
              <span>{themes.length}</span>
            </header>
            {themesLoading ? (
              <p className="muted-empty">Consultando plantillas…</p>
            ) : themes.length ? (
              <ul className="explorer-list">
                {themes.map((theme) => (
                  <li key={theme.id}>
                    <button
                      className={selectedThemeId === theme.id ? "is-selected" : ""}
                      onClick={() => {
                        setSelectedThemeId(theme.id);
                        setThemeWorkspacePath("");
                      }}
                    >
                      <span>
                        <strong>{theme.title}</strong>
                        <small>#{theme.id} · {theme.sectionable ? "ipanema" : "clásica"}</small>
                      </span>
                      <ThemePublicationBadge productive={theme.productive} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted-empty">Selecciona una tienda para listar sus plantillas.</p>
            )}
          </section>

          <section className="explorer-section">
            <header>
              <h2>03 · Acciones CLI</h2>
              {watchActive && <span className="pill pill--ok">watch activo</span>}
            </header>
            <div className="cli-actions-stack">
              <button
                className="tn-btn"
                disabled={!selectedTheme || !selectedTheme.sectionable || !!cliSession?.running}
                onClick={() => requestCliAction("pull")}
              >
                Descargar (`theme pull`)
              </button>
              <button
                className="tn-btn"
                disabled={!selectedTheme || !themeWorkspacePath || !!cliSession?.running}
                onClick={() => requestCliAction("fork")}
              >
                Hacer fork (`theme fork`)
              </button>
              {watchActive ? (
                <button
                  className="tn-btn tn-btn--danger"
                  onClick={() => cliSession && void bridge.cliStop(cliSession.sessionId).then(setCliSession)}
                >
                  Detener watch
                </button>
              ) : (
                <button
                  className="tn-btn"
                  disabled={!selectedTheme || !themeWorkspacePath || !!cliSession?.running}
                  onClick={() => requestCliAction("watch")}
                >
                  Iniciar watch (`theme watch`)
                </button>
              )}
            </div>
          </section>

          <section className="explorer-section explorer-section--grow">
            <header>
              <h2>04 · Sesiones</h2>
              <button className="tn-link" onClick={() => void createNewSession()} disabled={!selectedTheme}>
                + Nueva
              </button>
            </header>
            {sessions.length ? (
              <ul className="explorer-list">
                {sessions.map((session) => (
                  <li key={session.id}>
                    <button
                      className={activeSessionId === session.id ? "is-selected" : ""}
                      onClick={() => {
                        setActiveSessionId(session.id);
                        setCenterTab("chat");
                      }}
                    >
                      <span>
                        <strong>{session.title}</strong>
                        <small>{session.themeTitle}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted-empty">Envía un mensaje o crea una sesión para esta plantilla.</p>
            )}
          </section>
        </aside>

        <main className="tn-center">
          <div className="context-strip">
            <span>{selectedAlias || "sin tienda"}</span>
            <b>/</b>
            <span>{selectedTheme?.title || "sin plantilla"}</span>
            {selectedTheme && <ThemePublicationBadge productive={selectedTheme.productive} />}
            <span className="context-strip__path">{themeWorkspacePath || workspaceRoot || "—"}</span>
          </div>

          {cliSession && (
            <section className="cli-inline-session" aria-label="Sesión Tiendanube CLI">
              <header>
                <strong>tiendanube {cliSession.action}</strong>
                <span>{cliSession.running ? "En ejecución" : `Finalizado (${cliSession.exitCode ?? 0})`}</span>
              </header>
              <pre role="log" aria-live="polite">{cliSession.lines.slice(-12).join("\n") || "Ejecutando…"}</pre>
              {cliSession.running ? (
                <form onSubmit={(event) => void sendCliInput(event)}>
                  <input
                    name="cliInput"
                    type={cliSession.action === "login" ? "password" : "text"}
                    placeholder={cliSession.action === "login" ? "Pega el token de Tiendanube…" : "Respuesta para el CLI…"}
                    autoComplete="off"
                  />
                  <button className="tn-btn tn-btn--primary">Enviar</button>
                </form>
              ) : (
                <button className="tn-link" onClick={() => setCliSession(null)}>Ocultar salida</button>
              )}
            </section>
          )}

          {cliError && <p className="tn-inline-error" role="alert">{cliError}</p>}

          {centerTab === "chat" && (
            <section className="chat-studio" aria-label="Chat de estudio">
              <div className="chat-thread">
                {messages.length ? (
                  messages.map((msg) => (
                    <article key={msg.id} className={`chat-msg chat-msg--${msg.role}`}>
                      <header>
                        <strong>{msg.role === "user" ? "Tú" : msg.providerLabel || "Agente"}</strong>
                      </header>
                      <pre>{msg.content}</pre>
                    </article>
                  ))
                ) : (
                  <div className="chat-empty">
                    <h2>Estudio Tiendanube CLI</h2>
                    <p>
                      {selectedTheme
                        ? `Contexto listo para ${selectedAlias} · ${selectedTheme.title} (#${selectedTheme.id}). El agente trabajará sobre tu carpeta local sin iniciar watch ni publicar.`
                        : "Selecciona una tienda y plantilla en el explorador para iniciar una conversación."}
                    </p>
                  </div>
                )}
              </div>

              <form className="chat-composer" onSubmit={(event) => void submitChat(event)}>
                <div className="chat-composer__bar">
                  <label>
                    Perfil activo
                    <select value={activeProfile?.id ?? ""} onChange={(event) => setActiveProfileId(event.target.value)}>
                      {!enabledProfiles.length && <option value="">Configura un modelo o CLI en "Modelos y Agentes"</option>}
                      {enabledProfiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.label} ({profile.provider === "local-cli" ? profile.agentKind : profile.model})
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="tn-link" onClick={() => setCenterTab("agents")}>
                    Configurar modelos / CLIs
                  </button>
                </div>

                <textarea
                  rows={3}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="Ej. Revisa sections/header.tpl y mejora la accesibilidad del buscador en móvil…"
                  disabled={sending}
                />

                <footer>
                  <span>Carpeta local: {themeWorkspacePath || "pendiente"} · Sin publicación automática</span>
                  <button
                    className="tn-btn tn-btn--primary"
                    disabled={sending || !prompt.trim() || !selectedAlias || !selectedTheme || !activeProfile}
                  >
                    {sending ? "Ejecutando…" : "Enviar"}
                  </button>
                </footer>
                {chatError && <p className="tn-inline-error" role="alert">{chatError}</p>}
              </form>
            </section>
          )}

          {centerTab === "terminal" && (
            <TerminalPane
              bridge={bridge}
              workspacePath={themeWorkspacePath || workspaceRoot}
              selectedAlias={selectedAlias}
              selectedThemeId={selectedThemeId}
              activeCliSessionLines={cliSession?.lines ?? []}
              onStartTiendanubeAction={requestCliAction}
            />
          )}

          {centerTab === "agents" && (
            <AgentsSettings
              bridge={bridge}
              profiles={profiles}
              onProfilesChanged={() => void loadProfiles()}
            />
          )}
        </main>

        <aside className="tn-inspector" aria-label="Inspector del workspace">
          <header className="inspector-tabs">
            <button className={inspectorTab === "files" ? "is-active" : ""} onClick={() => setInspectorTab("files")}>
              Archivos ({files.length})
            </button>
            <button
              className={inspectorTab === "git" ? "is-active" : ""}
              onClick={() => {
                setInspectorTab("git");
                if (themeWorkspacePath) void refreshWorkspaceInspector(themeWorkspacePath);
              }}
            >
              Cambios ({gitStatus?.files.length ?? 0})
            </button>
          </header>

          {inspectorTab === "files" ? (
            <div className="inspector-body">
              <input
                className="inspector-search"
                value={fileFilter}
                onChange={(event) => setFileFilter(event.target.value)}
                placeholder="Filtrar archivos…"
                aria-label="Filtrar archivos"
              />
              <ul className="file-tree">
                {visibleFiles.map((entry) => (
                  <li key={entry.path}>
                    <button
                      className={entry.isDirectory ? "is-dir" : ""}
                      onClick={() => void openFilePreview(entry)}
                      disabled={entry.isDirectory}
                    >
                      <span>{entry.isDirectory ? "▸" : "·"}</span>
                      <span>{entry.path}</span>
                    </button>
                  </li>
                ))}
                {!visibleFiles.length && (
                  <p className="muted-empty">
                    {themeWorkspacePath ? "Sin archivos descargados. Usa `theme pull`." : "Selecciona una plantilla."}
                  </p>
                )}
              </ul>
              {previewFile && (
                <section className="file-preview" aria-label={`Vista previa ${previewFile.path}`}>
                  <header>
                    <strong>{previewFile.path}</strong>
                    <button className="tn-link" onClick={() => setPreviewFile(null)}>Cerrar</button>
                  </header>
                  <pre>{previewFile.content}</pre>
                </section>
              )}
            </div>
          ) : (
            <div className="inspector-body">
              {!gitStatus?.isRepo ? (
                <div className="git-empty">
                  <p>Esta carpeta de plantilla aún no tiene control de cambios Git local.</p>
                  <button className="tn-btn tn-btn--primary" onClick={() => void initLocalGit()} disabled={!themeWorkspacePath}>
                    Inicializar Git local
                  </button>
                </div>
              ) : (
                <div className="git-diff-panel">
                  <header>
                    <span>Rama: {gitStatus.branch ?? "main"}</span>
                    <span>{gitStatus.clean ? "Limpio" : `${gitStatus.files.length} archivo(s)`}</span>
                  </header>
                  <ul>
                    {gitStatus.files.map((item) => (
                      <li key={item.path}>
                        <code>{item.status}</code>
                        <span>{item.path}</span>
                      </li>
                    ))}
                  </ul>
                  {gitStatus.diff && <pre className="diff-block">{gitStatus.diff}</pre>}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      <footer className="tn-statusbar">
        <span>● Listo</span>
        <span>Tienda: {selectedAlias || "—"}</span>
        <span>Plantilla: {selectedTheme ? `${selectedTheme.title} (#${selectedTheme.id})` : "—"}</span>
        <span>{watchActive ? "Watch activo" : "Watch detenido"}</span>
        <span>100% local · Sin publicación automática</span>
      </footer>

      {pendingAction && (
        <div className="consent-dialog" role="alertdialog" aria-modal="true" aria-labelledby="tn-confirm-title">
          <strong id="tn-confirm-title">
            {pendingAction === "pull"
              ? "¿Descargar esta plantilla?"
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
          <div>
            <button className="tn-btn" onClick={() => setPendingAction(null)}>Cancelar</button>
            <button className="tn-btn tn-btn--primary" onClick={() => void executeCliAction(pendingAction)}>
              Confirmar acción
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
