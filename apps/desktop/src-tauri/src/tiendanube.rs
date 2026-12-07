use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

use crate::config::load_local_config;
use crate::storage::StorageState;
use crate::workspace::{resolve_workspace_root, validate_workspace};

const MAX_CLI_JSON_BYTES: usize = 2_000_000;
const PARTNER_PORTAL_URL: &str = "https://partners.tiendanube.com/";
static CLI_SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TiendanubeCliAction {
    Login,
    Pull,
    Fork,
    Watch,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiendanubeCliStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub multi_store: bool,
    pub binary_path: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TiendanubeStore {
    pub alias: String,
    pub store_id: Option<String>,
    pub store_url: Option<String>,
    pub host: Option<String>,
    pub has_api: bool,
    pub has_ftp: bool,
    pub is_default: bool,
    pub current_folder: bool,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TiendanubeTheme {
    pub id: String,
    pub title: String,
    pub base_theme: Option<String>,
    pub variant: Option<String>,
    pub version: Option<String>,
    pub theme_type: Option<String>,
    pub productive: bool,
    pub forked: bool,
    pub archived: bool,
    pub sectionable: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareThemeWorkspaceRequest {
    pub base_path: Option<String>,
    pub alias: String,
    pub theme_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedThemeWorkspace {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiendanubeCliStartRequest {
    pub action: TiendanubeCliAction,
    pub workspace_path: String,
    pub theme_id: Option<String>,
    pub alias: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiendanubeCliSession {
    pub session_id: String,
    pub action: TiendanubeCliAction,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub lines: Vec<String>,
}

struct CliSessionEntry {
    action: TiendanubeCliAction,
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Arc<Mutex<Vec<String>>>,
}

#[derive(Default)]
pub struct TiendanubeCliState {
    sessions: Mutex<HashMap<String, CliSessionEntry>>,
}

impl Drop for TiendanubeCliState {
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

pub fn validate_theme_id(theme_id: Option<&str>) -> Result<&str, String> {
    let value = theme_id.ok_or("theme_id_required")?;
    if value.is_empty() || value.len() > 32 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("invalid_theme_id".into());
    }
    Ok(value)
}

pub fn validate_alias(alias: Option<&str>) -> Result<Option<&str>, String> {
    let Some(value) = alias else {
        return Ok(None);
    };
    if value.is_empty()
        || value.len() > 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("invalid_store_alias".into());
    }
    Ok(Some(value))
}

pub fn cli_major_version(version: &str) -> Option<u32> {
    version
        .trim()
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse()
        .ok()
}

pub fn login_arguments(multi_store: bool) -> Vec<String> {
    if multi_store {
        vec!["auth".into(), "login".into(), "--no-link".into()]
    } else {
        vec!["theme".into(), "authorize".into()]
    }
}

pub fn theme_arguments(
    action: TiendanubeCliAction,
    theme_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let command = match action {
        TiendanubeCliAction::Pull => "pull",
        TiendanubeCliAction::Fork => "fork",
        TiendanubeCliAction::Watch => "watch",
        TiendanubeCliAction::Login => return Err("theme_action_required".into()),
    };
    Ok(vec![
        "--yes".into(),
        "theme".into(),
        command.into(),
        "--theme-id".into(),
        validate_theme_id(theme_id)?.into(),
    ])
}

pub fn cli_command(binary: &Path) -> Command {
    let mut command = Command::new(binary);
    let mut paths = Vec::new();
    if let Some(parent) = binary
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        paths.push(parent.to_path_buf());
    }
    paths.extend(crate::config::user_bin_directories());
    if let Ok(joined) = std::env::join_paths(paths) {
        command.env("PATH", joined);
    }
    command
}

fn value_as_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
        Some(Value::Number(value)) => Some(value.to_string()),
        _ => None,
    }
}

pub fn parse_stores(value: &Value) -> Result<Vec<TiendanubeStore>, String> {
    let identities = value
        .get("identities")
        .and_then(Value::as_array)
        .ok_or("cli_stores_invalid_json")?;
    identities
        .iter()
        .map(|identity| {
            let alias = value_as_string(identity.get("alias")).ok_or("cli_store_missing_alias")?;
            let tokens = identity
                .get("tokens")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(Value::as_str).collect::<Vec<_>>())
                .unwrap_or_default();
            Ok(TiendanubeStore {
                alias,
                store_id: value_as_string(identity.get("storeId")),
                store_url: value_as_string(identity.get("storeUrl")),
                host: value_as_string(identity.get("host")),
                has_api: tokens.contains(&"api"),
                has_ftp: tokens.contains(&"ftp"),
                is_default: identity
                    .get("default")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                current_folder: identity
                    .get("currentFolder")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                last_used_at: value_as_string(identity.get("lastUsedAt")),
            })
        })
        .collect()
}

pub fn parse_themes(value: &Value) -> Result<Vec<TiendanubeTheme>, String> {
    let themes = value
        .get("themes")
        .and_then(Value::as_array)
        .ok_or("cli_themes_invalid_json")?;
    themes
        .iter()
        .map(|theme| {
            let id = value_as_string(theme.get("theme_id")).ok_or("cli_theme_missing_id")?;
            let theme_type = value_as_string(theme.get("base_theme_type"));
            let sectionable = theme
                .get("is_sectionable")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| {
                    theme_type.as_deref().is_some_and(|kind| {
                        let kind = kind.to_ascii_lowercase();
                        kind.contains("section") || kind.contains("ipanema")
                    })
                });
            Ok(TiendanubeTheme {
                id,
                title: value_as_string(theme.get("title"))
                    .unwrap_or_else(|| "Tema sin titulo".into()),
                base_theme: value_as_string(theme.get("base_theme")),
                variant: value_as_string(theme.get("base_theme_variant")),
                version: value_as_string(theme.get("version"))
                    .or_else(|| value_as_string(theme.get("theme_version"))),
                theme_type,
                productive: theme
                    .get("is_productive")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                forked: theme
                    .get("forked")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                archived: theme
                    .get("archived")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                sectionable,
            })
        })
        .collect()
}

