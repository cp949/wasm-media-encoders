import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: { target: "chrome75", cssTarget: "chrome75" },
  worker: { format: "iife" },
});
