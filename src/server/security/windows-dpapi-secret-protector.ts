import { spawn } from "node:child_process";
import type { SecretProtector } from "./secret-protector.js";

const encodingSetup = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);";
const protectScript = `${encodingSetup}$value=[Console]::In.ReadToEnd();$bytes=[Text.Encoding]::UTF8.GetBytes($value);$result=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($result))`;
const unprotectScript = `${encodingSetup}$value=[Console]::In.ReadToEnd();$bytes=[Convert]::FromBase64String($value);$result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Text.Encoding]::UTF8.GetString($result))`;

function runDpapi(script: string, input: string, errorCode: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"]
    });
    const output: Buffer[] = [];
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      reject(new Error(`${errorCode}: Windows could not process the saved API Key`));
    };
    child.once("error", fail);
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.once("close", (code) => {
      if (settled) return;
      if (code !== 0) { fail(); return; }
      settled = true;
      resolve(Buffer.concat(output).toString("utf8"));
    });
    child.stdin.once("error", fail);
    child.stdin.end(input, "utf8");
  });
}

export class WindowsDpapiSecretProtector implements SecretProtector {
  async protect(value: string): Promise<string> {
    return runDpapi(protectScript, value, "AI_SECRET_ENCRYPT_FAILED");
  }

  async unprotect(value: string): Promise<string> {
    return runDpapi(unprotectScript, value, "AI_SECRET_DECRYPT_FAILED");
  }
}
