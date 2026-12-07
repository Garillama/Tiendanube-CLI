use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use crate::config::load_local_config;
use crate::storage::StorageState;

const MAX_FILES: usize = 600;
const MAX_DEPTH: usize = 8;
const MAX_PREVIEW_BYTES: u64 = 256_000;
const WORKSPACE_ROOT_PREF: &str = "workspace_root";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileEntry {
    pub path: String,
    pub is_directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileContent {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffFile {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub clean: bool,
    pub files: Vec<GitDiffFile>,
    pub diff: String,
}

pub fn resolve_workspace_root(storage: &StorageState) -> Result<PathBuf, String> {
    let configured = storage
        .get_preference(WORKSPACE_ROOT_PREF)?
        .map(PathBuf::from)
        .unwrap_or(load_local_config()?.default_workspace_root);
    if !configured.exists() {
        fs::create_dir_all(&configured).map_err(|_| "workspace_root_create_failed")?;
    }
    let canonical = fs::canonicalize(&configured).map_err(|_| "workspace_root_unavailable")?;
    if !canonical.is_dir() {
        return Err("workspace_root_unavailable".into());
    }
    Ok(canonical)
}

pub fn set_workspace_root(storage: &StorageState, path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
    {
        return Err("invalid_workspace_path".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.exists() {
        fs::create_dir_all(&target).map_err(|_| "workspace_root_create_failed")?;
    }
    let canonical = fs::canonicalize(&target).map_err(|_| "workspace_unavailable")?;
    if !canonical.is_dir() {
        return Err("workspace_unavailable".into());
    }
    let value = canonical.to_string_lossy().into_owned();
    storage.set_preference(WORKSPACE_ROOT_PREF, &value)?;
    Ok(value)
}

pub fn validate_workspace(root: &Path, workspace: &str) -> Result<PathBuf, String> {
    if workspace.is_empty()
        || workspace
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
    {
        return Err("invalid_workspace_path".into());
    }
    let canonical_root = fs::canonicalize(root).map_err(|_| "workspace_root_unavailable")?;
    let canonical_workspace = fs::canonicalize(workspace).map_err(|_| "workspace_unavailable")?;
    if !canonical_workspace.is_dir() || !canonical_workspace.starts_with(&canonical_root) {
        return Err("workspace_outside_projects_root".into());
    }
    Ok(canonical_workspace)
}

pub fn is_private_workspace_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with('.')
        || lower == "node_modules"
        || lower.contains("credential")
        || lower.contains("secret")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
}

fn collect_files(
    root: &Path,
    directory: &Path,
    depth: usize,
    entries: &mut Vec<WorkspaceFileEntry>,
) -> Result<(), String> {
    if depth > MAX_DEPTH || entries.len() >= MAX_FILES {
        return Ok(());
    }
    let mut children = fs::read_dir(directory)
        .map_err(|_| "workspace_files_unavailable")?
        .filter_map(Result::ok)
        .collect::<Vec<_>>();
    children.sort_by_key(|entry| entry.file_name());
    for child in children {
        if entries.len() >= MAX_FILES {
            break;
        }
        let name = child.file_name();
        let name = name.to_string_lossy();
        if is_private_workspace_entry(&name) {
            continue;
        }
        let path = child.path();
        let metadata = fs::symlink_metadata(&path).map_err(|_| "workspace_files_unavailable")?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|_| "workspace_outside_projects_root")?
            .to_string_lossy()
            .replace('\\', "/");
        let is_directory = metadata.is_dir();
        entries.push(WorkspaceFileEntry {
            path: relative,
            is_directory,
        });
        if is_directory {
            collect_files(root, &path, depth + 1, entries)?;
        }
    }
    Ok(())
}

pub fn list_workspace_files(
    root: &Path,
    workspace_path: &str,
) -> Result<Vec<WorkspaceFileEntry>, String> {
    let workspace = validate_workspace(root, workspace_path)?;
    let mut entries = Vec::new();
    collect_files(&workspace, &workspace, 0, &mut entries)?;
    Ok(entries)
}

pub fn read_workspace_file(
    root: &Path,
    workspace_path: &str,
    relative_path: &str,
) -> Result<WorkspaceFileContent, String> {
    if relative_path.is_empty()
        || relative_path.contains('\0')
        || relative_path.split(['/', '\\']).any(|segment| {
            segment == ".." || segment.is_empty() || is_private_workspace_entry(segment)
        })
    {
        return Err("invalid_relative_path".into());
    }
    let workspace = validate_workspace(root, workspace_path)?;
    let target = workspace.join(relative_path);
    let metadata = fs::symlink_metadata(&target).map_err(|_| "workspace_file_not_found")?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("workspace_file_unavailable".into());
    }
    let canonical_target = fs::canonicalize(&target).map_err(|_| "workspace_file_not_found")?;
    if !canonical_target.starts_with(&workspace) {
        return Err("workspace_outside_projects_root".into());
    }
    let raw = fs::read(&canonical_target).map_err(|_| "workspace_file_unreadable")?;
    let truncated = raw.len() as u64 > MAX_PREVIEW_BYTES;
    let slice = if truncated {
        &raw[..MAX_PREVIEW_BYTES as usize]
    } else {
        &raw
    };
    let content = String::from_utf8_lossy(slice).into_owned();
    Ok(WorkspaceFileContent {
        path: relative_path.to_owned(),
        content,
        truncated,
    })
}

pub fn git_status_for_workspace(
    root: &Path,
    workspace_path: &str,
) -> Result<WorkspaceGitStatus, String> {
    let workspace = validate_workspace(root, workspace_path)?;
    if !workspace.join(".git").exists() {
        return Ok(WorkspaceGitStatus {
            is_repo: false,
            branch: None,
            clean: true,
            files: Vec::new(),
            diff: String::new(),
        });
    }

    let branch = Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(&workspace)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|value| !value.is_empty());

    let status_output = Command::new("git")
        .args(["status", "--porcelain=v1"])
        .current_dir(&workspace)
        .output()
        .map_err(|_| "git_unavailable")?;
    if !status_output.status.success() {
        return Err("git_status_failed".into());
    }
    let files = String::from_utf8_lossy(&status_output.stdout)
        .lines()
        .filter_map(|line| {
            if line.len() < 4 {
                return None;
            }
            let status = line[..2].trim().to_owned();
            let path = line[3..].trim().to_owned();
            Some(GitDiffFile { path, status })
        })
        .collect::<Vec<_>>();

    let diff_output = Command::new("git")
        .args(["diff", "--no-color"])
        .current_dir(&workspace)
        .output()
        .ok()
        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
        .unwrap_or_default();
    let diff = diff_output.chars().take(60_000).collect::<String>();

    Ok(WorkspaceGitStatus {
        is_repo: true,
        branch,
        clean: files.is_empty(),
        files,
        diff,
    })
}

pub fn git_init_workspace(root: &Path, workspace_path: &str) -> Result<WorkspaceGitStatus, String> {
    let workspace = validate_workspace(root, workspace_path)?;
    if !workspace.join(".git").exists() {
        let init = Command::new("git")
            .args(["init", "-b", "main"])
            .current_dir(&workspace)
            .output()
            .map_err(|_| "git_unavailable")?;
        if !init.status.success() {
            return Err("git_init_failed".into());
        }
        let gitignore = workspace.join(".gitignore");
        if !gitignore.exists() {
            let _ = fs::write(gitignore, ".nuvem/\nnode_modules/\n.env*\n");
        }
    }
    git_status_for_workspace(root, workspace_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_private_workspace_entries() {
        for name in [
            ".git",
            ".nuvem",
            ".env.local",
            "node_modules",
            "credentials.json",
            "client-secret.json",
            "private.pem",
            "deploy.key",
        ] {
            assert!(is_private_workspace_entry(name));
        }
        for name in ["templates", "header.tpl", "config", "theme.json"] {
            assert!(!is_private_workspace_entry(name));
        }
    }
}
