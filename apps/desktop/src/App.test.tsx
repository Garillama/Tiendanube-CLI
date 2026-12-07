import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { StudioBridge } from "./lib/bridge";

function createMockBridge(): StudioBridge {
  return {
    isNative: () => false,
    cliStatus: vi.fn().mockResolvedValue({ installed: true, version: "3.1.0", multiStore: true, binaryPath: "tiendanube" }),
    stores: vi.fn().mockResolvedValue([
      { alias: "mi-tienda", storeId: "101", storeUrl: "https://mi-tienda.mitiendanube.com", host: "mi-tienda.mitiendanube.com", hasApi: true, hasFtp: false, isDefault: true, currentFolder: false, lastUsedAt: null }
    ]),
    themes: vi.fn().mockResolvedValue([
      { id: "456", title: "Ipanema Principal", baseTheme: "ipanema", variant: "base", version: "3.0.0", themeType: "sections", productive: true, forked: false, archived: false, sectionable: true },
      { id: "789", title: "Borrador Promo", baseTheme: "ipanema", variant: "base", version: "3.0.0", themeType: "sections", productive: false, forked: true, archived: false, sectionable: true }
    ]),
    localThemes: vi.fn().mockResolvedValue([
      { id: "456", title: "Local #456", baseTheme: "local", variant: null, version: "1.7.0", themeType: "sections", productive: false, forked: true, archived: false, sectionable: true }
    ]),
    openPartnerPortal: vi.fn().mockResolvedValue(undefined),
    workspaceRootGet: vi.fn().mockResolvedValue("/home/dev/tiendanube-workspaces"),
    workspaceRootSet: vi.fn().mockResolvedValue("/home/dev/tiendanube-workspaces"),
    prepareThemeWorkspace: vi.fn().mockResolvedValue({ path: "/home/dev/tiendanube-workspaces/mi-tienda/theme-456" }),
    workspaceFiles: vi.fn().mockResolvedValue([{ path: "templates", isDirectory: true }, { path: "templates/home.tpl", isDirectory: false }]),
    workspaceReadFile: vi.fn().mockResolvedValue({ path: "templates/home.tpl", content: "<h1>Hola</h1>", truncated: false }),
    workspaceGitStatus: vi.fn().mockResolvedValue({ isRepo: false, branch: null, clean: true, files: [], diff: "" }),
    workspaceGitInit: vi.fn().mockResolvedValue({ isRepo: true, branch: "main", clean: true, files: [], diff: "" }),
    cliStart: vi.fn(),
    cliPoll: vi.fn(),
    cliInput: vi.fn(),
    cliStop: vi.fn(),
    ptyStart: vi.fn().mockImplementation(async (req) => ({
      sessionId: req.action ? `pty-${req.action}` : "pty-shell-1",
      title: req.action ? `tiendanube ${req.action}` : "shell · theme-456",
      cwd: req.workspacePath,
      running: true,
      exitCode: null
    })),
    ptyWrite: vi.fn().mockResolvedValue(undefined),
    ptyResize: vi.fn().mockResolvedValue(undefined),
    ptyStop: vi.fn().mockResolvedValue({ sessionId: "pty-shell-1", title: "shell", cwd: "/tmp", running: false, exitCode: 0 }),
    onPtyOutput: vi.fn().mockResolvedValue(() => undefined),
    localAgentStatuses: vi.fn().mockResolvedValue([
      { kind: "codex", installed: true, version: "0.1.0", authenticated: true, permissionGranted: true },
      { kind: "claude", installed: true, version: "1.0.0", authenticated: false, permissionGranted: false },
      { kind: "antigravity", installed: true, version: "1.0.0", authenticated: true, permissionGranted: false }
    ]),
    localAgentSetPermission: vi.fn().mockResolvedValue(undefined),
    localAgentInstallStart: vi.fn().mockResolvedValue({
      sessionId: "install-codex-1",
      kind: "codex",
      running: false,
      exitCode: 0,
      lines: ["$ npm install -g --prefix ~/.local @openai/codex@latest", "added 1 package"]
    }),
    localAgentAuthStart: vi.fn(),
    localAgentAuthPoll: vi.fn(),
    localAgentAuthInput: vi.fn(),
    localAgentAuthStop: vi.fn(),
    modelProfilesList: vi.fn().mockResolvedValue([
      { id: "p1", label: "Codex Local", provider: "local-cli", model: "default", agentKind: "codex", hasApiKey: false, enabled: true, createdAt: "1" },
      { id: "p2", label: "Antigravity (agy)", provider: "local-cli", model: "default", agentKind: "antigravity", hasApiKey: false, enabled: true, createdAt: "2" }
    ]),
    modelProfileCreate: vi.fn(),
    modelProfileToggle: vi.fn(),
    modelProfileDelete: vi.fn(),
    chatSessionsList: vi.fn().mockResolvedValue([]),
    chatSessionCreate: vi.fn().mockResolvedValue({ id: "c1", alias: "mi-tienda", themeId: "456", themeTitle: "Ipanema Principal", title: "Revisar header", profileId: "p1", createdAt: "1", updatedAt: "1" }),
    chatMessagesList: vi.fn().mockResolvedValue([]),
    chatSendMessage: vi.fn().mockResolvedValue([
      { id: "m1", sessionId: "c1", role: "user", content: "Revisa header.tpl", providerLabel: null, createdAt: "1" },
      { id: "m2", sessionId: "c1", role: "assistant", content: "Revisado sin publicar", providerLabel: "Codex Local", createdAt: "2" }
    ]),
    chatOrchestrate: vi.fn().mockResolvedValue([
      { id: "o1", sessionId: "c1", role: "user", content: "Optimiza header", providerLabel: null, createdAt: "1" },
      { id: "o2", sessionId: "c1", role: "assistant", content: "Plan listo", providerLabel: "Antigravity (agy) · Planificador", createdAt: "2" },
      { id: "o3", sessionId: "c1", role: "assistant", content: "Implementado en header.tpl", providerLabel: "Codex CLI · Implementador", createdAt: "3" },
      { id: "o4", sessionId: "c1", role: "assistant", content: "QA aprobado", providerLabel: "Antigravity (agy) · Revisor QA", createdAt: "4" }
    ]),
    onOrchestrationProgress: vi.fn().mockResolvedValue(() => undefined)
  };
}

