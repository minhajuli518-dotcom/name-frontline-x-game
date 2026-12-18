import { createServer } from 'node:http';
import { SERVER_TICK_HZ } from '../src/net/protocol.ts';
import { attachAuthoritativeGateway } from './wsGateway.ts';

const port = Number(process.env.PORT ?? 8787);

const httpServer = createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'frontline-x-authoritative-server',
        tickRateHz: SERVER_TICK_HZ,
        activeRooms: gateway?.roomManager.getRoomCount() ?? 0,
        connections: gateway?.limiter.getTotalConnections() ?? 0,
      }),
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Frontline X Authoritative Multiplayer Server (/ws)\n');
});

const gateway = attachAuthoritativeGateway(httpServer);

httpServer.listen(port, '0.0.0.0', () => {
  console.log(
    `[Frontline X] Authoritative ${SERVER_TICK_HZ}Hz Server listening on ws://0.0.0.0:${port}/ws`,
  );
});
