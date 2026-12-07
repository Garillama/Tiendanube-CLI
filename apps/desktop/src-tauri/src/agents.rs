use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};

use crate::config::{enriched_path_env, home_dir, resolve_binary};
use crate::storage::{ChatMessage, CreateModelProfileRequest, ModelProviderKind, StorageState};
use crate::tiendanube::{
    capture_stream, cli_input_bytes, new_session_id, strip_ansi, validate_cli_input,
};
use crate::workspace::{git_status_for_workspace, resolve_workspace_root, validate_workspace};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LocalAgentKind {
    Codex,
    Claude,
    Antigravity,
}

impl LocalAgentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Antigravity => "antigravity",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentStatus {
    pub kind: LocalAgentKind,
    pub installed: bool,
    pub version: Option<String>,
    pub authenticated: bool,
    pub permission_granted: bool,
    pub install_hint: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentRoleMode {
    ReadOnly,
    WorkspaceWrite,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum OrchestrationStrategy {
    PlanImplementReview,
    DualCouncil,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrateChatRequest {
    pub session_id: String,
    pub strategy: OrchestrationStrategy,
    pub planner_kind: LocalAgentKind,
    pub planner_model: String,
    pub implementer_kind: LocalAgentKind,
    pub implementer_model: String,
    pub prompt: String,
    pub workspace_path: Option<String>,
    pub store_alias: String,
    pub theme_id: String,
    pub theme_title: String,
    pub theme_productive: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationProgressEvent {
    pub session_id: String,
    pub step: u8,
    pub total_steps: u8,
    pub agent_kind: LocalAgentKind,
    pub role_label: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentSession {
    pub session_id: String,
    pub kind: LocalAgentKind,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub lines: Vec<String>,
}

struct LocalAgentSessionEntry {
    kind: LocalAgentKind,
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Arc<Mutex<Vec<String>>>,
}

#[derive(Default)]
pub struct LocalAgentState {
    sessions: Mutex<HashMap<String, LocalAgentSessionEntry>>,
}

impl Drop for LocalAgentState {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for entry in sessions.values_mut() {
                if entry.child.try_wait().ok().flatten().is_none() {
                    let _ = entry.child.kill();
                    let _ = entry.child.wait();
                }
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendChatMessageRequest {
    pub session_id: String,
    pub profile_id: String,
    pub prompt: String,
    pub workspace_path: Option<String>,
    pub store_alias: String,
    pub theme_id: String,
    pub theme_title: String,
    pub theme_productive: bool,
}

fn permission_key(kind: LocalAgentKind) -> String {
    format!("agent_permission_{}", kind.as_str())
}

pub fn local_agent_binary_name(kind: LocalAgentKind) -> &'static str {
    match kind {
        LocalAgentKind::Codex => "codex",
        LocalAgentKind::Claude => "claude",
        LocalAgentKind::Antigravity => "agy",
    }
}

pub fn resolve_local_agent_binary(kind: LocalAgentKind) -> Option<PathBuf> {
    resolve_binary(local_agent_binary_name(kind))
}

pub fn local_agent_install_hint(kind: LocalAgentKind, installed: bool) -> String {
    match kind {
        LocalAgentKind::Codex => {
            #[cfg(target_os = "windows")]
            {
                "npm install -g @openai/codex@latest".into()
            }
            #[cfg(not(target_os = "windows"))]
            {
                "npm install -g --prefix ~/.local @openai/codex@latest".into()
            }
        }
        LocalAgentKind::Claude => {
            #[cfg(target_os = "windows")]
            {
                "npm install -g @anthropic-ai/claude-code@latest".into()
            }
            #[cfg(not(target_os = "windows"))]
            {
                "npm install -g --prefix ~/.local @anthropic-ai/claude-code@latest".into()
            }
        }
        LocalAgentKind::Antigravity => {
            if installed {
                "agy update".into()
            } else {
                #[cfg(target_os = "windows")]
                {
                    "irm https://antigravity.google/cli/install.ps1 | iex".into()
                }
                #[cfg(not(target_os = "windows"))]
                {
                    "curl -fsSL https://antigravity.google/cli/install.sh | bash".into()
                }
            }
        }
    }
}

pub fn local_agent_exec_arguments(
    kind: LocalAgentKind,
    model: &str,
    prompt: &str,
    role_mode: AgentRoleMode,
) -> Vec<String> {
    let mut args = Vec::new();
    let custom_model = !model.trim().is_empty() && model.trim() != "default";
    match kind {
        LocalAgentKind::Codex => {
            args.push("exec".into());
            args.push("--skip-git-repo-check".into());
            args.push("--sandbox".into());
            args.push(match role_mode {
                AgentRoleMode::ReadOnly => "read-only".into(),
                AgentRoleMode::WorkspaceWrite => "workspace-write".into(),
            });
            if custom_model {
                args.push("--model".into());
                args.push(model.trim().to_owned());
            }
            args.push(prompt.to_owned());
        }
        LocalAgentKind::Claude => {
            args.push("-p".into());
            args.push(prompt.to_owned());
            if custom_model {
                args.push("--model".into());
                args.push(model.trim().to_owned());
            }
        }
        LocalAgentKind::Antigravity => {
            args.push("-p".into());
            args.push(prompt.to_owned());
            args.push("--output-format".into());
            args.push("text".into());
            args.push("--mode".into());
            args.push(match role_mode {
                AgentRoleMode::ReadOnly => "plan".into(),
                AgentRoleMode::WorkspaceWrite => "accept-edits".into(),
            });
            if custom_model {
                args.push("--model".into());
                args.push(model.trim().to_owned());
            }
        }
    }
    args
}

pub fn local_agent_auth_arguments(kind: LocalAgentKind) -> &'static [&'static str] {
    match kind {
        LocalAgentKind::Codex => &["login", "--device-auth"],
        LocalAgentKind::Claude => &["auth", "login"],
        LocalAgentKind::Antigravity => &["acp", "--login"],
    }
}

pub fn local_agent_status_arguments(kind: LocalAgentKind) -> &'static [&'static str] {
    match kind {
        LocalAgentKind::Codex => &["login", "status"],
        LocalAgentKind::Claude => &["auth", "status"],
        LocalAgentKind::Antigravity => &["models"],
    }
}

fn command_output_with_timeout(
    command: &mut Command,
    timeout: Duration,
) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "local_agent_command_unavailable")?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("local_agent_output_unavailable")?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or("local_agent_output_unavailable")?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stderr.read_to_end(&mut bytes);
        bytes
    });
    let started = Instant::now();
    let success = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|_| "local_agent_status_unavailable")?
        {
            break status.success();
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            break false;
        }
        thread::sleep(Duration::from_millis(25));
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok((success, stdout, stderr))
}

