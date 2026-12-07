import { useState } from "react";
import type { WorkspaceFileContent } from "../lib/bridge";
import { Icon } from "./Icons";

export function CodeViewerPane({
  file,
  expanded,
  onToggleExpand,
  onClose
}: {
  file: WorkspaceFileContent;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const copyCode = async () => {
    await navigator.clipboard?.writeText(file.content).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const lines = file.content.split("\n");

  return (
    <section className={`code-stage ${expanded ? "is-expanded" : ""}`} aria-label={`Archivo ${file.path}`}>
      <header className="code-stage__bar">
        <div className="code-stage__file">
          <Icon name="file" />
          <strong>{file.path}</strong>
          <small>{lines.length} líneas{file.truncated ? " · truncado a 256 KB" : ""}</small>
        </div>
        <div className="code-stage__actions">
          <button className="tn-chip" onClick={() => void copyCode()}>
            <Icon name="copy" />
            <span>{copied ? "Copiado" : "Copiar"}</span>
          </button>
          <button className="tn-chip" onClick={onToggleExpand}>
            {expanded ? "Mostrar terminal" : "Expandir"}
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar archivo">
            <Icon name="close" />
          </button>
        </div>
      </header>

      <div className="code-stage__body">
        {lines.map((line, index) => (
          <div key={index} className="code-stage__line">
            <b>{index + 1}</b>
            <code>{line || " "}</code>
          </div>
        ))}
      </div>
    </section>
  );
}
