// The extension and desktop adapters implement the same typed host surface.
// Keeping this contract separate prevents the shared engine from loading VS Code.
export * from "vscode";
