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
  installHint: string;
};

export type LocalAgentSession = {
  sessionId: string;
  kind: LocalAgentKind;
  running: boolean;
  exitCode: number | null;
  lines: string[];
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