fn run_cli_json(binary: &Path, arguments: &[String], error_code: &str) -> Result<Value, String> {
    let output = cli_command(binary)
        .args(arguments)
        .env("NO_COLOR", "1")
        .output()
        .map_err(|_| "tiendanube_cli_unavailable")?;
    if !output.status.success() {
        let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr));
        let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout));
        let combined = format!("{stderr}\n{stdout}");
        if combined.contains("401")
            || combined.contains("Unauthorized")
            || combined.contains("Invalid access token")
        {
            return Err("cli_auth_expired".into());
        }
        return Err(error_code.into());
    }
    if output.stdout.len() > MAX_CLI_JSON_BYTES {
        return Err("cli_json_too_large".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| error_code.into())
}

#[tauri::command]
pub fn tiendanube_local_themes(
    alias: String,
    storage: State<'_, StorageState>,
) -> Result<Vec<TiendanubeTheme>, String> {
    validate_alias(Some(&alias))?;
    let root = resolve_workspace_root(&storage)?;
    let alias_dir = root.join(&alias);
    if !alias_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut results = Vec::new();
    let entries = fs::read_dir(&alias_dir).map_err(|_| "workspace_files_unavailable")?;
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(theme_id) = name.strip_prefix("theme-") {
            if validate_theme_id(Some(theme_id)).is_err() || !entry.path().is_dir() {
                continue;
            }
            let manifest_path = entry.path().join("manifest.json");
            let has_manifest = manifest_path.is_file();
            let manifest = fs::read(&manifest_path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            let version = manifest
                .as_ref()
                .and_then(|v| value_as_string(v.get("theme_version")));
            let forked = manifest
                .as_ref()
                .and_then(|v| v.get("forked").and_then(Value::as_bool))
                .unwrap_or(false);
            results.push((
                has_manifest,
                TiendanubeTheme {
                    id: theme_id.to_owned(),
                    title: format!("Local #{theme_id}"),
                    base_theme: Some(if has_manifest { "local" } else { "vacía" }.into()),
                    variant: None,
                    version,
                    theme_type: Some("sections".into()),
                    productive: false,
                    forked,
                    archived: false,
                    sectionable: true,
                },
            ));
        }
    }
    results.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
    Ok(results.into_iter().map(|(_, theme)| theme).collect())
}

pub fn strip_ansi(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        } else if !character.is_control() || character == '\t' {
            result.push(character);
        }
    }
    result
}

pub fn validate_cli_input(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 8_192
        || value
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
    {
        return Err("invalid_cli_input".into());
    }
    Ok(())
}

pub fn cli_input_bytes(value: &str) -> Vec<u8> {
    format!("{value}\r").into_bytes()
}

pub fn capture_stream<R: Read + Send + 'static>(stream: R, lines: Arc<Mutex<Vec<String>>>) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            if let Ok(mut current) = lines.lock() {
                current.push(strip_ansi(&line));
                if current.len() > 500 {
                    let excess = current.len() - 500;
                    current.drain(0..excess);
                }
            }
        }
    });
}

pub fn new_session_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let sequence = CLI_SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("tn-{millis}-{sequence}")
}

