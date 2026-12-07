import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  LocalAgentKind,
  LocalAgentSession,
  LocalAgentStatus,
  ModelProfile,
  ModelProviderKind,
  StudioBridge
} from "../lib/bridge";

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
  const [agentKind, setAgentKind] = useState<LocalAgentKind>("claude");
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
        if (!next.running) void refreshAgents();
      }).catch(() => setError("No se pudo leer la terminal de autenticación"));
    }, 600);
    return () => window.clearInterval(timer);
  }, [authSession?.running, authSession?.sessionId, bridge, refreshAgents]);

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
      if (current?.authenticated) {
        setFeedback(`${agentLabels[kind]} autorizado para sesiones locales en este equipo.`);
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
      setFeedback(`Permiso local de ${agentLabels[kind]} revocado. Su sesión oficial no se cerró.`);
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
    <section className="agents-panel" aria-label="Modelos y agentes locales">
      <header className="agents-panel__header">
        <div>
          <span>Estilo Orca · Autenticación oficial o API Key</span>
          <h2>Modelos y Agentes Locales</h2>
          <p>
            Usa tus suscripciones locales (Codex, Claude Code, Antigravity) sin copiar tokens, o
            conecta una API Key de OpenAI / Anthropic cifrada localmente con AES-256-GCM en SQLite.
          </p>
        </div>
        <button className="tn-btn" onClick={() => void refreshAgents()} disabled={loadingAgents}>
          {loadingAgents ? "Comprobando…" : "Comprobar CLIs"}
        </button>
      </header>

      <div className="agent-cards">
        {(["codex", "claude", "antigravity"] as LocalAgentKind[]).map((kind) => {
          const item = statuses.find((s) => s.kind === kind);
          return (
            <article className="agent-card" key={kind}>
              <div className="agent-card__head">
                <strong>{agentLabels[kind]}</strong>
                <small>{item?.version || (loadingAgents ? "Comprobando…" : "CLI no detectado")}</small>
              </div>
              <div className="agent-card__pills">
                <span className={`pill ${item?.authenticated ? "pill--ok" : "pill--warn"}`}>
                  {item?.authenticated ? "Sesión iniciada" : item?.installed ? "Requiere login" : "No instalado"}
                </span>
                <span className={`pill ${item?.permissionGranted ? "pill--ok" : "pill--muted"}`}>
                  {item?.permissionGranted ? "Permitido" : "Sin permiso"}
                </span>
              </div>
              <div className="agent-card__actions">
                {item?.installed ? (
                  item.permissionGranted ? (
                    <>
                      {!item.authenticated && (
                        <button className="tn-btn tn-btn--primary" onClick={() => setPendingConsent(kind)}>
                          Iniciar sesión
                        </button>
                      )}
                      <button className="tn-btn" onClick={() => void revokePermission(kind)}>
                        Revocar permiso
                      </button>
                    </>
                  ) : (
                    <button className="tn-btn tn-btn--primary" onClick={() => setPendingConsent(kind)}>
                      Permitir y conectar
                    </button>
                  )
                ) : (
                  <button className="tn-btn" disabled>CLI no instalado</button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {authSession && (
        <section className="auth-terminal" aria-label={`Terminal de login ${agentLabels[authSession.kind]}`}>
          <header>
            <strong>{agentLabels[authSession.kind]} · Login oficial</strong>
            <span>{authSession.running ? "En ejecución" : authSession.exitCode === 0 ? "Completado" : "Finalizado"}</span>
          </header>
          <pre role="log" aria-live="polite">
            {authSession.lines.length ? authSession.lines.join("\n") : "Iniciando autenticación…"}
          </pre>
          {authSession.running ? (
            <form onSubmit={(event) => void submitAuthInput(event)}>
              <input name="authInput" placeholder="Respuesta solicitada por el CLI…" autoComplete="off" />
              <button className="tn-btn tn-btn--primary">Enviar</button>
              <button
                type="button"
                className="tn-btn tn-btn--danger"
                onClick={() => void bridge.localAgentAuthStop(authSession.sessionId).then(setAuthSession)}
              >
                Cancelar
              </button>
            </form>
          ) : (
            <button className="tn-btn" onClick={() => setAuthSession(null)}>Cerrar terminal</button>
          )}
        </section>
      )}

      <div className="profiles-grid">
        <form className="profile-form" onSubmit={(event) => void createProfile(event)}>
          <h3>Nuevo perfil de chat</h3>
          <label>
            Modo de proveedor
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
                <option value="claude">Claude Code (`claude`)</option>
                <option value="codex">Codex (`codex`)</option>
                <option value="antigravity">Antigravity (`agy`)</option>
              </select>
            </label>
          )}

          <label>
            Nombre del perfil
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Ej. Claude Ipanema Local"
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
                placeholder="Se cifra en SQLite local"
                required
                autoComplete="off"
              />
            </label>
          )}

          <button className="tn-btn tn-btn--primary" disabled={saving || !label.trim()}>
            {saving ? "Guardando…" : "Guardar perfil"}
          </button>
        </form>

        <div className="profile-list">
          <h3>Perfiles configurados ({profiles.length})</h3>
          {profiles.length ? (
            <ul>
              {profiles.map((profile) => (
                <li key={profile.id}>
                  <div>
                    <strong>{profile.label}</strong>
                    <small>
                      {profile.provider === "local-cli"
                        ? `CLI ${profile.agentKind ?? "—"} · modelo ${profile.model}`
                        : `${profile.provider} · ${profile.model} · API key cifrada`}
                    </small>
                  </div>
                  <div className="profile-list__actions">
                    <button className="tn-btn" onClick={() => void toggleProfile(profile)}>
                      {profile.enabled ? "Activo" : "Inactivo"}
                    </button>
                    <button className="tn-btn tn-btn--danger" onClick={() => void deleteProfile(profile.id)}>
                      Eliminar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted-empty">Aún no hay perfiles guardados. Crea uno para usar el chat.</p>
          )}
        </div>
      </div>

      {feedback && <p className="tn-inline-ok" role="status">{feedback}</p>}
      {error && <p className="tn-inline-error" role="alert">{error}</p>}

      {pendingConsent && (
        <div className="consent-dialog" role="alertdialog" aria-modal="true" aria-labelledby="consent-title">
          <strong id="consent-title">¿Permitir que Tiendanube-CLI use {agentLabels[pendingConsent]}?</strong>
          <p>
            Se ejecutará únicamente el CLI oficial instalado en este equipo. Las credenciales permanecen en el
            almacén del proveedor y este permiso no autoriza iniciar `watch` ni publicar plantillas.
          </p>
          <div>
            <button className="tn-btn" onClick={() => setPendingConsent(null)}>Cancelar</button>
            <button className="tn-btn tn-btn--primary" onClick={() => void confirmConsent()}>Permitir uso local</button>
          </div>
        </div>
      )}
    </section>
  );
}