fn local_agent_status_blocking(kind: LocalAgentKind, permission_granted: bool) -> LocalAgentStatus {
    let Some(binary) = resolve_local_agent_binary(kind) else {
        return LocalAgentStatus {
            kind,
            installed: false,
            version: None,
            authenticated: false,
            permission_granted,
            install_hint: local_agent_install_hint(kind, false),
        };
    };
    let version = command_output_with_timeout(
        Command::new(&binary)
            .arg("--version")
            .env("NO_COLOR", "1")
            .env("PATH", enriched_path_env()),
        Duration::from_secs(3),
    )
    .ok()
    .filter(|output| output.0)
    .map(|output| {
        let text = if output.1.is_empty() {
            &output.2
        } else {
            &output.1
        };
        strip_ansi(&String::from_utf8_lossy(text)).trim().to_owned()
    })
    .filter(|value| !value.is_empty());

    let status = command_output_with_timeout(
        Command::new(&binary)
            .args(local_agent_status_arguments(kind))
            .env("NO_COLOR", "1")
            .env("PATH", enriched_path_env()),
        Duration::from_secs(8),
    );
    let authenticated = match (kind, status) {
        (LocalAgentKind::Claude, Ok((true, stdout, _))) => serde_json::from_slice::<Value>(&stdout)
            .ok()
            .and_then(|value| value.get("loggedIn").and_then(Value::as_bool))
            .unwrap_or(false),
        (_, Ok((success, _, _))) => success,
        _ => false,
    };
    LocalAgentStatus {
        kind,
        installed: true,
        version,
        authenticated,
        permission_granted,
        install_hint: local_agent_install_hint(kind, true),
    }
}

#[tauri::command]
pub async fn local_agent_statuses(
    storage: State<'_, StorageState>,
) -> Result<Vec<LocalAgentStatus>, String> {
    let permissions = [
        LocalAgentKind::Codex,
        LocalAgentKind::Claude,
        LocalAgentKind::Antigravity,
    ]
    .into_iter()
    .map(|kind| {
        let granted = storage
            .get_preference(&permission_key(kind))
            .ok()
            .flatten()
            .as_deref()
            == Some("granted");
        (kind, granted)
    })
    .collect::<Vec<_>>();

    tauri::async_runtime::spawn_blocking(move || {
        permissions
            .into_iter()
            .map(|(kind, granted)| local_agent_status_blocking(kind, granted))
            .collect()
    })
    .await
    .map_err(|_| "local_agent_status_failed".into())
}

