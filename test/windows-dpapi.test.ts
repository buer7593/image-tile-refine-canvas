import { describe, expect, it } from "vitest";
import { WindowsDpapiSecretProtector } from "../src/server/security/windows-dpapi-secret-protector.js";

describe("Windows DPAPI secret protector", () => {
  it.runIf(process.platform === "win32")("round trips a secret for the current Windows user", async () => {
    const protector = new WindowsDpapiSecretProtector();
    const secret = "本机-api-key-123";
    const cipher = await protector.protect(secret);
    expect(cipher).not.toContain(secret);
    expect(cipher).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(await protector.unprotect(cipher)).toBe(secret);
  });

  it.runIf(process.platform === "win32")("returns a stable safe error for invalid ciphertext", async () => {
    const protector = new WindowsDpapiSecretProtector();
    const invalid = "not-valid-dpapi-cipher";
    await expect(protector.unprotect(invalid)).rejects.toThrow(/AI_SECRET_DECRYPT_FAILED/);
    try { await protector.unprotect(invalid); }
    catch (error) { expect(String(error)).not.toContain(invalid); }
  });
});
