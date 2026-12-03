import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const frontendDirectory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => ({
  root: frontendDirectory,
  base: "/",
  ...(mode === "test"
    ? {
        define: {
          "import.meta.env.VITE_API_BASE_URL": JSON.stringify(
            "http://127.0.0.1:8000",
          ),
        },
      }
    : {}),
}));