fn agent_display_label(kind: LocalAgentKind) -> &'static str {
    match kind {
        LocalAgentKind::Codex => "Codex CLI",
        LocalAgentKind::Claude => "Claude Code",
        LocalAgentKind::Antigravity => "Antigravity (agy)",
    }
}

pub fn ensure_profile_for_local_agent(storage: &StorageState, kind: LocalAgentKind) {
    let Ok(profiles) = storage.list_profiles() else {
        return;
    };
    let exists = profiles.iter().any(|profile| {
        profile.provider == ModelProviderKind::LocalCli
            && profile.agent_kind.as_deref() == Some(kind.as_str())
    });
    if !exists {
        let _ = storage.create_profile(CreateModelProfileRequest {
            label: agent_display_label(kind).into(),
            provider: ModelProviderKind::LocalCli,
            model: "default".into(),
            agent_kind: Some(kind.as_str().into()),
            api_key: None,
            enabled: Some(true),
        });
    }
}

pub fn sync_granted_agent_profiles(storage: &StorageState) {
    for kind in [
        LocalAgentKind::Antigravity,
        LocalAgentKind::Claude,
        LocalAgentKind::Codex,
    ] {
        let granted = storage
            .get_preference(&permission_key(kind))
            .ok()
            .flatten()
            .as_deref()
            == Some("granted");
        if granted && resolve_local_agent_binary(kind).is_some() {
            ensure_profile_for_local_agent(storage, kind);
        }
    }
}

#[tauri::command]
pub fn local_agent_set_permission(
    kind: LocalAgentKind,
    granted: bool,
    storage: State<'_, StorageState>,
) -> Result<(), String> {
    if granted {
        storage.set_preference(&permission_key(kind), "granted")?;
        if resolve_local_agent_binary(kind).is_some() {
            ensure_profile_for_local_agent(&storage, kind);
        }
        Ok(())
    } else {
        storage.delete_preference(&permission_key(kind))
    }
}

fn local_agent_session_snapshot(
    session_id: &str,
    entry: &mut LocalAgentSessionEntry,
) -> Result<LocalAgentSession, String> {
    let status = entry
        .child
        .try_wait()
        .map_err(|_| "local_agent_status_unavailable")?;
    let lines = entry
        .lines
        .lock()
        .map_err(|_| "local_agent_output_unavailable")?
        .clone();
    Ok(LocalAgentSession {
        session_id: session_id.to_owned(),
        kind: entry.kind,
        running: status.is_none(),
        exit_code: status.and_then(|value| value.code()),
        lines,
    })
}

fn spawn_agent_session(
    kind: LocalAgentKind,
    mut command: Command,
    state: &State<'_, LocalAgentState>,
    initial_line: Option<String>,
) -> Result<LocalAgentSession, String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "local_agent_state_unavailable")?;
    sessions.retain(|_, entry| entry.child.try_wait().ok().flatten().is_none());
    if sessions.len() >= 3 {
        return Err("local_agent_session_limit".into());
    }
    let mut child = command
        .env("NO_COLOR", "1")
        .env("PATH", enriched_path_env())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "local_agent_start_failed")?;
    let stdin = child.stdin.take();
    let lines = Arc::new(Mutex::new(initial_line.into_iter().collect()));
    if let Some(stdout) = child.stdout.take() {
        capture_stream(stdout, Arc::clone(&lines));
    }
    if let Some(stderr) = child.stderr.take() {
        capture_stream(stderr, Arc::clone(&lines));
    }
    let session_id = format!("agent-{}", new_session_id());
    sessions.insert(
        session_id.clone(),
        LocalAgentSessionEntry {
            kind,
            child,
            stdin,
            lines,
        },
    );
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("local_agent_session_missing")?;
    local_agent_session_snapshot(&session_id, entry)
}

