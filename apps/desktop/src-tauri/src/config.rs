use std::{
    collections::HashMap,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone)]
pub struct LocalConfig {
    pub default_workspace_root: PathBuf,
    pub tiendanube_cli_bin: PathBuf,
    pub data_dir: PathBuf,
}

fn env_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(explicit) = std::env::var("TIENDANUBE_ENV_FILE") {
        candidates.push(PathBuf::from(explicit));
    }
    if let Ok(current) = std::env::current_dir() {
        candidates.push(current.join(".env.local"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.env.local"));
    candidates
}

#[cfg(unix)]
fn validate_env_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(path)
        .map_err(|_| "local_config_unreadable")?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        return Err("local_config_permissions_too_open".into());
    }
    Ok(())
}

#[cfg(not(unix))]
fn validate_env_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

pub fn parse_env(contents: &str) -> HashMap<String, String> {
    contents
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let (key, value) = line.split_once('=')?;
            let value = value.trim();
            let unquoted = if value.len() >= 2
                && ((value.starts_with('"') && value.ends_with('"'))
                    || (value.starts_with('\'') && value.ends_with('\'')))
            {
                &value[1..value.len() - 1]
            } else {
                value
            };
            Some((key.trim().to_owned(), unquoted.to_owned()))
        })
        .collect()
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn user_bin_directories() -> Vec<PathBuf> {
    let home = home_dir();
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    for extra in [
        home.join(".local/bin"),
        home.join(".local/share/pnpm"),
        home.join(".npm-global/bin"),
        home.join(".cargo/bin"),
        home.join(".fnm/aliases/default/bin"),
        home.join(".volta/bin"),
        home.join(".local/share/mise/shims"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
    ] {
        if !dirs.contains(&extra) {
            dirs.push(extra);
        }
    }
    dirs
}

pub fn enriched_path_env() -> OsString {
    std::env::join_paths(user_bin_directories())
        .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates = [
        format!("{name}.exe"),
        format!("{name}.cmd"),
        name.to_owned(),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates = [name.to_owned()];

    for dir in user_bin_directories() {
        for candidate_name in &candidates {
            let full = dir.join(candidate_name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

pub fn default_data_dir() -> PathBuf {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("tiendanube-cli-studio");
    }
    #[cfg(target_os = "macos")]
    {
        return home_dir()
            .join("Library")
            .join("Application Support")
            .join("tiendanube-cli-studio");
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(app_data) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(app_data).join("tiendanube-cli-studio");
        }
    }
    home_dir().join(".local/share/tiendanube-cli-studio")
}

pub fn load_local_config() -> Result<LocalConfig, String> {
    let mut values = HashMap::new();
    if let Some(path) = env_candidates()
        .into_iter()
        .find(|candidate| candidate.is_file())
    {
        validate_env_permissions(&path)?;
        let contents = fs::read_to_string(path).map_err(|_| "local_config_unreadable")?;
        values = parse_env(&contents);
    }

    let default_workspace_root = std::env::var("TIENDANUBE_WORKSPACE_ROOT")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| values.get("TIENDANUBE_WORKSPACE_ROOT").cloned())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join("tiendanube-workspaces"));

    let explicit_cli = std::env::var("TIENDANUBE_CLI_BIN")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| values.get("TIENDANUBE_CLI_BIN").cloned())
        .map(PathBuf::from);

    let tiendanube_cli_bin = explicit_cli
        .or_else(|| resolve_binary("tiendanube"))
        .unwrap_or_else(|| PathBuf::from("tiendanube"));

    Ok(LocalConfig {
        default_workspace_root,
        tiendanube_cli_bin,
        data_dir: default_data_dir(),
    })
}

pub fn now_iso_millis() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("{millis}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_env_without_interpreting_values() {
        let values = parse_env("# local\nTIENDANUBE_CLI_BIN=\"/usr/local/bin/tiendanube\"\n");
        assert_eq!(
            values.get("TIENDANUBE_CLI_BIN").map(String::as_str),
            Some("/usr/local/bin/tiendanube")
        );
    }

    #[test]
    fn includes_local_bin_in_user_bin_directories() {
        let dirs = user_bin_directories();
        assert!(dirs.iter().any(|path| path.ends_with(".local/bin")));
    }
}
