use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

use crate::config::now_iso_millis;

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ModelProviderKind {
    LocalCli,
    Openai,
    Anthropic,
}

impl ModelProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LocalCli => "local-cli",
            Self::Openai => "openai",
            Self::Anthropic => "anthropic",
        }
    }

    pub fn from_str(value: &str) -> Result<Self, String> {
        match value {
            "local-cli" => Ok(Self::LocalCli),
            "openai" => Ok(Self::Openai),
            "anthropic" => Ok(Self::Anthropic),
            _ => Err("invalid_model_provider".into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: String,
    pub label: String,
    pub provider: ModelProviderKind,
    pub model: String,
    pub agent_kind: Option<String>,
    pub has_api_key: bool,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct ModelProfileSecret {
    pub profile: ModelProfile,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateModelProfileRequest {
    pub label: String,
    pub provider: ModelProviderKind,
    pub model: String,
    pub agent_kind: Option<String>,
    pub api_key: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub id: String,
    pub alias: String,
    pub theme_id: String,
    pub theme_title: String,
    pub title: String,
    pub profile_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub provider_label: Option<String>,
    pub created_at: String,
}

pub struct StorageState {
    conn: Mutex<Connection>,
    master_key: [u8; 32],
}

fn new_id(prefix: &str) -> String {
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{seq}", now_iso_millis())
}

fn load_or_create_master_key(data_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(data_dir).map_err(|_| "storage_dir_create_failed")?;
    let key_path = data_dir.join("device.key");
    if key_path.is_file() {
        let encoded = fs::read_to_string(&key_path).map_err(|_| "master_key_unreadable")?;
        let raw = BASE64
            .decode(encoded.trim())
            .map_err(|_| "master_key_invalid")?;
        if raw.len() != 32 {
            return Err("master_key_invalid_length".into());
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&raw);
        return Ok(key);
    }

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let encoded = BASE64.encode(key);
    fs::write(&key_path, encoded).map_err(|_| "master_key_write_failed")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    }
    Ok(key)
}

fn encrypt_secret(key: &[u8; 32], plaintext: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "cipher_init_failed")?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| "secret_encrypt_failed")?;
    let mut combined = Vec::with_capacity(12 + ciphertext.len());
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(BASE64.encode(combined))
}

fn decrypt_secret(key: &[u8; 32], encoded: &str) -> Result<String, String> {
    let combined = BASE64.decode(encoded).map_err(|_| "secret_decode_failed")?;
    if combined.len() <= 12 {
        return Err("secret_corrupted".into());
    }
    let (nonce_bytes, ciphertext) = combined.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "cipher_init_failed")?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "secret_decrypt_failed")?;
    String::from_utf8(plaintext).map_err(|_| "secret_utf8_failed".into())
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS preferences (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_profiles (
            id TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            agent_kind TEXT,
            encrypted_api_key TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chat_sessions (
            id TEXT PRIMARY KEY,
            alias TEXT NOT NULL,
            theme_id TEXT NOT NULL,
            theme_title TEXT NOT NULL,
            title TEXT NOT NULL,
            profile_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            provider_label TEXT,
            created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_chat_sessions_theme
            ON chat_sessions(alias, theme_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_chat_messages_session
            ON chat_messages(session_id, created_at ASC);
        ",
    )
    .map_err(|_| "sqlite_schema_init_failed".into())
}

impl StorageState {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        let master_key = load_or_create_master_key(data_dir)?;
        let db_path: PathBuf = data_dir.join("studio.db");
        let conn = Connection::open(db_path).map_err(|_| "sqlite_open_failed")?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            master_key,
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|_| "sqlite_open_failed")?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            master_key: [7u8; 32],
        })
    }

    pub fn get_preference(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.query_row(
            "SELECT value FROM preferences WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|_| "preference_read_failed".into())
    }

    pub fn set_preference(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute(
            "INSERT INTO preferences(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|_| "preference_write_failed")?;
        Ok(())
    }

    pub fn delete_preference(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute("DELETE FROM preferences WHERE key = ?1", params![key])
            .map_err(|_| "preference_delete_failed")?;
        Ok(())
    }

    pub fn list_profiles(&self) -> Result<Vec<ModelProfile>, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, label, provider, model, agent_kind, encrypted_api_key, enabled, created_at
                 FROM model_profiles ORDER BY created_at DESC",
            )
            .map_err(|_| "profile_query_failed")?;
        let rows = stmt
            .query_map([], |row| {
                let provider_raw: String = row.get(2)?;
                let encrypted: Option<String> = row.get(5)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    provider_raw,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    encrypted.is_some(),
                    row.get::<_, i64>(6)? != 0,
                    row.get::<_, String>(7)?,
                ))
            })
            .map_err(|_| "profile_query_failed")?;

        let mut profiles = Vec::new();
        for row in rows {
            let (id, label, provider_raw, model, agent_kind, has_api_key, enabled, created_at) =
                row.map_err(|_| "profile_row_failed")?;
            profiles.push(ModelProfile {
                id,
                label,
                provider: ModelProviderKind::from_str(&provider_raw)?,
                model,
                agent_kind,
                has_api_key,
                enabled,
                created_at,
            });
        }
        Ok(profiles)
    }

    pub fn create_profile(
        &self,
        request: CreateModelProfileRequest,
    ) -> Result<ModelProfile, String> {
        let label = request.label.trim();
        let model = request.model.trim();
        if label.is_empty() || label.len() > 120 || model.is_empty() || model.len() > 120 {
            return Err("invalid_profile_fields".into());
        }
        let encrypted_key = match request.provider {
            ModelProviderKind::Openai | ModelProviderKind::Anthropic => {
                let raw = request
                    .api_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or("api_key_required")?;
                Some(encrypt_secret(&self.master_key, raw)?)
            }
            ModelProviderKind::LocalCli => {
                let kind = request
                    .agent_kind
                    .as_deref()
                    .filter(|value| matches!(*value, "codex" | "claude" | "antigravity"))
                    .ok_or("local_agent_kind_required")?;
                let _ = kind;
                None
            }
        };

        let id = new_id("prof");
        let created_at = now_iso_millis();
        let enabled = request.enabled.unwrap_or(true);
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute(
            "INSERT INTO model_profiles(id, label, provider, model, agent_kind, encrypted_api_key, enabled, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                label,
                request.provider.as_str(),
                model,
                request.agent_kind,
                encrypted_key,
                if enabled { 1 } else { 0 },
                created_at
            ],
        )
        .map_err(|_| "profile_create_failed")?;

        Ok(ModelProfile {
            id,
            label: label.to_owned(),
            provider: request.provider,
            model: model.to_owned(),
            agent_kind: request.agent_kind,
            has_api_key: encrypted_key.is_some(),
            enabled,
            created_at,
        })
    }

    pub fn toggle_profile(&self, id: &str, enabled: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        let changed = conn
            .execute(
                "UPDATE model_profiles SET enabled = ?1 WHERE id = ?2",
                params![if enabled { 1 } else { 0 }, id],
            )
            .map_err(|_| "profile_update_failed")?;
        if changed == 0 {
            return Err("profile_not_found".into());
        }
        Ok(())
    }

    pub fn delete_profile(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute("DELETE FROM model_profiles WHERE id = ?1", params![id])
            .map_err(|_| "profile_delete_failed")?;
        Ok(())
    }

    pub fn get_profile_with_secret(&self, id: &str) -> Result<ModelProfileSecret, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        let row = conn
            .query_row(
                "SELECT id, label, provider, model, agent_kind, encrypted_api_key, enabled, created_at
                 FROM model_profiles WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, i64>(6)? != 0,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| "profile_query_failed")?
            .ok_or("profile_not_found")?;

        let api_key = match row.5 {
            Some(ref encrypted) => Some(decrypt_secret(&self.master_key, encrypted)?),
            None => None,
        };
        Ok(ModelProfileSecret {
            profile: ModelProfile {
                id: row.0,
                label: row.1,
                provider: ModelProviderKind::from_str(&row.2)?,
                model: row.3,
                agent_kind: row.4,
                has_api_key: row.5.is_some(),
                enabled: row.6,
                created_at: row.7,
            },
            api_key,
        })
    }

    pub fn list_chat_sessions(
        &self,
        alias: Option<&str>,
        theme_id: Option<&str>,
    ) -> Result<Vec<ChatSession>, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        let mut sessions = Vec::new();
        match (alias, theme_id) {
            (Some(a), Some(t)) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, alias, theme_id, theme_title, title, profile_id, created_at, updated_at
                         FROM chat_sessions WHERE alias = ?1 AND theme_id = ?2 ORDER BY updated_at DESC",
                    )
                    .map_err(|_| "session_query_failed")?;
                let rows = stmt
                    .query_map(params![a, t], map_session_row)
                    .map_err(|_| "session_query_failed")?;
                for row in rows {
                    sessions.push(row.map_err(|_| "session_row_failed")?);
                }
            }
            _ => {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, alias, theme_id, theme_title, title, profile_id, created_at, updated_at
                         FROM chat_sessions ORDER BY updated_at DESC LIMIT 50",
                    )
                    .map_err(|_| "session_query_failed")?;
                let rows = stmt
                    .query_map([], map_session_row)
                    .map_err(|_| "session_query_failed")?;
                for row in rows {
                    sessions.push(row.map_err(|_| "session_row_failed")?);
                }
            }
        }
        Ok(sessions)
    }

    pub fn create_chat_session(
        &self,
        alias: &str,
        theme_id: &str,
        theme_title: &str,
        title: &str,
        profile_id: Option<&str>,
    ) -> Result<ChatSession, String> {
        let title = title.trim();
        if title.is_empty() || title.len() > 160 {
            return Err("invalid_session_title".into());
        }
        let id = new_id("chat");
        let now = now_iso_millis();
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute(
            "INSERT INTO chat_sessions(id, alias, theme_id, theme_title, title, profile_id, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, alias, theme_id, theme_title, title, profile_id, now, now],
        )
        .map_err(|_| "session_create_failed")?;
        Ok(ChatSession {
            id,
            alias: alias.to_owned(),
            theme_id: theme_id.to_owned(),
            theme_title: theme_title.to_owned(),
            title: title.to_owned(),
            profile_id: profile_id.map(str::to_owned),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn get_chat_session(&self, session_id: &str) -> Result<ChatSession, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.query_row(
            "SELECT id, alias, theme_id, theme_title, title, profile_id, created_at, updated_at
             FROM chat_sessions WHERE id = ?1",
            params![session_id],
            map_session_row,
        )
        .optional()
        .map_err(|_| "session_query_failed")?
        .ok_or_else(|| "session_not_found".into())
    }

    pub fn list_chat_messages(&self, session_id: &str) -> Result<Vec<ChatMessage>, String> {
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, role, content, provider_label, created_at
                 FROM chat_messages WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|_| "message_query_failed")?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                Ok(ChatMessage {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    provider_label: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|_| "message_query_failed")?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(row.map_err(|_| "message_row_failed")?);
        }
        Ok(messages)
    }

    pub fn append_chat_message(
        &self,
        session_id: &str,
        role: &str,
        content: &str,
        provider_label: Option<&str>,
    ) -> Result<ChatMessage, String> {
        let id = new_id("msg");
        let now = now_iso_millis();
        let conn = self.conn.lock().map_err(|_| "storage_lock_failed")?;
        conn.execute(
            "INSERT INTO chat_messages(id, session_id, role, content, provider_label, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, session_id, role, content, provider_label, now],
        )
        .map_err(|_| "message_write_failed")?;
        conn.execute(
            "UPDATE chat_sessions SET updated_at = ?1 WHERE id = ?2",
            params![now, session_id],
        )
        .map_err(|_| "session_update_failed")?;
        Ok(ChatMessage {
            id,
            session_id: session_id.to_owned(),
            role: role.to_owned(),
            content: content.to_owned(),
            provider_label: provider_label.map(str::to_owned),
            created_at: now,
        })
    }
}