#[tauri::command]
pub fn local_agent_install_start(
    kind: LocalAgentKind,
    state: State<'_, LocalAgentState>,
    storage: State<'_, StorageState>,
) -> Result<LocalAgentSession, String> {
    let root = resolve_workspace_root(&storage)?;
    let local_prefix = home_dir().join(".local");
    let _ = fs::create_dir_all(local_prefix.join("bin"));
    let installed_binary = resolve_local_agent_binary(kind);
    let hint = local_agent_install_hint(kind, installed_binary.is_some());

    let mut command = match kind {
        LocalAgentKind::Codex | LocalAgentKind::Claude => {
            let npm = resolve_binary("npm").ok_or("npm_not_installed")?;
            let package = if kind == LocalAgentKind::Codex {
                "@openai/codex@latest"
            } else {
                "@anthropic-ai/claude-code@latest"
            };
            let mut cmd = Command::new(npm);
            #[cfg(target_os = "windows")]
            cmd.args(["install", "-g", package]);
            #[cfg(not(target_os = "windows"))]
            cmd.args([
                "install",
                "-g",
                "--prefix",
                &local_prefix.to_string_lossy(),
                package,
            ]);
            cmd
        }
        LocalAgentKind::Antigravity => {
            if let Some(agy) = installed_binary {
                let mut cmd = Command::new(agy);
                cmd.arg("update");
                cmd
            } else {
                #[cfg(target_os = "windows")]
                {
                    let ps = resolve_binary("powershell").ok_or("powershell_not_installed")?;
                    let mut cmd = Command::new(ps);
                    cmd.args([
                        "-NoProfile",
                        "-Command",
                        "irm https://antigravity.google/cli/install.ps1 | iex",
                    ]);
                    cmd
                }
                #[cfg(not(target_os = "windows"))]
                {
                    let bash = resolve_binary("bash").ok_or("bash_not_installed")?;
                    if resolve_binary("curl").is_none() {
                        return Err("curl_not_installed".into());
                    }
                    let mut cmd = Command::new(bash);
                    cmd.args([
                        "-lc",
                        "curl -fsSL https://antigravity.google/cli/install.sh | bash",
                    ]);
                    cmd
                }
            }
        }
    };
    command.current_dir(root);
    spawn_agent_session(kind, command, &state, Some(format!("$ {hint}")))
}

#[tauri::command]
pub fn local_agent_auth_start(
    kind: LocalAgentKind,
    state: State<'_, LocalAgentState>,
    storage: State<'_, StorageState>,
) -> Result<LocalAgentSession, String> {
    let binary = resolve_local_agent_binary(kind).ok_or("local_agent_not_installed")?;
    let root = resolve_workspace_root(&storage)?;
    let mut command = Command::new(binary);
    command
        .args(local_agent_auth_arguments(kind))
        .current_dir(root);
    spawn_agent_session(kind, command, &state, None)
}

#[tauri::command]
pub fn local_agent_auth_poll(
    session_id: String,
    state: State<'_, LocalAgentState>,
) -> Result<LocalAgentSession, String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "local_agent_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("local_agent_session_not_found")?;
    local_agent_session_snapshot(&session_id, entry)
}

#[tauri::command]
pub fn local_agent_auth_input(
    session_id: String,
    value: String,
    state: State<'_, LocalAgentState>,
) -> Result<(), String> {
    validate_cli_input(&value)?;
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "local_agent_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("local_agent_session_not_found")?;
    let stdin = entry
        .stdin
        .as_mut()
        .ok_or("local_agent_input_unavailable")?;
    stdin
        .write_all(&cli_input_bytes(&value))
        .and_then(|_| stdin.flush())
        .map_err(|_| "local_agent_input_failed".into())
}

#[tauri::command]
pub fn local_agent_auth_stop(
    session_id: String,
    state: State<'_, LocalAgentState>,
) -> Result<LocalAgentSession, String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "local_agent_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("local_agent_session_not_found")?;
    if entry
        .child
        .try_wait()
        .map_err(|_| "local_agent_status_unavailable")?
        .is_none()
    {
        entry.child.kill().map_err(|_| "local_agent_stop_failed")?;
        entry.child.wait().map_err(|_| "local_agent_stop_failed")?;
    }
    local_agent_session_snapshot(&session_id, entry)
}

fn format_theme_system_context(
    store_alias: &str,
    theme_title: &str,
    theme_id: &str,
    theme_productive: bool,
    workspace: &Path,
) -> String {
    let pub_state = if theme_productive {
        "LIVE (publicada)"
    } else {
        "NO LIVE (borrador)"
    };
    format!(
        "Eres un asistente especialista en plantillas Tiendanube (especialmente temas seccionables Ipanema y Tiendanube CLI).\n\
         Contexto activo:\n\
         - Tienda (alias): {}\n\
         - Plantilla: {} (#{}, {})\n\
         - Workspace local: {}\n\
         Reglas estrictas: responde en español; nunca ejecutes `tiendanube theme watch`, `theme fork` ni publiques cambios a producción sin confirmación explícita del usuario.",
        store_alias,
        theme_title,
        theme_id,
        pub_state,
        workspace.display()
    )
}

fn build_theme_system_context(request: &SendChatMessageRequest, workspace: &Path) -> String {
    format_theme_system_context(
        &request.store_alias,
        &request.theme_title,
        &request.theme_id,
        request.theme_productive,
        workspace,
    )
}

