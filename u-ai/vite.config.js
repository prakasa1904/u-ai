import {defineConfig, loadEnv} from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.VITE_U_AI_API_TARGET || "http://localhost:23000";

  return {
    plugins: [react()],
    server: {
      host: "0.0.0.0",
      port: Number(env.VITE_PORT || 5173),
      allowedHosts: ["u-ai.local", "localhost", "127.0.0.1"],
      proxy: {
        "/ui": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/api/v1": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/admin": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
