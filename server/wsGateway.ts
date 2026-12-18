import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  PROTOCOL_VERSION,
  parseAndSanitizeClientMessage,
  type ServerEnvelope,
} from '../src/net/protocol.ts';
import { RoomManager } from './roomManager.ts';
import {
  ConnectionRateGuard,
  DEFAULT_SECURITY_LIMITS,
  ServerConnectionLimiter,
  type SecurityLimitsConfig,
} from './securityGuard.ts';

export interface GatewayHandle {
  roomManager: RoomManager;
  limiter: ServerConnectionLimiter;
  wss: WebSocketServer;
  close: () => void;
}

type TaggedHttpServer = HttpServer & {
  __frontlineGateway?: GatewayHandle;
};

const MAX_SOCKET_BUFFERED_BYTES = 32 * 1024;

function extractClientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? '127.0.0.1';
}

export function attachAuthoritativeGateway(
  httpServer: HttpServer | null | undefined,
  securityConfig: SecurityLimitsConfig = DEFAULT_SECURITY_LIMITS,
): GatewayHandle | null {
  if (!httpServer) return null;

  const tagged = httpServer as TaggedHttpServer;
  // Cleanly tear down any prior gateway instance on Vite config HMR reload
  if (tagged.__frontlineGateway) {
    tagged.__frontlineGateway.close();
    tagged.__frontlineGateway = undefined;
  }

  const roomManager = new RoomManager();
  roomManager.startLoop();

  const limiter = new ServerConnectionLimiter(securityConfig);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
  });

  const sendEnvelope = (ws: WebSocket, msg: ServerEnvelope): void => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        // Ignore transient socket close race
      }
    }
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reqUrl = req.url ?? '/';
    let pathname = '/';
    try {
      pathname = new URL(reqUrl, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      return;
    }

    const ip = extractClientIp(req);
    const acquire = limiter.tryAcquire(ip);
    if (!acquire.ok) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      (ws as WebSocket & { __clientIp?: string }).__clientIp = ip;
      wss.emit('connection', ws, req);
    });
  };

  httpServer.on('upgrade', onUpgrade);

  wss.on('connection', (ws: WebSocket) => {
    const ip = (ws as WebSocket & { __clientIp?: string }).__clientIp ?? '127.0.0.1';
    const rateGuard = new ConnectionRateGuard(securityConfig);
    let released = false;

    let currentRoomId: string | null = null;
    let currentPlayerId: string | null = null;

    const isBackpressured = () => ws.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES;

    const initial = roomManager.assignPlayer({
      currentRoomId: null,
      currentPlayerId: null,
      mode: '5v5',
      role: 'ground',
      deploy: false,
      isBackpressured,
      send: (msg) => sendEnvelope(ws, msg),
    });
    currentRoomId = initial.room.roomId;
    currentPlayerId = initial.session.playerId;

    sendEnvelope(ws, {
      type: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      playerId: initial.session.playerId,
      sessionToken: initial.session.sessionToken,
      resumedSession: false,
      callsign: initial.session.callsign,
      team: initial.session.team,
      role: initial.session.role,
      unitId: initial.session.unitId,
      room: initial.room.getTelemetry(),
    });

    ws.on('message', (rawBuf) => {
      const rawStr = typeof rawBuf === 'string' ? rawBuf : rawBuf.toString('utf8');
      const parsed = parseAndSanitizeClientMessage(rawStr);

      if (!parsed.ok) {
        const strike = rateGuard.recordInvalidPayloadStrike();
        sendEnvelope(ws, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: parsed.reason,
        });
        if (strike.shouldDisconnect) {
          ws.close(1008, 'Repeated invalid protocol messages');
        }
        return;
      }

      const rateCheck = rateGuard.checkMessageAllowed(parsed.isHighFreq);
      if (!rateCheck.allowed) {
        sendEnvelope(ws, {
          type: 'error',
          code: 'RATE_LIMITED',
          message: rateCheck.reason ?? 'Rate limit exceeded',
        });
        if (rateCheck.shouldDisconnect) {
          ws.close(1008, 'Rate limit violation');
        }
        return;
      }

      const msg = parsed.msg;

      switch (msg.type) {
        case 'hello': {
          if (msg.sessionToken) {
            const tokenRoom = roomManager.findRoomByToken(msg.sessionToken);
            if (tokenRoom) {
              if (currentRoomId && currentPlayerId && currentRoomId !== tokenRoom.roomId) {
                roomManager.getRoom(currentRoomId)?.disconnectPlayer(currentPlayerId, true);
              }
              const resumed = tokenRoom.addOrResumePlayer({
                sessionToken: msg.sessionToken,
                role: msg.preferredRole ?? 'ground',
                deploy: false,
                isBackpressured,
                send: (out) => sendEnvelope(ws, out),
              });
              currentRoomId = tokenRoom.roomId;
              currentPlayerId = resumed.session.playerId;
              sendEnvelope(ws, {
                type: 'welcome',
                protocolVersion: PROTOCOL_VERSION,
                playerId: resumed.session.playerId,
                sessionToken: resumed.session.sessionToken,
                resumedSession: resumed.resumed,
                callsign: resumed.session.callsign,
                team: resumed.session.team,
                role: resumed.session.role,
                unitId: resumed.session.unitId,
                room: tokenRoom.getTelemetry(),
              });
              const snap = tokenRoom.buildSnapshotForPlayer(resumed.session.playerId);
              if (snap) {
                resumed.session.lastSentSnapshotTick = tokenRoom.serverTick;
                sendEnvelope(ws, snap);
              }
              return;
            }
          }

          if (msg.preferredMode || msg.roomCode) {
            const assigned = roomManager.assignPlayer({
              currentRoomId,
              currentPlayerId,
              mode: msg.preferredMode ?? '5v5',
              role: msg.preferredRole ?? 'ground',
              roomCode: msg.roomCode,
              deploy: false,
              isBackpressured,
              send: (out) => sendEnvelope(ws, out),
            });
            currentRoomId = assigned.room.roomId;
            currentPlayerId = assigned.session.playerId;
            sendEnvelope(ws, {
              type: 'room_joined',
              playerId: assigned.session.playerId,
              sessionToken: assigned.session.sessionToken,
              callsign: assigned.session.callsign,
              team: assigned.session.team,
              role: assigned.session.role,
              unitId: assigned.session.unitId,
              room: assigned.room.getTelemetry(),
            });
          }
          return;
        }

        case 'join_room': {
          const assigned = roomManager.assignPlayer({
            currentRoomId,
            currentPlayerId,
            mode: msg.mode,
            role: msg.role,
            roomCode: msg.roomCode,
            deploy: msg.deploy,
            isBackpressured,
            send: (out) => sendEnvelope(ws, out),
          });
          currentRoomId = assigned.room.roomId;
          currentPlayerId = assigned.session.playerId;

          sendEnvelope(ws, {
            type: 'room_joined',
            playerId: assigned.session.playerId,
            sessionToken: assigned.session.sessionToken,
            callsign: assigned.session.callsign,
            team: assigned.session.team,
            role: assigned.session.role,
            unitId: assigned.session.unitId,
            room: assigned.room.getTelemetry(),
          });

          const immediateSnap = assigned.room.buildSnapshotForPlayer(
            assigned.session.playerId,
          );
          if (immediateSnap) {
            assigned.session.lastSentSnapshotTick = assigned.room.serverTick;
            sendEnvelope(ws, immediateSnap);
          }
          return;
        }

        case 'input_cmd': {
          if (!currentRoomId || !currentPlayerId) return;
          roomManager.getRoom(currentRoomId)?.handleInputCommand(currentPlayerId, msg);
          return;
        }

        case 'switch_role': {
          if (!currentRoomId || !currentPlayerId) return;
          const room = roomManager.getRoom(currentRoomId);
          if (!room) return;
          room.switchSessionRole(currentPlayerId, msg.role);
          const session = room.getSession(currentPlayerId);
          const snap = room.buildSnapshotForPlayer(currentPlayerId);
          if (snap) {
            if (session) session.lastSentSnapshotTick = room.serverTick;
            sendEnvelope(ws, snap);
          }
          return;
        }

        case 'radar_action': {
          if (!currentRoomId || !currentPlayerId) return;
          const room = roomManager.getRoom(currentRoomId);
          if (!room) return;
          const res = room.handleRadarAction(currentPlayerId, msg);
          sendEnvelope(ws, {
            type: 'action_result',
            action: msg.action,
            ok: res.ok,
            reason: res.reason,
          });
          return;
        }

        case 'armory_action': {
          if (!currentRoomId || !currentPlayerId) return;
          const room = roomManager.getRoom(currentRoomId);
          if (!room) return;
          const res = room.handleArmoryAction(currentPlayerId, msg);
          sendEnvelope(ws, {
            type: 'action_result',
            action: msg.action,
            ok: res.ok,
            reason: res.reason,
          });
          const session = room.getSession(currentPlayerId);
          const snap = room.buildSnapshotForPlayer(currentPlayerId);
          if (snap) {
            if (session) session.lastSentSnapshotTick = room.serverTick;
            sendEnvelope(ws, snap);
          }
          return;
        }

        case 'quick_action': {
          if (!currentRoomId || !currentPlayerId) return;
          roomManager.getRoom(currentRoomId)?.handleQuickAction(currentPlayerId, msg);
          return;
        }

        case 'voice_callout': {
          if (!currentRoomId || !currentPlayerId) return;
          roomManager.getRoom(currentRoomId)?.handleVoiceCallout(currentPlayerId, msg.text);
          return;
        }

        case 'ping_rtt': {
          const room = currentRoomId ? roomManager.getRoom(currentRoomId) : null;
          if (room && currentPlayerId) {
            room.recordClientAckTick(currentPlayerId, msg.ackTick);
          }
          sendEnvelope(ws, {
            type: 'pong_rtt',
            clientTime: msg.clientTime,
            serverTick: room?.serverTick ?? 0,
          });
          return;
        }
      }
    });

    const handleDisconnect = () => {
      if (released) return;
      released = true;
      limiter.release(ip);
      if (currentRoomId && currentPlayerId) {
        roomManager.getRoom(currentRoomId)?.disconnectPlayer(currentPlayerId, false);
      }
    };

    ws.on('close', handleDisconnect);
    ws.on('error', handleDisconnect);
  });

  const handle: GatewayHandle = {
    roomManager,
    limiter,
    wss,
    close: () => {
      httpServer.off('upgrade', onUpgrade);
      roomManager.stopLoop();
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
    },
  };

  tagged.__frontlineGateway = handle;
  return handle;
}