fn execute_local_cli_turn_with_role(
    kind: LocalAgentKind,
    model: &str,
    full_prompt: &str,
    workspace: &Path,
    role_mode: AgentRoleMode,
) -> Result<String, String> {
    let binary = resolve_local_agent_binary(kind).ok_or("local_agent_not_installed")?;
    let mut command = Command::new(binary);
    command
        .current_dir(workspace)
        .env("NO_COLOR", "1")
        .env("PATH", enriched_path_env())
        .args(local_agent_exec_arguments(
            kind,
            model,
            full_prompt,
            role_mode,
        ));

    let (success, stdout, stderr) =
        command_output_with_timeout(&mut command, Duration::from_secs(300))?;
    let text = strip_ansi(&String::from_utf8_lossy(&stdout))
        .trim()
        .to_owned();
    if !success && text.is_empty() {
        let err = strip_ansi(&String::from_utf8_lossy(&stderr))
            .trim()
            .to_owned();
        return Err(if err.is_empty() {
            "local_agent_execution_failed".into()
        } else {
            err
        });
    }
    Ok(if text.is_empty() {
        "El agente finalizó sin texto de salida.".into()
    } else {
        text
    })
}

fn execute_local_cli_turn(
    kind: LocalAgentKind,
    model: &str,
    full_prompt: &str,
    workspace: &Path,
) -> Result<String, String> {
    execute_local_cli_turn_with_role(
        kind,
        model,
        full_prompt,
        workspace,
        AgentRoleMode::WorkspaceWrite,
    )
}

async fn execute_openai_turn(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    history: &[ChatMessage],
    user_prompt: &str,
) -> Result<String, String> {
    let mut messages = vec![json!({ "role": "system", "content": system_prompt })];
    for item in history.iter().rev().take(12).rev() {
        if matches!(item.role.as_str(), "user" | "assistant") {
            messages.push(json!({ "role": item.role, "content": item.content }));
        }
    }
    messages.push(json!({ "role": "user", "content": user_prompt }));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "http_client_unavailable")?;
    let response = client
        .post("https://api.openai.com/v1/chat/completions")
        .bearer_auth(api_key)
        .json(&json!({ "model": model, "messages": messages }))
        .send()
        .await
        .map_err(|_| "openai_request_failed")?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "openai_response_invalid")?;
    if !status.is_success() {
        let msg = payload
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("openai_api_error");
        return Err(msg.to_owned());
    }
    payload
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "openai_empty_response".into())
}

async fn execute_anthropic_turn(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    history: &[ChatMessage],
    user_prompt: &str,
) -> Result<String, String> {
    let mut messages = Vec::new();
    for item in history.iter().rev().take(12).rev() {
        if matches!(item.role.as_str(), "user" | "assistant") {
            messages.push(json!({ "role": item.role, "content": item.content }));
        }
    }
    messages.push(json!({ "role": "user", "content": user_prompt }));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "http_client_unavailable")?;
    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({
            "model": model,
            "max_tokens": 2048,
            "system": system_prompt,
            "messages": messages
        }))
        .send()
        .await
        .map_err(|_| "anthropic_request_failed")?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "anthropic_response_invalid")?;
    if !status.is_success() {
        let msg = payload
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("anthropic_api_error");
        return Err(msg.to_owned());
    }
    payload
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "anthropic_empty_response".into())
}

