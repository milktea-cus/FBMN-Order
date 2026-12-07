import { startApi } from "./bootstrap";

startApi(process.env).catch(() => {
  console.error("API configuration/startup failed");
  process.exitCode = 1;
});
