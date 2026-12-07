import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  LocalAgentKind,
  LocalAgentSession,
  LocalAgentStatus,
  ModelProfile,
  ModelProviderKind,
  StudioBridge
} from "../lib/bridge";
import { Icon } from "./Icons";

const agentLabels: Record<LocalAgentKind, string> = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity"
};

const defaultModels: Record<ModelProviderKind, string> = {
  "local-cli": "default",
  openai: "gpt-4.1-mini",
  anthropic: "claude-sonnet-4-5"
};

export function AgentsSettings({
  bridge,
  profiles,
  onProfilesChanged
}: {
  bridge: StudioBridge;
  profiles: ModelProfile[];
  onProfilesChanged: () => void;
}) {
  const [statuses, setStatuses] = useState<LocalAgentStatus[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [pendingConsent, setPendingConsent] = useState<LocalAgentKind | null>(null);
  const [authSession, setAuthSession] = useState<LocalAgentSession | null>(null);

  const [provider, setProvider] = useState<ModelProviderKind>("local-cli");
  const [agentKind, setAgentKind] = useState<LocalAgentKind>("antigravity");
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("default");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const refreshAgents = useCallback(async () => {
    setLoadingAgents(true);
    try {
      setStatuses(await bridge.localAgentStatuses());
    } catch {
      setStatuses([]);
    } finally {
      setLoadingAgents(false);
    }
  }, [bridge]);

  useEffect(() => {
    void refreshAgents();
  }, [refreshAgents]);

  useEffect(() => {
    if (!authSession?.running) return;
    const timer = window.setInterval(() => {
      void bridge.localAgentAuthPoll(authSession.sessionId).then((next) => {
        setAuthSession(next);
        if (!next.running) {
          void refreshAgents();
          onProfilesChanged();
        }
      }).catch(() => setError("No se pudo leer la terminal de autenticación"));
    }, 600);
    return () => window.clearInterval(timer);
  }, [authSession?.running, authSession?.sessionId, bridge, onProfilesChanged, refreshAgents]);

  const confirmConsent = async () => {
    if (!pendingConsent) return;
    const kind = pendingConsent;
    const current = statuses.find((item) => item.kind === kind);
    setPendingConsent(null);
    setError("");
    setFeedback("");
    try {
      await bridge.localAgentSetPermission(kind, true);
      await refreshAgents();
      onProfilesChanged();
      if (current?.authenticated) {
        setFeedback(`${agentLabels[kind]} autorizado y perfil activado para el chat.`);
        return;
      }
      setAuthSession(await bridge.localAgentAuthStart(kind));
      setFeedback(`Autenticación oficial de ${agentLabels[kind]} iniciada.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `No se pudo autorizar ${agentLabels[kind]}`);
    }
  };

  const revokePermission = async (kind: LocalAgentKind) => {
    setError("");
    setFeedback("");
    try {
      await bridge.localAgentSetPermission(kind, false);
      await refreshAgents();
      setFeedback(`Permiso local de ${agentLabels[kind]} revocado.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo revocar el permiso");
    }
  };

  const submitAuthInput = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!authSession) return;
    const form = event.currentTarget;
    const value = String(new FormData(form).get("authInput") ?? "").trim();
    if (!value) return;
    try {
      await bridge.localAgentAuthInput(authSession.sessionId, value);
      form.reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo responder al CLI");
    }
  };

  const createProfile = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setFeedback("");
    try {
      await bridge.modelProfileCreate({
        label: label.trim(),
        provider,
        model: model.trim() || "default",
        agentKind: provider === "local-cli" ? agentKind : null,
        apiKey: provider === "local-cli" ? undefined : apiKey,
        enabled: true
      });
      setLabel("");
      setApiKey("");
      setFeedback("Perfil de modelo guardado localmente.");
      onProfilesChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar el perfil");
    } finally {
      setSaving(false);
    }
  };

  const toggleProfile = async (profile: ModelProfile) => {
    setError("");
    try {
      await bridge.modelProfileToggle(profile.id, !profile.enabled);
      onProfilesChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo actualizar el perfil");
    }
  };

  const deleteProfile = async (id: string) => {
    setError("");
    try {
      await bridge.modelProfileDelete(id);
      onProfilesChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo eliminar el perfil");
    }
  };

  return (
    <section className="agents-view" aria-label="Modelos y agentes locales">
      <header className="agents-view__head">
        <div>
          <span className="eyebrow">Runtimes locales y APIs cifradas</span>
          <h1>Modelos y Agentes</h1>
          <p>
            Conecta tus CLIs locales autenticados (Codex, Claude Code, Antigravity) o registra API
            Keys de OpenAI y Anthropic cifradas localmente con AES-256-GCM.
          </p>
        </div>
        <button className="btn-ghost" onClick={() => void refreshAgents()} disabled={loadingAgents}>
          <Icon name="refresh" />
          <span>{loadingAgents ? "Comprobando…" : "Comprobar CLIs"}</span>
        </button>
      </header>

      <div className="agent-grid">
        {(["codex", "claude", "antigravity"] as LocalAgentKind[]).map((kind) => {
          const item = statuses.find((s) => s.kind === kind);
          return (
            <article className={`agent-tile ${item?.authenticated ? "is-ready" : ""}`} key={kind}>
              <div className="agent-tile__top">
                <div className="agent-tile__icon">
                  <Icon name={kind === "codex" ? "terminal" : kind === "claude" ? "sparkles" : "cpu"} />
                </div>
                <div>
                  <strong>{agentLabels[kind]}</strong>
                  <small>{item?.version || (loadingAgents ? "Comprobando…" : "CLI no detectado")}</small>
                </div>
              </div>

              <div className="agent-tile__badges">
                <span className={`status-tag ${item?.authenticated ? "is-ok" : "is-warn"}`}>
                  {item?.authenticated ? "Sesión activa" : item?.installed ? "Requiere login" : "No instalado"}
                </span>
                <span className={`status-tag ${item?.permissionGranted ? "is-ok" : ""}`}>
                  {item?.permissionGranted ? "Permitido" : "Sin permiso"}
                </span>
              </div>

              <div className="agent-tile__actions">
                {item?.installed ? (
                  item.permissionGranted ? (
                    <>
                      {!item.authenticated && (
                        <button className="btn-primary" onClick={() => setPendingConsent(kind)}>
                          Iniciar sesión
                        </button>
                      )}
                      <button className="btn-ghost" onClick={() => void revokePermission(kind)}>
                        Revocar permiso
                      </button>
                    </>
                  ) : (
                    <button className="btn-primary" onClick={() => setPendingConsent(kind)}>
                      Permitir y conectar
                    </button>
                  )
                ) : (
                  <button className="btn-ghost" disabled>CLI no instalado</button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {authSession && (
        <section className="auth-box" aria-label={`Terminal de login ${agentLabels[authSession.kind]}`}>
          <header>
            <strong>{agentLabels[authSession.kind]} · Login oficial</strong>
            <span>{authSession.running ? "En ejecución…" : authSession.exitCode === 0 ? "Completado" : "Finalizado"}</span>
          </header>
          <pre role="log" aria-live="polite">
            {authSession.lines.length ? authSession.lines.join("\n") : "Iniciando autenticación…"}
          </pre>
          {authSession.running ? (
            <form onSubmit={(event) => void submitAuthInput(event)}>
              <input name="authInput" placeholder="Respuesta solicitada por el CLI…" autoComplete="off" />
              <button className="btn-primary">Enviar</button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => void bridge.localAgentAuthStop(authSession.sessionId).then(setAuthSession)}
              >
                Cancelar
              </button>
            </form>
          ) : (
            <button className="btn-ghost" onClick={() => setAuthSession(null)}>Cerrar salida</button>
          )}
        </section>
      )}

      <div className="profiles-layout">
        <form className="surface-card" onSubmit={(event) => void createProfile(event)}>
          <h3>Nuevo perfil de chat</h3>
          <label>
            Proveedor
            <select
              value={provider}
              onChange={(event) => {
                const next = event.target.value as ModelProviderKind;
                setProvider(next);
                setModel(defaultModels[next]);
              }}
            >
              <option value="local-cli">CLI Local (Codex / Claude / Agy)</option>
              <option value="openai">OpenAI (API Key cifrada)</option>
              <option value="anthropic">Anthropic (API Key cifrada)</option>
            </select>
          </label>

          {provider === "local-cli" && (
            <label>
              CLI Local
              <select value={agentKind} onChange={(event) => setAgentKind(event.target.value as LocalAgentKind)}>
                <option value="antigravity">Antigravity (`agy`)</option>
                <option value="claude">Claude Code (`claude`)</option>
                <option value="codex">Codex (`codex`)</option>
              </select>
            </label>
          )}

          <label>
            Nombre del perfil
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Ej. Antigravity Ipanema"
              required
              maxLength={120}
            />
          </label>

          <label>
            Modelo
            <input
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="default o identificador exacto"
              required
              maxLength={120}
            />
          </label>

          {provider !== "local-cli" && (
            <label>
              API Key
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="Cifrada localmente en SQLite"
                required
                autoComplete="off"
              />
            </label>
          )}

          <button className="btn-primary" disabled={saving || !label.trim()}>
            {saving ? "Guardando…" : "Guardar perfil"}
          </button>
        </form>

        <section className="surface-card">
          <h3>Perfiles guardados ({profiles.length})</h3>
          {profiles.length ? (
            <ul className="saved-profiles">
              {profiles.map((profile) => (
                <li key={profile.id}>
                  <div>
                    <strong>{profile.label}</strong>
                    <small>
                      {profile.provider === "local-cli"
                        ? `CLI ${profile.agentKind ?? "—"} · ${profile.model}`
                        : `${profile.provider} · ${profile.model} · API key cifrada`}
                    </small>
                  </div>
                  <div>
                    <span className={`status-tag ${profile.enabled ? "is-ok" : ""}`}>
                      {profile.enabled ? "Activo" : "Inactivo"}
                    </span>
                    <button className="btn-ghost" onClick={() => void toggleProfile(profile)}>
                      {profile.enabled ? "Desactivar" : "Activar"}
                    </button>
                    <button className="btn-danger" onClick={() => void deleteProfile(profile.id)}>
                      Eliminar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted-copy">Aún no hay perfiles configurados en este dispositivo.</p>
          )}
        </section>
      </div>

      {feedback && <p className="inline-alert inline-alert--ok" role="status">{feedback}</p>}
      {error && <p className="inline-alert inline-alert--error" role="alert">{error}</p>}

      {pendingConsent && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="consent-title">
            <strong id="consent-title">¿Permitir el uso de {agentLabels[pendingConsent]}?</strong>
            <p>
              Se ejecutará el CLI oficial instalado en este equipo. Las credenciales permanecen en
              el almacén del proveedor y nunca autorizan publicar plantillas ni activar watch.
            </p>
            <div className="modal-card__actions">
              <button className="btn-ghost" onClick={() => setPendingConsent(null)}>Cancelar</button>
              <button className="btn-primary" onClick={() => void confirmConsent()}>Permitir uso local</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