#[tauri::command]
pub async fn chat_send_message(
    request: SendChatMessageRequest,
    storage: State<'_, StorageState>,
) -> Result<Vec<ChatMessage>, String> {
    let prompt = request.prompt.trim().to_owned();
    if prompt.is_empty() || prompt.len() > 20_000 {
        return Err("invalid_chat_prompt".into());
    }
    let _session = storage.get_chat_session(&request.session_id)?;
    let profile_secret = storage.get_profile_with_secret(&request.profile_id)?;
    if !profile_secret.profile.enabled {
        return Err("profile_disabled".into());
    }

    let root = resolve_workspace_root(&storage)?;
    let workspace = match request.workspace_path.as_deref().map(str::trim) {
        Some(path) if !path.is_empty() => validate_workspace(&root, path)?,
        _ => root,
    };
    let history = storage.list_chat_messages(&request.session_id)?;
    let system_context = build_theme_system_context(&request, &workspace);

    storage.append_chat_message(&request.session_id, "user", &prompt, None)?;

    let reply = match profile_secret.profile.provider {
        ModelProviderKind::LocalCli => {
            let kind = match profile_secret.profile.agent_kind.as_deref() {
                Some("codex") => LocalAgentKind::Codex,
                Some("claude") => LocalAgentKind::Claude,
                Some("antigravity") => LocalAgentKind::Antigravity,
                _ => return Err("local_agent_kind_required".into()),
            };
            let granted =
                storage.get_preference(&permission_key(kind))?.as_deref() == Some("granted");
            if !granted {
                return Err("agent_permission_required".into());
            }
            let model = profile_secret.profile.model.clone();
            let recent_history = history
                .iter()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .filter(|item| matches!(item.role.as_str(), "user" | "assistant"))
                .map(|item| {
                    let speaker = if item.role == "user" {
                        "Usuario"
                    } else {
                        "Asistente"
                    };
                    format!("{speaker}: {}", item.content)
                })
                .collect::<Vec<_>>()
                .join("\n\n");
            let combined = if recent_history.is_empty() {
                format!("{system_context}\n\nSolicitud del usuario:\n{prompt}")
            } else {
                format!(
                    "{system_context}\n\nHistorial reciente:\n{recent_history}\n\nSolicitud actual del usuario:\n{prompt}"
                )
            };
            let workspace_clone = workspace.clone();
            tauri::async_runtime::spawn_blocking(move || {
                execute_local_cli_turn(kind, &model, &combined, &workspace_clone)
            })
            .await
            .map_err(|_| "local_agent_join_failed")??
        }
        ModelProviderKind::Openai => {
            let key = profile_secret.api_key.ok_or("api_key_missing")?;
            execute_openai_turn(
                &key,
                &profile_secret.profile.model,
                &system_context,
                &history,
                &prompt,
            )
            .await?
        }
        ModelProviderKind::Anthropic => {
            let key = profile_secret.api_key.ok_or("api_key_missing")?;
            execute_anthropic_turn(
                &key,
                &profile_secret.profile.model,
                &system_context,
                &history,
                &prompt,
            )
            .await?
        }
    };

    storage.append_chat_message(
        &request.session_id,
        "assistant",
        &reply,
        Some(&profile_secret.profile.label),
    )?;
    storage.list_chat_messages(&request.session_id)
}

fn validate_orchestration_agent(
    storage: &StorageState,
    kind: LocalAgentKind,
) -> Result<(), String> {
    if resolve_local_agent_binary(kind).is_none() {
        return Err(format!(
            "{} no está instalado localmente. Instálalo primero desde Agentes.",
            agent_display_label(kind)
        ));
    }
    let granted = storage.get_preference(&permission_key(kind))?.as_deref() == Some("granted");
    if !granted {
        return Err(format!(
            "Falta otorgar permiso local a {}. Actívalo desde Agentes.",
            agent_display_label(kind)
        ));
    }
    Ok(())
}

fn emit_orchestration_progress(
    app: &AppHandle,
    session_id: &str,
    step: u8,
    total_steps: u8,
    agent_kind: LocalAgentKind,
    role_label: &str,
    status: &str,
) {
    let _ = app.emit(
        "orchestration-progress",
        OrchestrationProgressEvent {
            session_id: session_id.to_owned(),
            step,
            total_steps,
            agent_kind,
            role_label: role_label.to_owned(),
            status: status.to_owned(),
        },
    );
}

fn workspace_diff_summary(root: &Path, workspace: &Path) -> String {
    let workspace_str = workspace.to_string_lossy();
    match git_status_for_workspace(root, &workspace_str) {
        Ok(status) if status.is_repo => {
            if status.files.is_empty() {
                "Repositorio Git detectado: sin cambios pendientes en working tree.".into()
            } else {
                let files = status
                    .files
                    .iter()
                    .take(25)
                    .map(|f| format!("{} {}", f.status, f.path))
                    .collect::<Vec<_>>()
                    .join("\n");
                let snippet: String = status.diff.chars().take(6000).collect();
                format!("Archivos modificados (git status):\n{files}\n\nExtracto diff:\n{snippet}")
            }
        }
        _ => "El workspace no tiene repositorio Git inicializado; inspecciona los archivos directamente.".into(),
    }
}

