export const themeChoices = ["system", "light", "dark"] as const;
export type ThemeChoice = (typeof themeChoices)[number];
export type ResolvedTheme = "light" | "dark";

/**
 * The theme the page shows: an explicit choice wins, otherwise the device setting.
 * The script at the top of index.html applies the same rule before the first paint.
 */
export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): ResolvedTheme {
  if (choice === "system") return systemPrefersDark ? "dark" : "light";
  return choice;
}

/**
 * What a click on the header button stores: the opposite of the theme shown now. When that opposite is
 * what the device setting already gives, the button returns to "system" so it never pins the theme
 * by accident. Only a click decides this; a device change never rewrites a saved choice.
 */
export function toggledChoice(choice: ThemeChoice, systemPrefersDark: boolean): ThemeChoice {
  const shown = resolveTheme(choice, systemPrefersDark);
  const target: ResolvedTheme = shown === "dark" ? "light" : "dark";
  return target === resolveTheme("system", systemPrefersDark) ? "system" : target;
}
