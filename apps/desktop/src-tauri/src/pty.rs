use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{AppHandle, Emitter, State};

use crate::config::{enriched_path_env, load_local_config};
use crate::storage::StorageState;
use crate::tiendanube::{
    login_arguments, new_session_id, theme_arguments, tiendanube_cli_status_blocking,
    validate_alias, TiendanubeCliAction,
};
use crate::workspace::{resolve_workspace_root, validate_workspace};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PtyLaunchMode {
    Shell,
    Tiendanube,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyStartRequest {
    pub mode: PtyLaunchMode,
    pub workspace_path: String,
    pub action: Option<TiendanubeCliAction>,
    pub theme_id: Option<String>,
    pub alias: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionInfo {
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub running: bool,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub session_id: String,
    pub chunk: String,
    pub running: bool,
    pub exit_code: Option<i32>,
}

struct PtySessionEntry {
    title: String,
    cwd: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
}

#[derive(Default)]
pub struct PtyState {
    sessions: Mutex<HashMap<String, PtySessionEntry>>,
}

impl Drop for PtyState {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for entry in sessions.values_mut() {
                if let Ok(mut child) = entry.child.lock() {
                    if child.try_wait().ok().flatten().is_none() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    }
}

fn default_shell_program() -> String {
    #[cfg(target_os = "windows")]
    {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into())
    }
}

#[tauri::command]
pub fn pty_start(
    request: PtyStartRequest,
    app: AppHandle,
    state: State<'_, PtyState>,
    storage: State<'_, StorageState>,
) -> Result<PtySessionInfo, String> {
    let root = resolve_workspace_root(&storage)?;
    let cwd = validate_workspace(&root, &request.workspace_path)?;
    let cols = request.cols.unwrap_or(100).clamp(20, 400);
    let rows = request.rows.unwrap_or(28).clamp(8, 160);

    let (command, title) = match request.mode {
        PtyLaunchMode::Shell => {
            let shell = default_shell_program();
            let mut cmd = CommandBuilder::new(&shell);
            cmd.cwd(&cwd);
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            cmd.env("PATH", enriched_path_env());
            (
                cmd,
                format!(
                    "shell · {}",
                    cwd.file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("workspace")
                ),
            )
        }
        PtyLaunchMode::Tiendanube => {
            let action = request.action.ok_or("tiendanube_action_required")?;
            let config = load_local_config()?;
            let status = tiendanube_cli_status_blocking();
            let alias = validate_alias(request.alias.as_deref())?;
            let mut args = if action == TiendanubeCliAction::Login {
                login_arguments(status.multi_store)
            } else {
                theme_arguments(action, request.theme_id.as_deref())?
            };
            if let Some(alias) = alias {
                if !status.multi_store {
                    return Err("cli_multi_store_upgrade_required".into());
                }
                args.extend(["--alias".into(), alias.into()]);
            }
            let mut cmd = CommandBuilder::new(&config.tiendanube_cli_bin);
            cmd.args(&args);
            cmd.cwd(&cwd);
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            cmd.env("PATH", enriched_path_env());
            (cmd, format!("tiendanube {}", args.join(" ")))
        }
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|_| "pty_open_failed")?;

    let child = Arc::new(Mutex::new(
        pair.slave
            .spawn_command(command)
            .map_err(|_| "pty_spawn_failed")?,
    ));
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|_| "pty_reader_failed")?;
    let writer = pair.master.take_writer().map_err(|_| "pty_writer_failed")?;

    let session_id = format!("pty-{}", new_session_id());
    let cwd_display = cwd.to_string_lossy().into_owned();
    let info = PtySessionInfo {
        session_id: session_id.clone(),
        title: title.clone(),
        cwd: cwd_display.clone(),
        running: true,
        exit_code: None,
    };

    {
        let mut sessions = state.sessions.lock().map_err(|_| "pty_state_unavailable")?;
        sessions.retain(|_, entry| {
            entry
                .child
                .lock()
                .ok()
                .and_then(|mut c| c.try_wait().ok().flatten())
                .is_none()
        });
        if sessions.len() >= 6 {
            return Err("pty_session_limit".into());
        }
        sessions.insert(
            session_id.clone(),
            PtySessionEntry {
                title,
                cwd: cwd_display,
                master: pair.master,
                writer,
                child: Arc::clone(&child),
            },
        );
    }

    let emit_session_id = session_id.clone();
    thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    let chunk = String::from_utf8_lossy(&buffer[..count]).into_owned();
                    let _ = app.emit(
                        "pty-output",
                        PtyOutputEvent {
                            session_id: emit_session_id.clone(),
                            chunk,
                            running: true,
                            exit_code: None,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        let exit_code = child
            .lock()
            .ok()
            .and_then(|mut c| c.wait().ok())
            .map(|status| status.exit_code() as i32);
        let _ = app.emit(
            "pty-output",
            PtyOutputEvent {
                session_id: emit_session_id,
                chunk: String::new(),
                running: false,
                exit_code,
            },
        );
    });

    Ok(info)
}

#[tauri::command]
pub fn pty_write(
    session_id: String,
    data: String,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    if data.len() > 16_384 {
        return Err("pty_input_too_large".into());
    }
    let mut sessions = state.sessions.lock().map_err(|_| "pty_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("pty_session_not_found")?;
    entry
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| entry.writer.flush())
        .map_err(|_| "pty_write_failed".into())
}

#[tauri::command]
pub fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|_| "pty_state_unavailable")?;
    let entry = sessions.get(&session_id).ok_or("pty_session_not_found")?;
    entry
        .master
        .resize(PtySize {
            rows: rows.clamp(8, 160),
            cols: cols.clamp(20, 400),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|_| "pty_resize_failed".into())
}

#[tauri::command]
pub fn pty_stop(session_id: String, state: State<'_, PtyState>) -> Result<PtySessionInfo, String> {
    let mut sessions = state.sessions.lock().map_err(|_| "pty_state_unavailable")?;
    let entry = sessions
        .get_mut(&session_id)
        .ok_or("pty_session_not_found")?;
    let mut child = entry.child.lock().map_err(|_| "pty_status_unavailable")?;
    if child
        .try_wait()
        .map_err(|_| "pty_status_unavailable")?
        .is_none()
    {
        let _ = child.kill();
    }
    let status = child.wait().ok();
    Ok(PtySessionInfo {
        session_id,
        title: entry.title.clone(),
        cwd: entry.cwd.clone(),
        running: false,
        exit_code: status.map(|value| value.exit_code() as i32),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn spawns_default_shell_in_pty_and_receives_output() {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let shell = default_shell_program();
        let mut cmd = CommandBuilder::new(&shell);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("PATH", enriched_path_env());
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let writer = pair.master.take_writer().expect("writer");
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
                    }
                }
            }
        });
        thread::sleep(Duration::from_millis(800));
        let mut collected = String::new();
        while let Ok(chunk) = rx.try_recv() {
            collected.push_str(&chunk);
        }
        drop(writer);
        let _ = child.kill();
        let _ = child.wait();
        eprintln!(
            "SHELL={shell} INITIAL_LEN={} SAMPLE={:?}",
            collected.len(),
            &collected.chars().take(200).collect::<String>()
        );
        assert!(
            !collected.is_empty(),
            "shell={shell} produced no initial prompt"
        );
    }
}
