import type { Server as HttpServer } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import { attachAuthoritativeGateway } from './server/wsGateway.ts';

function frontlineAuthoritativePlugin(): Plugin {
  return {
    name: 'frontline-authoritative-multiplayer',
    configureServer(server) {
      attachAuthoritativeGateway(server.httpServer as HttpServer | null);
    },
    configurePreviewServer(server) {
      attachAuthoritativeGateway(server.httpServer as HttpServer | null);
    },
  };
}

export default defineConfig({
  plugins: [frontlineAuthoritativePlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
  },
});
