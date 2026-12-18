import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  RECONNECT_GRACE_MS,
  parseAndSanitizeClientMessage,
  type ServerEnvelope,
} from '../../src/net/protocol.ts';
import { AuthoritativeRoom } from '../authoritativeRoom.ts';
import { RoomManager } from '../roomManager.ts';
import {
  ConnectionRateGuard,
  ServerConnectionLimiter,
} from '../securityGuard.ts';
import { attachAuthoritativeGateway } from '../wsGateway.ts';

test('Protocol rejects client-trusted player_state and clamps abusive input values', () => {
  const spoofAttempt = parseAndSanitizeClientMessage(
    JSON.stringify({
      type: 'player_state',
      x: 999,
      y: 0,
      z: 999,
      hp: 99999,
    }),
  );
  assert.equal(spoofAttempt.ok, false);

  const nanAttempt = parseAndSanitizeClientMessage(
    JSON.stringify({
      type: 'input_cmd',
      seq: 'bad',
    }),
  );
  assert.equal(nanAttempt.ok, false);

  const spinBotInput = parseAndSanitizeClientMessage(
    JSON.stringify({
      type: 'input_cmd',
      seq: 12,
      dt: 99,
      moveX: 50,
      moveY: -50,
      aimDeltaYaw: 1000,
      aimDeltaPitch: -1000,
      firingPrimary: true,
      groundWeapon: 'rifle',
    }),
  );
  assert.equal(spinBotInput.ok, true);
  if (spinBotInput.ok && spinBotInput.msg.type === 'input_cmd') {
    assert.equal(spinBotInput.msg.dt, 0.08);
    assert.equal(spinBotInput.msg.moveX, 1);
    assert.equal(spinBotInput.msg.moveY, -1);
    assert.equal(spinBotInput.msg.aimDeltaYaw, 0.85);
    assert.equal(spinBotInput.msg.aimDeltaPitch, -0.65);
  }
});

test('Security guards enforce per-IP connection caps and rate-limit strikes', () => {
  const limiter = new ServerConnectionLimiter({
    maxConnectionsPerIp: 2,
    maxTotalConnections: 5,
    highFreqRatePerSec: 10,
    highFreqBurst: 10,
    tacticalRatePerSec: 2,
    tacticalBurst: 3,
    maxPolicyStrikes: 3,
  });

  assert.equal(limiter.tryAcquire('10.0.0.1').ok, true);
  assert.equal(limiter.tryAcquire('10.0.0.1').ok, true);
  assert.equal(limiter.tryAcquire('10.0.0.1').ok, false);
  limiter.release('10.0.0.1');
  assert.equal(limiter.tryAcquire('10.0.0.1').ok, true);

  const rateGuard = new ConnectionRateGuard(
    {
      maxConnectionsPerIp: 2,
      maxTotalConnections: 5,
      highFreqRatePerSec: 10,
      highFreqBurst: 10,
      tacticalRatePerSec: 1,
      tacticalBurst: 2,
      maxPolicyStrikes: 3,
    },
    1000,
  );

  assert.equal(rateGuard.checkMessageAllowed(false, 1000).allowed, true);
  assert.equal(rateGuard.checkMessageAllowed(false, 1000).allowed, true);
  const b1 = rateGuard.checkMessageAllowed(false, 1000);
  assert.equal(b1.allowed, false);
  assert.equal(b1.shouldDisconnect, false);

  rateGuard.checkMessageAllowed(false, 1000);
  const b3 = rateGuard.checkMessageAllowed(false, 1000);
  assert.equal(b3.allowed, false);
  assert.equal(b3.shouldDisconnect, true);
});

