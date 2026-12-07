import { useState } from "react";
import type { WorkspaceFileContent, WorkspaceFileEntry, WorkspaceGitStatus } from "../lib/bridge";
import { Icon } from "./Icons";

function extensionBadge(path: string, isDirectory: boolean) {
  if (isDirectory) return null;
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "tpl" || ext === "liquid") return { label: ext.toUpperCase(), tone: "tpl" };
  if (ext === "json") return { label: "JSON", tone: "json" };
  if (ext === "css" || ext === "scss") return { label: ext.toUpperCase(), tone: "css" };
  if (ext === "js" || ext === "ts") return { label: ext.toUpperCase(), tone: "js" };
  return null;
}

function ColoredDiff({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <div className="diff-viewer" role="region" aria-label="Diferencias Git">
      {lines.map((line, index) => {
        const cls = line.startsWith("+++") || line.startsWith("---")
          ? "diff-line diff-line--meta"
          : line.startsWith("@@")
            ? "diff-line diff-line--hunk"
            : line.startsWith("+")
              ? "diff-line diff-line--add"
              : line.startsWith("-")
                ? "diff-line diff-line--del"
                : "diff-line";
        return (
          <div key={`${index}-${line.slice(0, 16)}`} className={cls}>
            <span>{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

export function InspectorPane({
  files,
  previewFile,
  gitStatus,
  themeWorkspacePath,
  onSelectFile,
  onClosePreview,
  onInitGit,
  onRefresh
}: {
  files: WorkspaceFileEntry[];
  previewFile: WorkspaceFileContent | null;
  gitStatus: WorkspaceGitStatus | null;
  themeWorkspacePath: string;
  onSelectFile: (entry: WorkspaceFileEntry) => void;
  onClosePreview: () => void;
  onInitGit: () => void;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<"files" | "git">("files");
  const [filter, setFilter] = useState("");

  const visibleFiles = files.filter((entry) =>
    entry.path.toLowerCase().includes(filter.trim().toLowerCase())
  );

  return (
    <aside className="tn-inspector" aria-label="Inspector del workspace">
      <header className="inspector-tabs">
        <button className={tab === "files" ? "is-active" : ""} onClick={() => setTab("files")}>
          <Icon name="file" />
          <span>Archivos</span>
          <small>{files.length}</small>
        </button>
        <button
          className={tab === "git" ? "is-active" : ""}
          onClick={() => {
            setTab("git");
            onRefresh();
          }}
        >
          <Icon name="git" />
          <span>Cambios</span>
          <small>{gitStatus?.files.length ?? 0}</small>
        </button>
      </header>

      {tab === "files" ? (
        <div className="inspector-body">
          <div className="inspector-search-row">
            <div className="inspector-search-wrap">
              <Icon name="search" />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filtrar archivos del tema…"
                aria-label="Filtrar archivos"
              />
            </div>
            <button className="icon-btn" onClick={onRefresh} title="Actualizar archivos" aria-label="Actualizar archivos">
              <Icon name="refresh" />
            </button>
          </div>

          <ul className="file-tree">
            {visibleFiles.map((entry) => {
              const badge = extensionBadge(entry.path, entry.isDirectory);
              const active = previewFile?.path === entry.path;
              return (
                <li key={entry.path}>
                  <button
                    className={`${entry.isDirectory ? "is-dir" : ""} ${active ? "is-selected" : ""}`.trim()}
                    onClick={() => onSelectFile(entry)}
                    disabled={entry.isDirectory}
                  >
                    <Icon name={entry.isDirectory ? "folder" : "file"} />
                    <span className="file-tree__path">{entry.path}</span>
                    {badge && <em className={`ext-badge ext-badge--${badge.tone}`}>{badge.label}</em>}
                  </button>
                </li>
              );
            })}
            {!visibleFiles.length && (
              <li className="inspector-empty">
                {themeWorkspacePath
                  ? "Aún no hay archivos descargados. Usa `theme pull` para traer la plantilla."
                  : "Selecciona una tienda y una plantilla para inspeccionar sus archivos."}
              </li>
            )}
          </ul>

          {previewFile && (
            <section className="code-preview" aria-label={`Vista previa ${previewFile.path}`}>
              <header>
                <span>{previewFile.path}</span>
                <button className="icon-btn" onClick={onClosePreview} aria-label="Cerrar vista previa">
                  <Icon name="close" />
                </button>
              </header>
              <div className="code-preview__lines">
                {previewFile.content.split("\n").map((line, index) => (
                  <div key={index} className="code-line">
                    <b>{index + 1}</b>
                    <code>{line || " "}</code>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="inspector-body">
          {!gitStatus?.isRepo ? (
            <div className="git-onboarding">
              <Icon name="git" />
              <strong>Control de cambios local</strong>
              <p>
                Inicializa Git dentro de esta carpeta para auditar línea por línea cualquier edición
                antes de ejecutar <code>theme watch</code>.
              </p>
              <button className="btn-primary" onClick={onInitGit} disabled={!themeWorkspacePath}>
                Inicializar Git local
              </button>
            </div>
          ) : (
            <div className="git-panel">
              <header className="git-panel__meta">
                <span>{gitStatus.branch ?? "main"}</span>
                <span>{gitStatus.clean ? "Sin cambios" : `${gitStatus.files.length} modificado(s)`}</span>
              </header>
              {gitStatus.files.length > 0 && (
                <ul className="git-files">
                  {gitStatus.files.map((item) => (
                    <li key={item.path}>
                      <code>{item.status}</code>
                      <span>{item.path}</span>
                    </li>
                  ))}
                </ul>
              )}
              {gitStatus.diff ? (
                <ColoredDiff diff={gitStatus.diff} />
              ) : (
                <p className="inspector-empty">Working tree limpio.</p>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
