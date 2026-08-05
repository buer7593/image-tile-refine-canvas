import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = resolve(import.meta.dirname, "..");

describe("local deployment scripts", () => {
  it("runs only the built server entry and keeps runtime data outside the project", async () => {
    const script = await readFile(resolve(projectRoot, "run.ps1"), "utf8");
    expect(script).toContain("dist\\server\\server\\http\\server.js");
    expect(script).toContain("IMAGE_REFINE_DATA_ROOT");
    expect(script).toContain("LOCALAPPDATA");
    expect(script).toContain("runtime\\node.exe");
    expect(script).not.toContain("npm run dev");
  });

  it("builds a whitelist release without secrets or user data", async () => {
    const script = await readFile(resolve(projectRoot, "构建发布包.ps1"), "utf8");
    expect(script).toContain("release-files.sha256");
    expect(script).toContain("node_modules");
    expect(script).toContain("runtimeDestination");
    expect(script).toContain("dist");
    expect(script).not.toMatch(/Copy-Item\s+[^\r\n]*\.env/i);
    expect(script).not.toMatch(/Copy-Item\s+[^\r\n]*(data|\.db)/i);
  });
});
