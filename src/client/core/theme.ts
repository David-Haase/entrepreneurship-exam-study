import type { ThemeChoice } from "../../shared/preferences.ts";

export { themeChoices, type ThemeChoice } from "../../shared/preferences.ts";
export type ResolvedTheme = "light" | "dark";

export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): ResolvedTheme {
  if (choice === "system") return systemPrefersDark ? "dark" : "light";
  return choice;
}

// When the device already supplies the target theme, restore automatic switching.
export function toggledChoice(choice: ThemeChoice, systemPrefersDark: boolean): ThemeChoice {
  const shown = resolveTheme(choice, systemPrefersDark);
  const target: ResolvedTheme = shown === "dark" ? "light" : "dark";
  return target === resolveTheme("system", systemPrefersDark) ? "system" : target;
}
