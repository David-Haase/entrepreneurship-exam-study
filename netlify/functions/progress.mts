import { createLambdaTransport } from "../../src/server/progress/lambda-transport.ts";
import { createProgressProxy } from "../../src/server/progress/proxy.ts";

export default createProgressProxy(createLambdaTransport());

// Netlify reads this literal statically.
export const config = { path: "/api/progress" };