describe("Tiendanube CLI Studio", () => {
  it("inicia directamente en la Terminal PTY, soporta Split/Chat y muestra estados LIVE/NO LIVE", async () => {
    const user = userEvent.setup();
    const bridge = createMockBridge();
    render(<App bridge={bridge} />);

    expect(await screen.findByText("home.tpl")).toBeInTheDocument();
    expect(screen.getAllByText("LIVE").length).toBeGreaterThan(0);
    expect(screen.getAllByText("NO LIVE").length).toBeGreaterThan(0);

    await waitFor(() => {
      expect(bridge.ptyStart).toHaveBeenCalledWith(expect.objectContaining({
        mode: "shell",
        workspacePath: "/home/dev/tiendanube-workspaces/mi-tienda/theme-456"
      }));
    });

    await user.click(screen.getByRole("button", { name: "Split" }));
    expect(await screen.findByText(/Codex Local/i)).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/Describe el cambio para la plantilla/i);
    await user.type(textarea, "Revisa header.tpl");
    await user.click(screen.getByRole("button", { name: "Enviar" }));

    await waitFor(() => {
      expect(screen.getByText("Revisado sin publicar")).toBeInTheDocument();
    });
  });

  it("exige confirmacion humana antes de ejecutar theme pull en la shell activa y abre codigo amplio", async () => {
    const user = userEvent.setup();
    const bridge = createMockBridge();
    render(<App bridge={bridge} />);

    expect(await screen.findByText("home.tpl")).toBeInTheDocument();
    await waitFor(() => {
      expect(bridge.ptyStart).toHaveBeenCalledWith(expect.objectContaining({ mode: "shell" }));
    });

    await user.click(screen.getByRole("button", { name: /home\.tpl/i }));
    expect(await screen.findByText("<h1>Hola</h1>")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Descargar plantilla/i }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar acción" }));
    await waitFor(() => {
      expect(bridge.ptyWrite).toHaveBeenCalledWith(
        "pty-shell-1",
        expect.stringContaining("tiendanube --yes theme pull --theme-id 456 --alias mi-tienda")
      );
    });

    await user.click(screen.getByRole("button", { name: /Comandos/i }));
    expect(screen.getByRole("dialog", { name: "Paleta de comandos" })).toBeInTheDocument();
  });

  it("muestra plantillas locales y boton de reconexion cuando el token expira (401)", async () => {
    const bridge = createMockBridge();
    bridge.themes = vi.fn().mockRejectedValue(new Error("cli_auth_expired"));
    render(<App bridge={bridge} />);

    expect(await screen.findByText(/La sesión de/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reconectar mi-tienda/i })).toBeInTheDocument();
    expect((await screen.findAllByText("Local #456")).length).toBeGreaterThan(0);
  });

  it("permite ocultar la terminal, mostrar agentes y orquestar antigravity + codex", async () => {
    const user = userEvent.setup();
    const bridge = createMockBridge();
    bridge.localAgentStatuses = vi.fn().mockResolvedValue([
      { kind: "codex", installed: true, version: "0.174.0", authenticated: true, permissionGranted: true },
      { kind: "claude", installed: false, version: null, authenticated: false, permissionGranted: false },
      { kind: "antigravity", installed: true, version: "1.5.25", authenticated: true, permissionGranted: true }
    ]);

    render(<App bridge={bridge} />);
    expect(await screen.findByText("home.tpl")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ocultar terminal" }));
    expect(await screen.findByRole("region", { name: /Estudio de agentes y orquestación/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Orquestación \(agy \+ codex\)/i }));
    const textarea = screen.getByPlaceholderText(/Describe la tarea para orquestar/i);
    await user.type(textarea, "Optimiza header");
    await user.click(screen.getByRole("button", { name: "Orquestar" }));

    await waitFor(() => {
      expect(bridge.chatOrchestrate).toHaveBeenCalledWith(expect.objectContaining({
        plannerKind: "antigravity",
        implementerKind: "codex",
        prompt: "Optimiza header"
      }));
      expect(screen.getByText("QA aprobado")).toBeInTheDocument();
    });
  });

  it("habilita instalar Codex CLI desde la vista Agentes tras confirmacion", async () => {
    const user = userEvent.setup();
    const bridge = createMockBridge();
    bridge.localAgentStatuses = vi.fn().mockResolvedValue([
      { kind: "codex", installed: false, version: null, authenticated: false, permissionGranted: false, installHint: "npm install -g --prefix ~/.local @openai/codex@latest" },
      { kind: "claude", installed: false, version: null, authenticated: false, permissionGranted: false },
      { kind: "antigravity", installed: true, version: "1.5.25", authenticated: true, permissionGranted: true }
    ]);

    render(<App bridge={bridge} />);
    await user.click(screen.getByRole("button", { name: "Agentes" }));

    const installBtn = await screen.findByRole("button", { name: "Instalar Codex" });
    await user.click(installBtn);
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar instalación" }));
    await waitFor(() => {
      expect(bridge.localAgentInstallStart).toHaveBeenCalledWith("codex");
      expect(screen.getByText(/added 1 package/i)).toBeInTheDocument();
    });
  });
});
