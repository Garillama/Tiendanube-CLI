#!/usr/bin/env node
import { execFileSync } from "node:child_process";

function checkBinary(cmd, args = ["--version"]) {
  try {
    const out = execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    return { ok: true, output: out.split("\n")[0] ?? "" };
  } catch {
    return { ok: false, output: "no detectado" };
  }
}

const checks = [
  { name: "Node.js (>= 24.22.1 recomendado)", ...checkBinary("node", ["-v"]) },
  { name: "pnpm (>= 9)", ...checkBinary("pnpm", ["-v"]) },
  { name: "Tiendanube CLI (>= 3.0.0)", ...checkBinary(process.env.TIENDANUBE_CLI_BIN || "tiendanube", ["--version"]) },
  { name: "Rustc", ...checkBinary("rustc", ["--version"]) },
  { name: "Cargo", ...checkBinary("cargo", ["--version"]) },
  { name: "Git", ...checkBinary("git", ["--version"]) },
  { name: "Codex CLI (opcional)", ...checkBinary("codex", ["--version"]) },
  { name: "Claude Code CLI (opcional)", ...checkBinary("claude", ["--version"]) },
  { name: "Antigravity CLI (opcional)", ...checkBinary("agy", ["--version"]) }
];

if (process.platform === "linux") {
  checks.push({
    name: "WebKitGTK 4.1 (Tauri Linux)",
    ...checkBinary("pkg-config", ["--modversion", "webkit2gtk-4.1"])
  });
}

let requiredFailures = 0;
for (const item of checks) {
  const optional = item.name.includes("(opcional)");
  const mark = item.ok ? "OK " : optional ? "OPT" : "ERR";
  if (!item.ok && !optional) requiredFailures += 1;
  console.log(`[${mark}] ${item.name}: ${item.output}`);
}

process.exit(requiredFailures > 0 ? 1 : 0);
