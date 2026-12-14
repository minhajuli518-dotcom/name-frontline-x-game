import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';

interface RoomPeer {
  id: string;
  callsign: string;
  team: 'blue' | 'red';
  role: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  socket: WebSocket;
}

const RELAY_TYPES = new Set([
  'fire_event',
  'radar_ping',
  'sam_launch',
  'repair_event',
  'voice_callout',
]);

function attachFrontlineRoom(httpServer: ViteDevServer['httpServer'] | PreviewServer['httpServer']): void {
  if (!httpServer) return;

  const wss = new WebSocketServer({ noServer: true });
  const peers = new Map<string, RoomPeer>();
  let nextSeq = 1;

  const broadcastJson = (payload: unknown, excludeId?: string): void => {
    const raw = JSON.stringify(payload);
    for (const [id, peer] of peers.entries()) {
      if (excludeId && id === excludeId) continue;
      if (peer.socket.readyState === WebSocket.OPEN) {
        peer.socket.send(raw);
      }
    }
  };

  const serializePeers = () =>
    Array.from(peers.values()).map((p) => ({
      id: p.id,
      callsign: p.callsign,
      team: p.team,
      role: p.role,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      hp: p.hp,
    }));

  const pickBalancedTeam = (): 'blue' | 'red' => {
    let blueCount = 0;
    let redCount = 0;
    for (const peer of peers.values()) {
      if (peer.team === 'blue') blueCount++;
      else redCount++;
    }
    return blueCount <= redCount ? 'blue' : 'red';
  };

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reqUrl = req.url ?? '/';
    let pathname = '/';
    try {
      pathname = new URL(reqUrl, 'http://localhost').pathname;
    } catch {
      return;
    }
    if (pathname !== '/ws') {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws: WebSocket) => {
    const seq = nextSeq++;
    const playerId = `op-${seq}-${Math.random().toString(36).slice(2, 6)}`;
    const team = pickBalancedTeam();
    const callsign = `${team === 'blue' ? 'VANGUARD' : 'IRON'}-${String(seq).padStart(2, '0')}`;

    const peer: RoomPeer = {
      id: playerId,
      callsign,
      team,
      role: 'ground',
      x: 0,
      y: 1.7,
      z: team === 'blue' ? -155 : 155,
      yaw: team === 'blue' ? 0 : Math.PI,
      pitch: 0,
      hp: 100,
      socket: ws,
    };

    peers.set(playerId, peer);

    ws.send(
      JSON.stringify({
        type: 'welcome',
        playerId,
        callsign,
        team,
        peers: serializePeers(),
      }),
    );

    broadcastJson(
      {
        type: 'peer_joined',
        peer: {
          id: peer.id,
          callsign: peer.callsign,
          team: peer.team,
          role: peer.role,
          x: peer.x,
          y: peer.y,
          z: peer.z,
          yaw: peer.yaw,
          pitch: peer.pitch,
          hp: peer.hp,
        },
      },
      playerId,
    );

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const msgType = typeof msg.type === 'string' ? msg.type : '';

      if (msgType === 'player_state') {
        peer.role = typeof msg.role === 'string' ? msg.role : peer.role;
        peer.x = typeof msg.x === 'number' ? msg.x : peer.x;
        peer.y = typeof msg.y === 'number' ? msg.y : peer.y;
        peer.z = typeof msg.z === 'number' ? msg.z : peer.z;
        peer.yaw = typeof msg.yaw === 'number' ? msg.yaw : peer.yaw;
        peer.pitch = typeof msg.pitch === 'number' ? msg.pitch : peer.pitch;
        peer.hp = typeof msg.hp === 'number' ? msg.hp : peer.hp;

        broadcastJson(
          {
            type: 'player_state',
            id: peer.id,
            callsign: peer.callsign,
            team: peer.team,
            role: peer.role,
            x: peer.x,
            y: peer.y,
            z: peer.z,
            yaw: peer.yaw,
            pitch: peer.pitch,
            hp: peer.hp,
          },
          playerId,
        );
        return;
      }

      if (RELAY_TYPES.has(msgType)) {
        broadcastJson(
          {
            ...msg,
            senderId: peer.id,
            senderCallsign: peer.callsign,
            senderTeam: peer.team,
          },
          playerId,
        );
      }
    });

    ws.on('close', () => {
      peers.delete(playerId);
      broadcastJson({
        type: 'peer_left',
        id: playerId,
      });
    });

    ws.on('error', () => {
      peers.delete(playerId);
    });
  });
}

function frontlineMultiplayerPlugin(): Plugin {
  return {
    name: 'frontline-multiplayer-ws',
    configureServer(server) {
      attachFrontlineRoom(server.httpServer);
    },
    configurePreviewServer(server) {
      attachFrontlineRoom(server.httpServer);
    },
  };
}

export default defineConfig({
  plugins: [frontlineMultiplayerPlugin()],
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
