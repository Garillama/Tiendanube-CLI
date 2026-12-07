import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type TiendanubeCliAction = "login" | "pull" | "fork" | "watch";

export type TiendanubeCliStatus = {
  installed: boolean;
  version: string | null;
  multiStore: boolean;
  binaryPath: string;
};

export type TiendanubeStore = {
  alias: string;
  storeId: string | null;
  storeUrl: string | null;
  host: string | null;
  hasApi: boolean;
  hasFtp: boolean;
  isDefault: boolean;
  currentFolder: boolean;
  lastUsedAt: string | null;
};

export type TiendanubeTheme = {
  id: string;
  title: string;
  baseTheme: string | null;
  variant: string | null;
  version: string | null;
  themeType: string | null;
  productive: boolean;
  forked: boolean;
  archived: boolean;
  sectionable: boolean;
};

export type TiendanubeCliSession = {
  sessionId: string;
  action: TiendanubeCliAction;
  running: boolean;
  exitCode: number | null;
  lines: string[];
};

export type PtySessionInfo = {
  sessionId: string;
  title: string;
  cwd: string;
  running: boolean;
  exitCode: number | null;
};

export type PtyOutputEvent = {
  sessionId: string;
  chunk: string;
  running: boolean;
  exitCode: number | null;
};

export type WorkspaceFileEntry = {
  path: string;
  isDirectory: boolean;
};

export type WorkspaceFileContent = {
  path: string;
  content: string;
  truncated: boolean;
};

export type GitDiffFile = {
  path: string;
  status: string;
};

export type WorkspaceGitStatus = {
  isRepo: boolean;
  branch: string | null;
  clean: boolean;
  files: GitDiffFile[];
  diff: string;
};

export type LocalAgentKind = "codex" | "claude" | "antigravity";

export type LocalAgentStatus = {
  kind: LocalAgentKind;
  installed: boolean;
  version: string | null;
  authenticated: boolean;
  permissionGranted: boolean;
  installHint?: string;
};

export type OrchestrationStrategy = "plan-implement-review" | "dual-council";

export type OrchestrationProgressEvent = {
  sessionId: string;
  step: number;
  totalSteps: number;
  agentKind: LocalAgentKind;
  roleLabel: string;
  status: string;
};

export type LocalAgentSession = {
  sessionId: string;
  kind: LocalAgentKind;
  running: boolean;
  exitCode: number | null;
  lines: string[];
};

export type ModelProviderKind = "local-cli" | "openai" | "anthropic";

export type ModelProfile = {
  id: string;
  label: string;
  provider: ModelProviderKind;
  model: string;
  agentKind: LocalAgentKind | null;
  hasApiKey: boolean;
  enabled: boolean;
  createdAt: string;
};

export type ChatSession = {
  id: string;
  alias: string;
  themeId: string;
  themeTitle: string;
  title: string;
  profileId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  content: string;
  providerLabel: string | null;
  createdAt: string;
};

export type StudioBridge = {
  isNative(): boolean;
  cliStatus(): Promise<TiendanubeCliStatus>;
  stores(): Promise<TiendanubeStore[]>;
  themes(alias: string): Promise<TiendanubeTheme[]>;
  localThemes?(alias: string): Promise<TiendanubeTheme[]>;
  openPartnerPortal(): Promise<void>;
  workspaceRootGet(): Promise<string>;
  workspaceRootSet(path: string): Promise<string>;
  prepareThemeWorkspace(input: { basePath?: string; alias: string; themeId: string }): Promise<{ path: string }>;
  workspaceFiles(workspacePath: string): Promise<WorkspaceFileEntry[]>;
  workspaceReadFile(workspacePath: string, relativePath: string): Promise<WorkspaceFileContent>;
  workspaceGitStatus(workspacePath: string): Promise<WorkspaceGitStatus>;
  workspaceGitInit(workspacePath: string): Promise<WorkspaceGitStatus>;
  cliStart(input: { action: TiendanubeCliAction; workspacePath: string; themeId?: string; alias?: string }): Promise<TiendanubeCliSession>;
  cliPoll(sessionId: string): Promise<TiendanubeCliSession>;
  cliInput(sessionId: string, value: string): Promise<void>;
  cliStop(sessionId: string): Promise<TiendanubeCliSession>;
  ptyStart(input: { mode: "shell" | "tiendanube"; workspacePath: string; action?: TiendanubeCliAction; themeId?: string; alias?: string; cols?: number; rows?: number }): Promise<PtySessionInfo>;
  ptyWrite(sessionId: string, data: string): Promise<void>;
  ptyResize(sessionId: string, cols: number, rows: number): Promise<void>;
  ptyStop(sessionId: string): Promise<PtySessionInfo>;
  onPtyOutput(handler: (event: PtyOutputEvent) => void): Promise<UnlistenFn>;
  localAgentStatuses(): Promise<LocalAgentStatus[]>;
  localAgentSetPermission(kind: LocalAgentKind, granted: boolean): Promise<void>;
  localAgentInstallStart?(kind: LocalAgentKind): Promise<LocalAgentSession>;
  localAgentAuthStart(kind: LocalAgentKind): Promise<LocalAgentSession>;
  localAgentAuthPoll(sessionId: string): Promise<LocalAgentSession>;
  localAgentAuthInput(sessionId: string, value: string): Promise<void>;
  localAgentAuthStop(sessionId: string): Promise<LocalAgentSession>;
  modelProfilesList(): Promise<ModelProfile[]>;
  modelProfileCreate(input: { label: string; provider: ModelProviderKind; model: string; agentKind?: LocalAgentKind | null; apiKey?: string; enabled?: boolean }): Promise<ModelProfile>;
  modelProfileToggle(id: string, enabled: boolean): Promise<void>;
  modelProfileDelete(id: string): Promise<void>;
  chatSessionsList(alias?: string, themeId?: string): Promise<ChatSession[]>;
  chatSessionCreate(input: { alias: string; themeId: string; themeTitle: string; title: string; profileId?: string | null }): Promise<ChatSession>;
  chatMessagesList(sessionId: string): Promise<ChatMessage[]>;
  chatSendMessage(input: { sessionId: string; profileId: string; prompt: string; workspacePath?: string; storeAlias: string; themeId: string; themeTitle: string; themeProductive: boolean }): Promise<ChatMessage[]>;
  chatOrchestrate?(input: {
    sessionId: string;
    strategy: OrchestrationStrategy;
    plannerKind: LocalAgentKind;
    plannerModel: string;
    implementerKind: LocalAgentKind;
    implementerModel: string;
    prompt: string;
    workspacePath?: string;
    storeAlias: string;
    themeId: string;
    themeTitle: string;
    themeProductive: boolean;
  }): Promise<ChatMessage[]>;
  onOrchestrationProgress?(handler: (event: OrchestrationProgressEvent) => void): Promise<UnlistenFn>;
};

const hasTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const nativeBridge: StudioBridge = {
  isNative: hasTauri,
  cliStatus: () => invoke("tiendanube_cli_status"),
  stores: () => invoke("tiendanube_cli_stores"),
  themes: (alias) => invoke("tiendanube_cli_themes", { alias }),
  localThemes: (alias) => invoke("tiendanube_local_themes", { alias }),
  openPartnerPortal: () => invoke("tiendanube_open_partner_portal"),
  workspaceRootGet: () => invoke("workspace_root_get"),
  workspaceRootSet: (path) => invoke("workspace_root_set", { path }),
  prepareThemeWorkspace: (request) => invoke("tiendanube_prepare_theme_workspace", { request }),
  workspaceFiles: (workspacePath) => invoke("workspace_files", { workspacePath }),
  workspaceReadFile: (workspacePath, relativePath) => invoke("workspace_read_file", { workspacePath, relativePath }),
  workspaceGitStatus: (workspacePath) => invoke("workspace_git_status", { workspacePath }),
  workspaceGitInit: (workspacePath) => invoke("workspace_git_init", { workspacePath }),
  cliStart: (request) => invoke("tiendanube_cli_start", { request }),
  cliPoll: (sessionId) => invoke("tiendanube_cli_poll", { sessionId }),
  cliInput: (sessionId, value) => invoke("tiendanube_cli_input", { sessionId, value }),
  cliStop: (sessionId) => invoke("tiendanube_cli_stop", { sessionId }),
  ptyStart: (request) => invoke("pty_start", { request }),
  ptyWrite: (sessionId, data) => invoke("pty_write", { sessionId, data }),
  ptyResize: (sessionId, cols, rows) => invoke("pty_resize", { sessionId, cols, rows }),
  ptyStop: (sessionId) => invoke("pty_stop", { sessionId }),
  onPtyOutput: (handler) => hasTauri() ? listen<PtyOutputEvent>("pty-output", (event) => handler(event.payload)) : Promise.resolve(() => undefined),
  localAgentStatuses: () => invoke("local_agent_statuses"),
  localAgentSetPermission: (kind, granted) => invoke("local_agent_set_permission", { kind, granted }),
  localAgentInstallStart: (kind) => invoke("local_agent_install_start", { kind }),
  localAgentAuthStart: (kind) => invoke("local_agent_auth_start", { kind }),
  localAgentAuthPoll: (sessionId) => invoke("local_agent_auth_poll", { sessionId }),
  localAgentAuthInput: (sessionId, value) => invoke("local_agent_auth_input", { sessionId, value }),
  localAgentAuthStop: (sessionId) => invoke("local_agent_auth_stop", { sessionId }),
  modelProfilesList: () => invoke("model_profiles_list"),
  modelProfileCreate: (request) => invoke("model_profile_create", { request }),
  modelProfileToggle: (id, enabled) => invoke("model_profile_toggle", { id, enabled }),
  modelProfileDelete: (id) => invoke("model_profile_delete", { id }),
  chatSessionsList: (alias, themeId) => invoke("chat_sessions_list", { alias, themeId }),
  chatSessionCreate: (request) => invoke("chat_session_create", { request }),
  chatMessagesList: (sessionId) => invoke("chat_messages_list", { sessionId }),
  chatSendMessage: (request) => invoke("chat_send_message", { request }),
  chatOrchestrate: (request) => invoke("chat_orchestrate", { request }),
  onOrchestrationProgress: (handler) => hasTauri()
    ? listen<OrchestrationProgressEvent>("orchestration-progress", (event) => handler(event.payload))
    : Promise.resolve(() => undefined)
};
