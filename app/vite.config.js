import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: {
    host: true,
    // Im Browser (npm run dev) rechnet BRouter über den Server. Dessen
    // geo-gateway erlaubt nur die eigene Origin, darum über diesen Proxy.
    proxy: {
      "/dev-geo": {
        target: "https://andromeda-explorer.com",
        changeOrigin: true,
        rewrite: p => p.replace(/^\/dev-geo/, ""),
      },
    },
    // gemeinsame Skripte der Website (../www/scripts) einbinden dürfen
    fs: { allow: [".."] },
  },
  build: {
    outDir: "dist",
    target: "es2020",
    chunkSizeWarningLimit: 2500,
  },
});
