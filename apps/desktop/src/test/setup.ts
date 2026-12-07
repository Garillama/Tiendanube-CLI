import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
});

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 100;
    rows = 28;
    loadAddon() {}
    open() {}
    writeln() {}
    write() {}
    clear() {}
    focus() {}
    dispose() {}
    getSelection() {
      return "";
    }
    attachCustomKeyEventHandler() {}
    onData() {
      return { dispose: () => undefined };
    }
  }
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  }
}));
