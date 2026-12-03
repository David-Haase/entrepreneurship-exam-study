/**
 * The app under test: `E2E_BASE_URL` when set, otherwise the server Playwright builds and starts (playwright.config.ts)
 * on `E2E_PORT`, so checkouts running the suite side by side each use their own port.
 */
export const ownServerPort = Number(process.env.E2E_PORT ?? 4175);
export const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${String(ownServerPort)}`;
