import { createTargetApp } from "./target/app";

const port = Number(process.env.PORT ?? "3001");
const app = createTargetApp();

console.log(`Mock target running on http://localhost:${port}`);

export default {
  port,
  fetch: app.fetch,
};
