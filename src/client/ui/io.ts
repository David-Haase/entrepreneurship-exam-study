import { err, ok, type Result } from "../../shared/decode.ts";

export function downloadJson(name: string, payload: unknown): void {
  downloadJsonText(name, `${JSON.stringify(payload, null, 2)}\n`);
}

export function downloadJsonText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function readTextFile(file: File): Promise<Result<string, string>> {
  try {
    return ok(await file.text());
  } catch (error) {
    return err(error instanceof Error && error.message ? error.message : "Could not read file.");
  }
}

async function handleSelectedFile(
  input: HTMLInputElement,
  file: File,
  onFile: (result: Result<string, string>) => void
): Promise<void> {
  const result = await readTextFile(file);
  input.value = "";
  onFile(result);
}

export function bindFileImport(
  button: HTMLButtonElement,
  input: HTMLInputElement,
  onFile: (result: Result<string, string>) => void
): void {
  button.addEventListener("click", () => {
    input.click();
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    void handleSelectedFile(input, file, onFile);
  });
}
