import {
  SERVER_TICK_HZ,
  sanitizeRoomCode,
  type ServerEnvelope,
} from '../src/net/protocol.ts';
import type { BattleMode, RoleType } from '../src/types.ts';
import { AuthoritativeRoom, type PlayerSession } from './authoritativeRoom.ts';

const IDLE_ROOM_TTL_MS = 180_000;

export class RoomManager {
  private readonly rooms = new Map<string, AuthoritativeRoom>();
  private publicSeqByMode: Record<BattleMode, number> = {
    '5v5': 1,
    '20v20': 1,
    '50v50': 1,
  };
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  startLoop(): void {
    if (this.tickTimer) return;
    const intervalMs = Math.round(1000 / SERVER_TICK_HZ);
    this.tickTimer = setInterval(() => {
      this.stepAll(1 / SERVER_TICK_HZ, Date.now());
    }, intervalMs);
  }

  stopLoop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  stepAll(dt = 1 / SERVER_TICK_HZ, nowMs = Date.now()): void {
    for (const [roomId, room] of Array.from(this.rooms.entries())) {
      if (room.getActiveHumanCount() > 0 || room.started) {
        room.step(dt, nowMs);
      }
      // Clean up idle rooms with no active or grace-held player sessions
      if (
        room.getReservedSlotCount() === 0 &&
        nowMs - room.lastActivityMs > IDLE_ROOM_TTL_MS
      ) {
        this.rooms.delete(roomId);
      }
    }
  }

  findRoomByToken(sessionToken: string): AuthoritativeRoom | null {
    for (const room of this.rooms.values()) {
      if (room.hasToken(sessionToken)) {
        return room;
      }
    }
    return null;
  }

  getRoom(roomId: string): AuthoritativeRoom | null {
    return this.rooms.get(roomId) ?? null;
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  private getOrCreateTargetRoom(mode: BattleMode, rawRoomCode?: string): AuthoritativeRoom {
    const customCode = sanitizeRoomCode(rawRoomCode);
    if (customCode && customCode !== 'AUTO') {
      const roomId = `SQD-${customCode}`;
      let room = this.rooms.get(roomId);
      if (!room) {
        room = new AuthoritativeRoom({
          roomId,
          roomCode: customCode,
          mode,
          isCustomRoom: true,
        });
        this.rooms.set(roomId, room);
      } else if (room.getActiveHumanCount() === 0 && room.mode !== mode) {
        room.resetWorld(mode);
      }
      return room;
    }

    // Public matchmaking pool for requested mode
    for (const room of this.rooms.values()) {
      if (!room.isCustomRoom && room.mode === mode && !room.isFull() && !room.ended) {
        return room;
      }
    }

    const seq = this.publicSeqByMode[mode]++;
    const roomId = `PUB-${mode.toUpperCase()}-${seq}`;
    const room = new AuthoritativeRoom({
      roomId,
      roomCode: 'AUTO',
      mode,
      isCustomRoom: false,
    });
    this.rooms.set(roomId, room);
    return room;
  }

  assignPlayer(params: {
    currentRoomId: string | null;
    currentPlayerId: string | null;
    sessionToken?: string;
    mode: BattleMode;
    role: RoleType;
    roomCode?: string;
    deploy: boolean;
    isBackpressured?: () => boolean;
    send: (msg: ServerEnvelope) => void;
  }): { room: AuthoritativeRoom; session: PlayerSession; resumed: boolean } {
    // 1. Check session token resume first (if no explicit room switch is requested)
    if (params.sessionToken && !params.currentRoomId) {
      const tokenRoom = this.findRoomByToken(params.sessionToken);
      if (tokenRoom) {
        const { session, resumed } = tokenRoom.addOrResumePlayer({
          sessionToken: params.sessionToken,
          role: params.role,
          deploy: params.deploy,
          isBackpressured: params.isBackpressured,
          send: params.send,
        });
        return { room: tokenRoom, session, resumed };
      }
    }

    const desiredRoom = this.getOrCreateTargetRoom(params.mode, params.roomCode);

    // 2. Already in the target room -> update role / deployment state in place
    if (
      params.currentRoomId === desiredRoom.roomId &&
      params.currentPlayerId
    ) {
      const existing = desiredRoom.getSession(params.currentPlayerId);
      if (existing) {
        existing.lastClientAckTick = desiredRoom.serverTick;
        existing.lastSentSnapshotTick = desiredRoom.serverTick;
        if (params.deploy) {
          desiredRoom.deploySession(existing.playerId, params.role);
        } else if (existing.role !== params.role) {
          desiredRoom.switchSessionRole(existing.playerId, params.role);
        }
        return { room: desiredRoom, session: existing, resumed: true };
      }
    }

    // 3. Moving from a previous room (e.g. changing 5v5 -> 50v50 or entering custom squad code)
    if (params.currentRoomId && params.currentPlayerId) {
      const prevRoom = this.rooms.get(params.currentRoomId);
      if (prevRoom && prevRoom.roomId !== desiredRoom.roomId) {
        prevRoom.disconnectPlayer(params.currentPlayerId, true);
      }
    }

    const { session, resumed } = desiredRoom.addOrResumePlayer({
      role: params.role,
      deploy: params.deploy,
      isBackpressured: params.isBackpressured,
      send: params.send,
    });
    return { room: desiredRoom, session, resumed };
  }
}