fn session_snapshot(
    session_id: &str,
    entry: &mut CliSessionEntry,
) -> Result<TiendanubeCliSession, String> {
    let status = entry
        .child
        .try_wait()
        .map_err(|_| "cli_status_unavailable")?;
    let lines = entry
        .lines
        .lock()
        .map_err(|_| "cli_output_unavailable")?
        .clone();
    Ok(TiendanubeCliSession {
        session_id: session_id.to_owned(),
        action: entry.action,
        running: status.is_none(),
        exit_code: status.and_then(|value| value.code()),
        lines,
    })
}

pub fn tiendanube_cli_status_blocking() -> TiendanubeCliStatus {
    let binary = load_local_config()
        .map(|config| config.tiendanube_cli_bin)
        .unwrap_or_else(|_| PathBuf::from("tiendanube"));
    let binary_path = binary.to_string_lossy().into_owned();
    match cli_command(&binary).arg("--version").output() {
        Ok(output) if output.status.success() => {
            let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            TiendanubeCliStatus {
                installed: true,
                multi_store: cli_major_version(&version).is_some_and(|major| major >= 3),
                version: Some(version),
                binary_path,
            }
        }
        _ => TiendanubeCliStatus {
            installed: false,
            version: None,
            multi_store: false,
            binary_path,
        },
    }
}

#[tauri::command]
pub async fn tiendanube_cli_status() -> TiendanubeCliStatus {
    tauri::async_runtime::spawn_blocking(tiendanube_cli_status_blocking)
        .await
        .unwrap_or(TiendanubeCliStatus {
            installed: false,
            version: None,
            multi_store: false,
            binary_path: "tiendanube".into(),
        })
}

#[tauri::command]
pub async fn tiendanube_cli_stores() -> Result<Vec<TiendanubeStore>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let config = load_local_config()?;
        let value = run_cli_json(
            &config.tiendanube_cli_bin,
            &[
                "auth".into(),
                "list".into(),
                "--json".into(),
                "--no-verify".into(),
            ],
            "cli_stores_unavailable",
        )?;
        parse_stores(&value)
    })
    .await
    .map_err(|_| "cli_stores_unavailable".to_owned())?
}

#[tauri::command]
pub async fn tiendanube_cli_themes(alias: String) -> Result<Vec<TiendanubeTheme>, String> {
    validate_alias(Some(&alias))?;
    tauri::async_runtime::spawn_blocking(move || {
        let config = load_local_config()?;
        let value = run_cli_json(
            &config.tiendanube_cli_bin,
            &[
                "theme".into(),
                "list".into(),
                "--json".into(),
                "--alias".into(),
                alias,
            ],
            "cli_themes_unavailable",
        )?;
        parse_themes(&value)
    })
    .await
    .map_err(|_| "cli_themes_unavailable".to_owned())?
}

#[tauri::command]
pub fn tiendanube_open_partner_portal() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", ""]);
        cmd
    };

    command
        .arg(PARTNER_PORTAL_URL)
        .spawn()
        .map(|_| ())
        .map_err(|_| "partner_portal_open_failed".into())
}

