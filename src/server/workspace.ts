import { mkdir } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { loadConfig } from "./config.js";

export const projectDataRoot = loadConfig().dataRoot;

export function safeChild(root: string, relativePath: string): string {
  if (!relativePath || isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath)) {
    throw new Error("PATH_TRAVERSAL: path must be relative");
  }
  const resolvedRoot = resolve(root);
  const result = resolve(resolvedRoot, relativePath);
  const relation = relative(resolvedRoot, result);
  if (!relation || relation.startsWith("..") || isAbsolute(relation)) {
    throw new Error("PATH_TRAVERSAL: path escapes workspace");
  }
  return result;
}

export function taskDir(taskId: string, root = projectDataRoot): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(taskId)) throw new Error("TASK_ID_INVALID");
  return safeChild(root, `tasks/${taskId}`);
}

export async function ensureWorkspace(root = projectDataRoot): Promise<void> {
  await mkdir(root, { recursive: true });
}
