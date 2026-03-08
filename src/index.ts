import { createProxyApp } from "./proxy/app";

const port = Number(process.env.PORT ?? "3000");
const targetBaseUrl =
  process.env.TARGET_BASE_URL ?? "https://sales.starliteindonesia.com/api/sales-kit";
const app = createProxyApp({ targetBaseUrl });

console.log(`Proxy backend running on http://localhost:${port}`);
console.log(`Target backend: ${targetBaseUrl}`);

export default {
  port,
  fetch: app.fetch,
};