#[tauri::command]
pub fn tiendanube_prepare_theme_workspace(
    request: PrepareThemeWorkspaceRequest,
    storage: State<'_, StorageState>,
) -> Result<PreparedThemeWorkspace, String> {
    let root = resolve_workspace_root(&storage)?;
    let base = match request.base_path.as_deref().map(str::trim) {
        Some(value) if !value.is_empty() => validate_workspace(&root, value)?,
        _ => root.clone(),
    };
    let alias = validate_alias(Some(&request.alias))?.ok_or("invalid_store_alias")?;
    let theme_id = validate_theme_id(Some(&request.theme_id))?;
    let alias_path = base.join(alias);
    if !alias_path.exists() {
        fs::create_dir_all(&alias_path).map_err(|_| "workspace_create_failed")?;
    }
    let alias_path = fs::canonicalize(alias_path).map_err(|_| "workspace_create_failed")?;
    if !alias_path.starts_with(&base) || !alias_path.is_dir() {
        return Err("workspace_outside_projects_root".into());
    }
    let theme_path = alias_path.join(format!("theme-{theme_id}"));
    if !theme_path.exists() {
        fs::create_dir(&theme_path).map_err(|_| "workspace_create_failed")?;
    }
    let theme_path = fs::canonicalize(theme_path).map_err(|_| "workspace_create_failed")?;
    if !theme_path.starts_with(&alias_path) || !theme_path.is_dir() {
        return Err("workspace_outside_projects_root".into());
    }
    Ok(PreparedThemeWorkspace {
        path: theme_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn tiendanube_cli_start(
    request: TiendanubeCliStartRequest,
    state: State<'_, TiendanubeCliState>,
    storage: State<'_, StorageState>,
) -> Result<TiendanubeCliSession, String> {
    let config = load_local_config()?;
    let root = resolve_workspace_root(&storage)?;
    let workspace = validate_workspace(&root, &request.workspace_path)?;
    let alias = validate_alias(request.alias.as_deref())?;
    let status = tiendanube_cli_status_blocking();
    let mut arguments = if request.action == TiendanubeCliAction::Login {
        login_arguments(status.multi_store)
    } else {
        theme_arguments(request.action, request.theme_id.as_deref())?
    };
    if let Some(alias) = alias {
        if !status.multi_store {
            return Err("cli_multi_store_upgrade_required".into());
        }
        arguments.extend(["--alias".into(), alias.into()]);
    }

    let mut sessions = state.sessions.lock().map_err(|_| "cli_state_unavailable")?;
    sessions.retain(|_, entry| entry.child.try_wait().ok().flatten().is_none());
    if sessions.len() >= 4 {
        return Err("cli_session_limit".into());
    }

    let mut child = cli_command(&config.tiendanube_cli_bin)
        .args(arguments)
        .current_dir(workspace)
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "tiendanube_cli_unavailable")?;
    let stdin = child.stdin.take();
    let lines = Arc::new(Mutex::new(Vec::new()));
    if let Some(stdout) = child.stdout.take() {
        capture_stream(stdout, Arc::clone(&lines));
    }
    if let Some(stderr) = child.stderr.take() {
        capture_stream(stderr, Arc::clone(&lines));
    }
    let session_id = new_session_id();
    sessions.insert(
        session_id.clone(),
        CliSessionEntry {
            action: request.action,
            child,
            stdin,
            lines,
        },
    );
    let entry = sessions.get_mut(&session_id).ok_or("cli_session_missing")?;
    session_snapshot(&session_id, entry)
}

#[tauri::command]
pub fn tiendanube_cli_poll(
    session_id: String,
    state: State<'_, TiendanubeCliState>,
) -> Result<TiendanubeCliSession, String> {
    let mut sessions = state.sessions.lock().map_err(|_| "cli_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("cli_session_not_found")?;
    session_snapshot(&session_id, entry)
}

#[tauri::command]
pub fn tiendanube_cli_input(
    session_id: String,
    value: String,
    state: State<'_, TiendanubeCliState>,
) -> Result<(), String> {
    validate_cli_input(&value)?;
    let mut sessions = state.sessions.lock().map_err(|_| "cli_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("cli_session_not_found")?;
    let stdin = entry.stdin.as_mut().ok_or("cli_input_unavailable")?;
    stdin
        .write_all(&cli_input_bytes(&value))
        .and_then(|_| stdin.flush())
        .map_err(|_| "cli_input_failed".into())
}

#[tauri::command]
pub fn tiendanube_cli_stop(
    session_id: String,
    state: State<'_, TiendanubeCliState>,
) -> Result<TiendanubeCliSession, String> {
    let mut sessions = state.sessions.lock().map_err(|_| "cli_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("cli_session_not_found")?;
    if entry.action != TiendanubeCliAction::Watch {
        return Err("cli_stop_not_allowed".into());
    }
    if entry
        .child
        .try_wait()
        .map_err(|_| "cli_status_unavailable")?
        .is_none()
    {
        entry.child.kill().map_err(|_| "cli_stop_failed")?;
        entry.child.wait().map_err(|_| "cli_stop_failed")?;
    }
    session_snapshot(&session_id, entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_numeric_theme_ids() {
        assert_eq!(validate_theme_id(Some("14828608")), Ok("14828608"));
        for value in [None, Some(""), Some("tema-1"), Some("12 34")] {
            assert!(validate_theme_id(value).is_err());
        }
    }

    #[test]
    fn detects_multi_store_cli_versions() {
        assert_eq!(cli_major_version("3.1.0"), Some(3));
        assert_eq!(cli_major_version("2.5.0"), Some(2));
        assert_eq!(cli_major_version("invalid"), None);
    }

    #[test]
    fn pins_every_theme_action_to_selected_theme() {
        for (action, expected) in [
            (
                TiendanubeCliAction::Pull,
                vec!["--yes", "theme", "pull", "--theme-id", "14828608"],
            ),
            (
                TiendanubeCliAction::Fork,
                vec!["--yes", "theme", "fork", "--theme-id", "14828608"],
            ),
            (
                TiendanubeCliAction::Watch,
                vec!["--yes", "theme", "watch", "--theme-id", "14828608"],
            ),
        ] {
            let expected = expected.into_iter().map(str::to_owned).collect();
            assert_eq!(theme_arguments(action, Some("14828608")), Ok(expected));
        }
    }
}
