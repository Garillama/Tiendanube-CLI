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

const fallbackInstallHints: Record<LocalAgentKind, string> = {
  antigravity: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  codex: "npm install -g --prefix ~/.local @openai/codex@latest",
  claude: "npm install -g --prefix ~/.local @anthropic-ai/claude-code@latest"
};

export function AgentsSettings({
  bridge,
  profiles,
  onProfilesChanged,
  onAgentsChanged
}: {
  bridge: StudioBridge;
  profiles: ModelProfile[];
  onProfilesChanged: () => void;
  onAgentsChanged?: () => void;
}) {
  const [statuses, setStatuses] = useState<LocalAgentStatus[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [pendingConsent, setPendingConsent] = useState<LocalAgentKind | null>(null);
  const [pendingInstall, setPendingInstall] = useState<{ kind: LocalAgentKind; update: boolean } | null>(null);
  const [cliTaskKind, setCliTaskKind] = useState<"auth" | "install">("auth");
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
      onAgentsChanged?.();
    } catch {
      setStatuses([]);
    } finally {
      setLoadingAgents(false);
    }
  }, [bridge, onAgentsChanged]);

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
          if (cliTaskKind === "install") {
            if (next.exitCode === 0) {
              setFeedback(`${agentLabels[next.kind]} instalado o actualizado correctamente. Ya puedes permitir su uso e iniciar sesión.`);
            } else {
              setError(`La instalación de ${agentLabels[next.kind]} terminó con código ${next.exitCode ?? 1}.`);
            }
          }
        }
      }).catch(() => setError("No se pudo leer la terminal del proceso"));
    }, 600);
    return () => window.clearInterval(timer);
  }, [authSession?.running, authSession?.sessionId, bridge, cliTaskKind, onProfilesChanged, refreshAgents]);

  const confirmInstall = async () => {
    if (!pendingInstall) return;
    const { kind, update } = pendingInstall;
    setPendingInstall(null);
    setError("");
    setFeedback("");
    if (!bridge.localAgentInstallStart) {
      setError("Instalador local no disponible en este entorno.");
      return;
    }
    try {
      setCliTaskKind("install");
      setAuthSession(await bridge.localAgentInstallStart(kind));
      setFeedback(`${update ? "Actualización" : "Instalación"} oficial de ${agentLabels[kind]} iniciada.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `No se pudo instalar ${agentLabels[kind]}`);
    }
  };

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
        setFeedback(`${agentLabels[kind]} autorizado y perfil activado para el chat y orquestación.`);
        return;
      }
      setCliTaskKind("auth");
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
          <h1>Modelos y Agentes</h1>
          <p>
            Instala y conecta tus CLIs locales (Antigravity `agy`, Codex y Claude Code) o guarda
            API Keys de OpenAI y Anthropic cifradas localmente con AES-256-GCM.
          </p>
        </div>
        <button className="btn-ghost" onClick={() => void refreshAgents()} disabled={loadingAgents}>
          <Icon name="refresh" />
          <span>{loadingAgents ? "Comprobando…" : "Comprobar CLIs"}</span>
        </button>
      </header>

      <div className="orchestration-readiness">
        <div className="orchestration-readiness__info">
          <Icon name="workflow" />
          <div>
            <strong>Orquestación Dual (Antigravity `agy` + Codex `codex`)</strong>
            <small>
              {statuses.find((s) => s.kind === "antigravity")?.installed &&
              statuses.find((s) => s.kind === "codex")?.installed
                ? statuses.find((s) => s.kind === "antigravity")?.permissionGranted &&
                  statuses.find((s) => s.kind === "codex")?.permissionGranted
                  ? "Ambos CLIs están instalados y autorizados para planificar, implementar y revisar en equipo."
                  : "Ambos CLIs están instalados. Pulsa «Permitir y conectar» en el que falte para orquestar."
                : "Instala y conecta Antigravity (agy) y Codex para habilitar el modo Orquestación en Chat."}
            </small>
          </div>
        </div>
        <span
          className={`status-tag ${
            statuses.find((s) => s.kind === "antigravity")?.permissionGranted &&
            statuses.find((s) => s.kind === "codex")?.permissionGranted
              ? "is-ok"
              : "is-warn"
          }`}
        >
          {statuses.find((s) => s.kind === "antigravity")?.permissionGranted &&
          statuses.find((s) => s.kind === "codex")?.permissionGranted
            ? "Orquestación habilitada"
            : "Configuración pendiente"}
        </span>
      </div>

      <table className="agent-table" aria-label="CLIs de agentes locales">
        <thead>
          <tr>
            <th>Agente CLI</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {(["antigravity", "codex", "claude"] as LocalAgentKind[]).map((kind) => {
            const item = statuses.find((s) => s.kind === kind);
            const installHint = item?.installHint || fallbackInstallHints[kind];
            return (
              <tr key={kind}>
                <td>
                  <div className="agent-row__identity">
                    <div className="agent-row__icon">
                      <Icon name={kind === "codex" ? "terminal" : kind === "claude" ? "sparkles" : "cpu"} />
                    </div>
                    <div>
                      <strong>{agentLabels[kind]}</strong>
                      <small>{item?.version || (loadingAgents ? "Comprobando…" : "CLI no detectado")}</small>
                      <code className="agent-row__cmd" title={installHint}>{installHint}</code>
                    </div>
                  </div>
                </td>
                <td>
                  <div className="agent-row__badges">
                    <span className={`status-tag ${item?.authenticated ? "is-ok" : "is-warn"}`}>
                      {item?.authenticated ? "Sesión activa" : item?.installed ? "Requiere login" : "No instalado"}
                    </span>
                    <span className={`status-tag ${item?.permissionGranted ? "is-ok" : ""}`}>
                      {item?.permissionGranted ? "Permitido" : "Sin permiso"}
                    </span>
                  </div>
                </td>
                <td>
                  <div className="agent-row__actions">
                    {item?.installed ? (
                      <>
                        {item.permissionGranted ? (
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
                        )}
                        <button
                          className="btn-ghost"
                          onClick={() => setPendingInstall({ kind, update: true })}
                        >
                          Actualizar CLI
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn-primary"
                        onClick={() => setPendingInstall({ kind, update: false })}
                        disabled={loadingAgents || Boolean(authSession?.running)}
                      >
                        Instalar {agentLabels[kind]}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {authSession && (
        <section className="auth-box" aria-label={`Terminal de ${cliTaskKind === "install" ? "instalación" : "login"} ${agentLabels[authSession.kind]}`}>
          <header>
            <strong>
              {agentLabels[authSession.kind]} · {cliTaskKind === "install" ? "Instalador oficial" : "Login oficial"}
            </strong>
            <span>{authSession.running ? "En ejecución…" : authSession.exitCode === 0 ? "Completado" : "Finalizado"}</span>
          </header>
          <pre role="log" aria-live="polite">
            {authSession.lines.length
              ? authSession.lines.join("\n")
              : cliTaskKind === "install"
                ? "Iniciando instalación oficial…"
                : "Iniciando autenticación…"}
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

      <div className="profiles-section">
        <form className="flat-block" onSubmit={(event) => void createProfile(event)}>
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

        <section className="flat-block">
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

      {pendingInstall && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="install-title">
            <strong id="install-title">
              {pendingInstall.update ? "¿Actualizar" : "¿Instalar"} el CLI oficial de {agentLabels[pendingInstall.kind]}?
            </strong>
            <p>
              Se ejecutará el instalador oficial en tu espacio de usuario (`~/.local`):
            </p>
            <code className="modal-cmd">
              {statuses.find((s) => s.kind === pendingInstall.kind)?.installHint || fallbackInstallHints[pendingInstall.kind]}
            </code>
            <div className="modal-card__actions">
              <button className="btn-ghost" onClick={() => setPendingInstall(null)}>Cancelar</button>
              <button className="btn-primary" onClick={() => void confirmInstall()}>
                {pendingInstall.update ? "Confirmar actualización" : "Confirmar instalación"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
