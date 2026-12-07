mod agents;
mod config;
mod pty;
mod storage;
mod tiendanube;
mod workspace;

use agents::{
    chat_orchestrate, chat_send_message, local_agent_auth_input, local_agent_auth_poll,
    local_agent_auth_start, local_agent_auth_stop, local_agent_install_start,
    local_agent_set_permission, local_agent_statuses, sync_granted_agent_profiles, LocalAgentState,
};
use config::load_local_config;
use pty::{pty_resize, pty_start, pty_stop, pty_write, PtyState};
use serde::Deserialize;
use storage::{ChatMessage, ChatSession, CreateModelProfileRequest, ModelProfile, StorageState};
use tauri::State;
use tiendanube::{
    tiendanube_cli_input, tiendanube_cli_poll, tiendanube_cli_start, tiendanube_cli_status,
    tiendanube_cli_stop, tiendanube_cli_stores, tiendanube_cli_themes, tiendanube_local_themes,
    tiendanube_open_partner_portal, tiendanube_prepare_theme_workspace, TiendanubeCliState,
};
use workspace::{
    git_init_workspace, git_status_for_workspace, list_workspace_files, read_workspace_file,
    resolve_workspace_root, set_workspace_root, WorkspaceFileContent, WorkspaceFileEntry,
    WorkspaceGitStatus,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateChatSessionRequest {
    alias: String,
    theme_id: String,
    theme_title: String,
    title: String,
    profile_id: Option<String>,
}

#[tauri::command]
fn workspace_root_get(storage: State<'_, StorageState>) -> Result<String, String> {
    resolve_workspace_root(&storage).map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn workspace_root_set(path: String, storage: State<'_, StorageState>) -> Result<String, String> {
    set_workspace_root(&storage, &path)
}

#[tauri::command]
fn workspace_files(
    workspace_path: String,
    storage: State<'_, StorageState>,
) -> Result<Vec<WorkspaceFileEntry>, String> {
    let root = resolve_workspace_root(&storage)?;
    list_workspace_files(&root, &workspace_path)
}

#[tauri::command]
fn workspace_read_file(
    workspace_path: String,
    relative_path: String,
    storage: State<'_, StorageState>,
) -> Result<WorkspaceFileContent, String> {
    let root = resolve_workspace_root(&storage)?;
    read_workspace_file(&root, &workspace_path, &relative_path)
}

#[tauri::command]
fn workspace_git_status(
    workspace_path: String,
    storage: State<'_, StorageState>,
) -> Result<WorkspaceGitStatus, String> {
    let root = resolve_workspace_root(&storage)?;
    git_status_for_workspace(&root, &workspace_path)
}

#[tauri::command]
fn workspace_git_init(
    workspace_path: String,
    storage: State<'_, StorageState>,
) -> Result<WorkspaceGitStatus, String> {
    let root = resolve_workspace_root(&storage)?;
    git_init_workspace(&root, &workspace_path)
}

#[tauri::command]
fn model_profiles_list(storage: State<'_, StorageState>) -> Result<Vec<ModelProfile>, String> {
    sync_granted_agent_profiles(&storage);
    storage.list_profiles()
}

#[tauri::command]
fn model_profile_create(
    request: CreateModelProfileRequest,
    storage: State<'_, StorageState>,
) -> Result<ModelProfile, String> {
    storage.create_profile(request)
}

#[tauri::command]
fn model_profile_toggle(
    id: String,
    enabled: bool,
    storage: State<'_, StorageState>,
) -> Result<(), String> {
    storage.toggle_profile(&id, enabled)
}

#[tauri::command]
fn model_profile_delete(id: String, storage: State<'_, StorageState>) -> Result<(), String> {
    storage.delete_profile(&id)
}

#[tauri::command]
fn chat_sessions_list(
    alias: Option<String>,
    theme_id: Option<String>,
    storage: State<'_, StorageState>,
) -> Result<Vec<ChatSession>, String> {
    storage.list_chat_sessions(alias.as_deref(), theme_id.as_deref())
}

#[tauri::command]
fn chat_session_create(
    request: CreateChatSessionRequest,
    storage: State<'_, StorageState>,
) -> Result<ChatSession, String> {
    storage.create_chat_session(
        &request.alias,
        &request.theme_id,
        &request.theme_title,
        &request.title,
        request.profile_id.as_deref(),
    )
}

#[tauri::command]
fn chat_messages_list(
    session_id: String,
    storage: State<'_, StorageState>,
) -> Result<Vec<ChatMessage>, String> {
    storage.list_chat_messages(&session_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = load_local_config().expect("configuracion local valida");
    let storage = StorageState::open(&config.data_dir).expect("almacen SQLite local");

    if let Some(arg_path) = std::env::args().nth(1) {
        let trimmed = arg_path.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('-') {
            let _ = set_workspace_root(&storage, trimmed);
        }
    }

    tauri::Builder::default()
        .manage(storage)
        .manage(TiendanubeCliState::default())
        .manage(LocalAgentState::default())
        .manage(PtyState::default())
        .invoke_handler(tauri::generate_handler![
            workspace_root_get,
            workspace_root_set,
            workspace_files,
            workspace_read_file,
            workspace_git_status,
            workspace_git_init,
            model_profiles_list,
            model_profile_create,
            model_profile_toggle,
            model_profile_delete,
            chat_sessions_list,
            chat_session_create,
            chat_messages_list,
            chat_send_message,
            chat_orchestrate,
            local_agent_statuses,
            local_agent_set_permission,
            local_agent_install_start,
            local_agent_auth_start,
            local_agent_auth_poll,
            local_agent_auth_input,
            local_agent_auth_stop,
            tiendanube_cli_status,
            tiendanube_cli_stores,
            tiendanube_cli_themes,
            tiendanube_local_themes,
            tiendanube_open_partner_portal,
            tiendanube_prepare_theme_workspace,
            tiendanube_cli_start,
            tiendanube_cli_poll,
            tiendanube_cli_input,
            tiendanube_cli_stop,
            pty_start,
            pty_write,
            pty_resize,
            pty_stop
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Tiendanube CLI Studio");
}