#[tauri::command]
pub async fn chat_orchestrate(
    request: OrchestrateChatRequest,
    app: AppHandle,
    storage: State<'_, StorageState>,
) -> Result<Vec<ChatMessage>, String> {
    let prompt = request.prompt.trim().to_owned();
    if prompt.is_empty() || prompt.len() > 20_000 {
        return Err("invalid_chat_prompt".into());
    }
    let _session = storage.get_chat_session(&request.session_id)?;
    validate_orchestration_agent(&storage, request.planner_kind)?;
    validate_orchestration_agent(&storage, request.implementer_kind)?;

    let root = resolve_workspace_root(&storage)?;
    let workspace = match request.workspace_path.as_deref().map(str::trim) {
        Some(path) if !path.is_empty() => validate_workspace(&root, path)?,
        _ => root.clone(),
    };
    let system_context = format_theme_system_context(
        &request.store_alias,
        &request.theme_title,
        &request.theme_id,
        request.theme_productive,
        &workspace,
    );

    storage.append_chat_message(&request.session_id, "user", &prompt, None)?;

    let (step1_role, step2_role, step3_role, step2_mode) = match request.strategy {
        OrchestrationStrategy::PlanImplementReview => (
            "Planificador",
            "Implementador",
            "Revisor QA",
            AgentRoleMode::WorkspaceWrite,
        ),
        OrchestrationStrategy::DualCouncil => (
            "Propuesta A",
            "Propuesta B",
            "Síntesis Dual",
            AgentRoleMode::ReadOnly,
        ),
    };

    // Step 1: Planner / Propuesta A (ReadOnly)
    emit_orchestration_progress(
        &app,
        &request.session_id,
        1,
        3,
        request.planner_kind,
        step1_role,
        &format!(
            "Paso 1/3 · {} ({}) analizando…",
            agent_display_label(request.planner_kind),
            step1_role
        ),
    );
    let step1_prompt = match request.strategy {
        OrchestrationStrategy::PlanImplementReview => format!(
            "{system_context}\n\nRol asignado: {step1_role} (SOLO lectura/análisis, NO edites archivos todavía).\n\
             Inspecciona el workspace y entrega un plan concreto para que el implementador lo ejecute: \
             objetivo, archivos afectados, riesgos (responsive, SEO, accesibilidad, rendimiento) y validaciones.\n\n\
             Solicitud del usuario:\n{prompt}"
        ),
        OrchestrationStrategy::DualCouncil => format!(
            "{system_context}\n\nRol asignado: {step1_role} (SOLO lectura, NO modifiques archivos).\n\
             Formula tu diagnóstico técnico independiente y solución recomendada basada en los archivos reales.\n\n\
             Solicitud del usuario:\n{prompt}"
        ),
    };
    let planner_kind = request.planner_kind;
    let planner_model = request.planner_model.clone();
    let ws1 = workspace.clone();
    let step1_out = tauri::async_runtime::spawn_blocking(move || {
        execute_local_cli_turn_with_role(
            planner_kind,
            &planner_model,
            &step1_prompt,
            &ws1,
            AgentRoleMode::ReadOnly,
        )
    })
    .await
    .map_err(|_| "local_agent_join_failed")??;

    let step1_label = format!(
        "{} · {}",
        agent_display_label(request.planner_kind),
        step1_role
    );
    storage.append_chat_message(
        &request.session_id,
        "assistant",
        &step1_out,
        Some(&step1_label),
    )?;

    // Step 2: Implementer / Propuesta B
    emit_orchestration_progress(
        &app,
        &request.session_id,
        2,
        3,
        request.implementer_kind,
        step2_role,
        &format!(
            "Paso 2/3 · {} ({}) ejecutando…",
            agent_display_label(request.implementer_kind),
            step2_role
        ),
    );
    let step2_prompt = match request.strategy {
        OrchestrationStrategy::PlanImplementReview => format!(
            "{system_context}\n\nRol asignado: {step2_role}.\n\
             Implementa únicamente los cambios locales necesarios en el workspace según el plan aprobado y reporta qué archivos cambiaste y qué verificaste.\n\n\
             Solicitud del usuario:\n{prompt}\n\n\
             Plan del {step1_role} ({}):\n{step1_out}",
            agent_display_label(request.planner_kind)
        ),
        OrchestrationStrategy::DualCouncil => format!(
            "{system_context}\n\nRol asignado: {step2_role} (SOLO lectura, NO modifiques archivos).\n\
             Sin copiar al otro participante, inspecciona el workspace y presenta tu propia propuesta técnica, alternativas y riesgos.\n\n\
             Solicitud del usuario:\n{prompt}"
        ),
    };
    let impl_kind = request.implementer_kind;
    let impl_model = request.implementer_model.clone();
    let ws2 = workspace.clone();
    let step2_out = tauri::async_runtime::spawn_blocking(move || {
        execute_local_cli_turn_with_role(impl_kind, &impl_model, &step2_prompt, &ws2, step2_mode)
    })
    .await
    .map_err(|_| "local_agent_join_failed")??;

    let step2_label = format!(
        "{} · {}",
        agent_display_label(request.implementer_kind),
        step2_role
    );
    storage.append_chat_message(
        &request.session_id,
        "assistant",
        &step2_out,
        Some(&step2_label),
    )?;

    // Step 3: Reviewer / Síntesis Dual (ReadOnly, grounded with git diff if present)
    emit_orchestration_progress(
        &app,
        &request.session_id,
        3,
        3,
        request.planner_kind,
        step3_role,
        &format!(
            "Paso 3/3 · {} ({}) verificando…",
            agent_display_label(request.planner_kind),
            step3_role
        ),
    );
    let diff_evidence = workspace_diff_summary(&root, &workspace);
    let step3_prompt = match request.strategy {
        OrchestrationStrategy::PlanImplementReview => format!(
            "{system_context}\n\nRol asignado: {step3_role} (SOLO lectura, NO modifiques archivos).\n\
             Revisa críticamente el trabajo realizado por {} verificando los archivos locales y el estado Git real. \
             Resume qué cambió, señala posibles errores o riesgos (responsive, SEO, accesibilidad, rendimiento) y qué pruebas faltan.\n\n\
             Solicitud original:\n{prompt}\n\n\
             Reporte del {step2_role}:\n{step2_out}\n\n\
             Evidencia real del workspace:\n{diff_evidence}",
            agent_display_label(request.implementer_kind)
        ),
        OrchestrationStrategy::DualCouncil => format!(
            "{system_context}\n\nRol asignado: {step3_role} (SOLO lectura, NO modifiques archivos).\n\
             Contrasta ambas propuestas independientes (A y B), señala coincidencias, desacuerdos, objeciones con evidencia de archivo y entrega la recomendación final.\n\n\
             Solicitud original:\n{prompt}\n\n\
             {step1_label}:\n{step1_out}\n\n\
             {step2_label}:\n{step2_out}"
        ),
    };
    let rev_kind = request.planner_kind;
    let rev_model = request.planner_model.clone();
    let ws3 = workspace.clone();
    let step3_out = tauri::async_runtime::spawn_blocking(move || {
        execute_local_cli_turn_with_role(
            rev_kind,
            &rev_model,
            &step3_prompt,
            &ws3,
            AgentRoleMode::ReadOnly,
        )
    })
    .await
    .map_err(|_| "local_agent_join_failed")??;

    let step3_label = format!(
        "{} · {}",
        agent_display_label(request.planner_kind),
        step3_role
    );
    storage.append_chat_message(
        &request.session_id,
        "assistant",
        &step3_out,
        Some(&step3_label),
    )?;

    storage.list_chat_messages(&request.session_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_official_local_agent_auth_commands() {
        assert_eq!(
            local_agent_auth_arguments(LocalAgentKind::Codex),
            ["login", "--device-auth"]
        );
        assert_eq!(
            local_agent_auth_arguments(LocalAgentKind::Claude),
            ["auth", "login"]
        );
        assert_eq!(
            local_agent_auth_arguments(LocalAgentKind::Antigravity),
            ["acp", "--login"]
        );
    }

    #[test]
    fn builds_role_safe_execution_arguments_for_codex_and_antigravity() {
        assert_eq!(
            local_agent_exec_arguments(
                LocalAgentKind::Codex,
                "default",
                "revisa header",
                AgentRoleMode::ReadOnly
            ),
            [
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "revisa header"
            ]
        );
        assert_eq!(
            local_agent_exec_arguments(
                LocalAgentKind::Codex,
                "gpt-5-codex",
                "edita hero",
                AgentRoleMode::WorkspaceWrite
            ),
            [
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--model",
                "gpt-5-codex",
                "edita hero"
            ]
        );
        assert_eq!(
            local_agent_exec_arguments(
                LocalAgentKind::Antigravity,
                "default",
                "planifica",
                AgentRoleMode::ReadOnly
            ),
            [
                "-p",
                "planifica",
                "--output-format",
                "text",
                "--mode",
                "plan"
            ]
        );
    }

    #[test]
    fn exposes_official_install_hints() {
        assert!(local_agent_install_hint(LocalAgentKind::Codex, false).contains("@openai/codex"));
        assert!(local_agent_install_hint(LocalAgentKind::Antigravity, false)
            .contains("antigravity.google"));
        assert_eq!(
            local_agent_install_hint(LocalAgentKind::Antigravity, true),
            "agy update"
        );
    }

    #[test]
    fn creates_default_profile_once_for_local_agent() {
        let storage = StorageState::open_in_memory().expect("sqlite");
        ensure_profile_for_local_agent(&storage, LocalAgentKind::Antigravity);
        ensure_profile_for_local_agent(&storage, LocalAgentKind::Antigravity);
        let profiles = storage.list_profiles().expect("list");
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].agent_kind.as_deref(), Some("antigravity"));
        assert!(profiles[0].enabled);
    }
}
