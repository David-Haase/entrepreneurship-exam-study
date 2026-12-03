/** The app under test: `E2E_BASE_URL` when set, otherwise the server Playwright builds and starts (playwright.config.ts). */
export const ownServerPort = 4175;
export const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${String(ownServerPort)}`;