test('50v50 room spawns 100 units, balances human slot claims, and recovers disconnected sessions', () => {
  const manager = new RoomManager();
  const sentP1: ServerEnvelope[] = [];
  const sentP2: ServerEnvelope[] = [];

  const p1 = manager.assignPlayer({
    currentRoomId: null,
    currentPlayerId: null,
    mode: '50v50',
    role: 'ground',
    roomCode: 'WAR100',
    deploy: true,
    send: (m) => sentP1.push(m),
  });

  const p2 = manager.assignPlayer({
    currentRoomId: null,
    currentPlayerId: null,
    mode: '50v50',
    role: 'jet',
    roomCode: 'WAR100',
    deploy: true,
    send: (m) => sentP2.push(m),
  });

  assert.equal(p1.room.roomId, 'SQD-WAR100');
  assert.equal(p2.room.roomId, 'SQD-WAR100');
  assert.notEqual(p1.session.team, p2.session.team);
  // 100 total units maintained via AI backfill slot claiming
  assert.equal(p1.room.units.length, 100);
  assert.equal(p1.room.getTelemetry().aiUnits, 98);
  assert.equal(p1.room.getTelemetry().humanPlayers, 2);

  // Award credits & disconnect P1, then resume with sessionToken
  p1.session.resources.credits = 990;
  const savedToken = p1.session.sessionToken;
  const savedId = p1.session.playerId;

  p1.room.disconnectPlayer(savedId, false, 10_000);
  assert.equal(p1.room.getActiveHumanCount(), 1);

  const resumed = manager.assignPlayer({
    currentRoomId: null,
    currentPlayerId: null,
    sessionToken: savedToken,
    mode: '50v50',
    role: 'ground',
    deploy: true,
    send: (m) => sentP1.push(m),
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.session.playerId, savedId);
  assert.equal(resumed.session.resources.credits, 990);

  // Expire after 90-second grace window -> unit returns to AI backfill
  p1.room.disconnectPlayer(savedId, false, 20_000);
  p1.room.step(0.05, 20_000 + RECONNECT_GRACE_MS + 500);
  assert.equal(p1.room.hasToken(savedToken), false);
  assert.equal(p1.room.getTelemetry().aiUnits, 99);
});

test('Anti-speed-hack movement time budget blocks packet flooding speed exploits', () => {
  const room = new AuthoritativeRoom({
    roomId: 'TEST-SPEED',
    roomCode: 'SPEED',
    mode: '5v5',
    isCustomRoom: true,
  });

  const { session } = room.addOrResumePlayer({
    role: 'ground',
    deploy: true,
    send: () => {},
  });

  const unit = room.getUnitById(session.unitId)!;
  const startZ = unit.z;

  // Attacker floods 50 packets in a single 50ms tick claiming dt=0.08 each (4.0s fake movement!)
  for (let seq = 1; seq <= 50; seq++) {
    room.handleInputCommand(session.playerId, {
      type: 'input_cmd',
      seq,
      dt: 0.08,
      moveX: 0,
      moveY: 1,
      aimDeltaYaw: 0,
      aimDeltaPitch: 0,
      firingPrimary: false,
      firingSecondary: false,
      repairPressed: false,
      breachPressed: false,
      flarePressed: false,
      sprint: true,
      groundWeapon: 'rifle',
    });
  }

  const distanceMoved = Math.abs(unit.z - startZ);
  // Max sprint speed is 19.5 m/s * initial 0.10s budget = ~1.95m (vs 78m if unthrottled!)
  assert.ok(
    distanceMoved < 2.5,
    `Expected anti-speed-hack budget to cap distance < 2.5m, got ${distanceMoved}`,
  );
});

test('Server-enforced Radar Fog-of-War strips deep enemy units when sector radar is offline and restores on Recon Drone', () => {
  const room = new AuthoritativeRoom({
    roomId: 'TEST-FOG',
    roomCode: 'FOG',
    mode: '5v5',
    isCustomRoom: true,
  });

  const { session: blueRadarCmdr } = room.addOrResumePlayer({
    role: 'radar',
    deploy: true,
    send: () => {},
  });
  assert.equal(blueRadarCmdr.team, 'blue');

  // Position a Red Fighter Jet deep in Sector Alpha (x = -120, z = 180) and move friendly scouts back
  for (const u of room.units) {
    if (u.team === 'blue' && u.role !== 'radar') {
      u.x = 115;
      u.z = -180;
      u.sector = 'charlie';
    }
  }
  const redJet = room.units.find((u) => u.team === 'red' && u.role === 'jet')!;
  redJet.x = -120;
  redJet.z = 180;
  redJet.sector = 'alpha';
  redJet.alive = true;

  // 1. With Blue Alpha Radar ONLINE, Red Jet is replicated in snapshot
  const snapOnline = room.buildSnapshotForPlayer(blueRadarCmdr.playerId)!;
  assert.equal(
    snapOnline.units.some((u) => u.id === redJet.id),
    true,
  );

  // 2. Cripple Blue Alpha Radar OFFLINE -> Red Jet is stripped from wire snapshot!
  const blueAlphaRadar = room.radars.find(
    (r) => r.team === 'blue' && r.sector === 'alpha',
  )!;
  blueAlphaRadar.hp = 100;
  blueAlphaRadar.online = false;

  const snapBlinded = room.buildSnapshotForPlayer(blueRadarCmdr.playerId)!;
  assert.equal(
    snapBlinded.units.some((u) => u.id === redJet.id),
    false,
    'Deep enemy aircraft must not be replicated when sector radar is offline',
  );

  // 3. Deploy Recon Drone in Sector Alpha -> Red Jet visibility restored on the wire!
  const reconRes = room.handleRadarAction(blueRadarCmdr.playerId, {
    type: 'radar_action',
    action: 'recon_drone',
    sector: 'alpha',
  });
  assert.equal(reconRes.ok, true);

  const snapRecon = room.buildSnapshotForPlayer(blueRadarCmdr.playerId)!;
  assert.equal(
    snapRecon.units.some((u) => u.id === redJet.id),
    true,
    'Recon Drone sweep must restore sector enemy replication',
  );
});

test('Proximity voice (35m) delivers clearly while distant offline-radar radio turns to static', () => {
  const room = new AuthoritativeRoom({
    roomId: 'TEST-VOICE',
    roomCode: 'VOICE',
    mode: '5v5',
    isCustomRoom: true,
  });

  const p1 = room.addOrResumePlayer({ role: 'ground', deploy: true, send: () => {} }).session;
  // Force second player so we have another team, and third player on Blue team
  room.addOrResumePlayer({ role: 'ground', deploy: true, send: () => {} });
  const p3 = room.addOrResumePlayer({ role: 'tank', deploy: true, send: () => {} }).session;
  assert.equal(p1.team, 'blue');
  assert.equal(p3.team, 'blue');

  const u1 = room.getUnitById(p1.unitId)!;
  const u3 = room.getUnitById(p3.unitId)!;

  // Knock Blue Bravo Radar offline
  const bravoRadar = room.radars.find((r) => r.team === 'blue' && r.sector === 'bravo')!;
  bravoRadar.online = false;
  bravoRadar.hp = 0;

  // Case A: Within 35m proximity -> clear 'proximity' delivery even with radar offline
  u1.x = 0;
  u1.z = -60;
  u3.x = 10;
  u3.z = -60;
  p3.pendingEvents = [];
  room.handleVoiceCallout(p1.playerId, 'Enemy tank on Bravo!');
  const proxEvent = p3.pendingEvents.find((e) => e.kind === 'comms');
  assert.ok(proxEvent && proxEvent.kind === 'comms');
  assert.equal(proxEvent.msg.kind, 'proximity');
  assert.equal(proxEvent.msg.text, 'Enemy tank on Bravo!');

  // Case B: 110m apart (>35m) in offline radar sector -> server scrubs text into [STATIC]
  u1.x = -100;
  u1.z = -60;
  u3.x = 10;
  u3.z = -60;
  p3.pendingEvents = [];
  room.handleVoiceCallout(p1.playerId, 'Secret long range intel');
  const jammedEvent = p3.pendingEvents.find((e) => e.kind === 'comms');
  assert.ok(jammedEvent && jammedEvent.kind === 'comms');
  assert.equal(jammedEvent.msg.kind, 'jammed');
  assert.ok(jammedEvent.msg.text.includes('STATIC'));
});

test('End-to-end WebSocket gateway pairs two live clients into an authoritative match room', async () => {
  const httpServer = createServer();
  const gateway = attachAuthoritativeGateway(httpServer)!;

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = httpServer.address() as AddressInfo;
  const url = `ws://127.0.0.1:${port}/ws`;

  const connectAndJoin = (role: 'ground' | 'radar'): Promise<ServerEnvelope[]> =>
    new Promise((resolve, reject) => {
      const received: ServerEnvelope[] = [];
      const ws = new WebSocket(url);
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'join_room',
            mode: '20v20',
            role,
            roomCode: 'E2E20',
            deploy: true,
          }),
        );
        ws.send(JSON.stringify({ type: 'ping_rtt', clientTime: 1234 }));
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as ServerEnvelope;
        received.push(msg);
        const hasJoined = received.some((m) => m.type === 'room_joined');
        const hasSnap = received.some((m) => m.type === 'world_snapshot');
        const hasPong = received.some((m) => m.type === 'pong_rtt');
        if (hasJoined && hasSnap && hasPong) {
          ws.close();
          resolve(received);
        }
      });
    });

  try {
    const [msgs1, msgs2] = await Promise.all([
      connectAndJoin('ground'),
      connectAndJoin('radar'),
    ]);

    const snap1 = msgs1.find((m) => m.type === 'world_snapshot');
    const snap2 = msgs2.find((m) => m.type === 'world_snapshot');
    assert.ok(snap1 && snap1.type === 'world_snapshot');
    assert.ok(snap2 && snap2.type === 'world_snapshot');
    assert.equal(snap1.room.roomId, 'SQD-E2E20');
    assert.equal(snap1.match.mode, '20v20');
    assert.equal(snap1.match.started, true);
  } finally {
    gateway.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test('Windowed ackTick snapshot flow control prevents buffer bloat on slow clients without dropping events', () => {
  const room = new AuthoritativeRoom({
    roomId: 'TEST-FLOW',
    roomCode: 'FLOW',
    mode: '50v50',
    isCustomRoom: true,
  });

  const snapshots: ServerEnvelope[] = [];
  const { session } = room.addOrResumePlayer({
    role: 'ground',
    deploy: true,
    send: (msg) => snapshots.push(msg),
  });
  snapshots.length = 0;

  // Step 8 server ticks (400ms) while client does NOT send any ackTick updates
  for (let i = 0; i < 8; i++) {
    room.step(0.05, 50_000 + i * 50);
  }

  // Only 2 snapshots were allowed in flight instead of all 8
  assert.equal(snapshots.length, 2);

  // Queue a voice callout while congested -> preserved until client acknowledges
  room.handleVoiceCallout(session.playerId, 'Buffered callout intact!');
  room.step(0.05, 50_450);
  assert.equal(snapshots.length, 2);

  // Client acknowledges latest received tick -> next step immediately flushes snapshot + buffered event
  const lastSnap = snapshots[snapshots.length - 1];
  assert.equal(lastSnap.type, 'world_snapshot');
  room.recordClientAckTick(session.playerId, lastSnap.serverTick);
  room.step(0.05, 50_500);
  assert.equal(snapshots.length, 3);
  const flushed = snapshots[2];
  assert.equal(flushed.type, 'world_snapshot');
  assert.equal(
    flushed.events.some(
      (e) => e.kind === 'comms' && e.msg.text === 'Buffered callout intact!',
    ),
    true,
  );
});