fn map_session_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatSession> {
    Ok(ChatSession {
        id: row.get(0)?,
        alias: row.get(1)?,
        theme_id: row.get(2)?,
        theme_title: row.get(3)?,
        title: row.get(4)?,
        profile_id: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypts_and_decrypts_api_keys_without_leaking_in_listings() {
        let storage = StorageState::open_in_memory().expect("sqlite en memoria");
        let created = storage
            .create_profile(CreateModelProfileRequest {
                label: "OpenAI Dev".into(),
                provider: ModelProviderKind::Openai,
                model: "gpt-4.1-mini".into(),
                agent_kind: None,
                api_key: Some("sk-secret-12345".into()),
                enabled: Some(true),
            })
            .expect("perfil creado");
        assert!(created.has_api_key);
        let listed = storage.list_profiles().expect("lista");
        assert_eq!(listed.len(), 1);
        assert!(listed[0].has_api_key);
        let secret = storage
            .get_profile_with_secret(&created.id)
            .expect("secreto recuperado");
        assert_eq!(secret.api_key.as_deref(), Some("sk-secret-12345"));
    }

    #[test]
    fn persists_chat_sessions_and_messages() {
        let storage = StorageState::open_in_memory().expect("sqlite en memoria");
        let session = storage
            .create_chat_session("mi-tienda", "123", "Ipanema", "Mejorar header", None)
            .expect("sesion creada");
        storage
            .append_chat_message(&session.id, "user", "Revisa el buscador", None)
            .expect("mensaje user");
        storage
            .append_chat_message(
                &session.id,
                "assistant",
                "Revisado header.tpl",
                Some("Codex CLI"),
            )
            .expect("mensaje assistant");
        let messages = storage
            .list_chat_messages(&session.id)
            .expect("mensajes listados");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].provider_label.as_deref(), Some("Codex CLI"));
    }
}
