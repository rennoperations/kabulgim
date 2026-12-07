import { WebSocket } from 'ws';
import { GameEngine } from '../src/game/GameEngine.ts';
import type { EngineEvent, GameSpeed } from '../src/game/types.ts';
import type {
  ClientMessage,
  OnlinePlayerAction,
  RoomLobbyState,
  ServerMessage
} from '../src/net/protocol.ts';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface RoomMember {
  id: string;
  name: string;
  ws: WebSocket;
  score: number;
  wins: number;
}

interface RoomRecord {
  code: string;
  hostId: string;
  maxPlayers: 2 | 3 | 4;
  speed: GameSpeed;
  inGame: boolean;
  nextSeatSeq: number;
  members: RoomMember[];
  engine: GameEngine;
}

export interface RoomManagerOptions {
  instantTimers?: boolean;
}

/**
 * Authoritative human-only multiplayer room manager.
 * Bots are never injected into online rooms, and every GameState/EngineEvent frame
 * is projected per connected WebSocket viewer so hidden cards cannot leak.
 */
export class RoomManager {
  private rooms = new Map<string, RoomRecord>();
  private sockets = new Map<WebSocket, { roomCode: string; playerId: string }>();
  private readonly instantTimers: boolean;

  constructor(options: RoomManagerOptions = {}) {
    this.instantTimers = Boolean(options.instantTimers);
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  handleMessage(ws: WebSocket, raw: string): void {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      this.send(ws, { type: 'error', code: 'bad_payload' });
      return;
    }

    switch (msg.type) {
      case 'create_room':
        this.createRoom(ws, msg.playerName, msg.maxPlayers, msg.speed);
        break;
      case 'join_room':
        this.joinRoom(ws, msg.roomCode, msg.playerName);
        break;
      case 'update_room':
        this.updateRoom(ws, msg.speed, msg.maxPlayers);
        break;
      case 'start_match':
        this.startMatch(ws);
        break;
      case 'leave_room':
        this.handleDisconnect(ws);
        break;
      case 'game_action':
        this.handleGameAction(ws, msg.action);
        break;
      default:
        this.send(ws, { type: 'error', code: 'bad_payload' });
        break;
    }
  }

  handleDisconnect(ws: WebSocket): void {
    const link = this.sockets.get(ws);
    if (!link) return;
    this.sockets.delete(ws);

    const room = this.rooms.get(link.roomCode);
    if (!room) return;

    const idx = room.members.findIndex((m) => m.id === link.playerId);
    if (idx === -1) return;
    const removed = room.members[idx]!;
    room.members.splice(idx, 1);

    if (room.members.length === 0) {
      room.engine.returnToTitle();
      this.rooms.delete(room.code);
      return;
    }

    if (room.hostId === removed.id) {
      room.hostId = room.members[0]!.id;
    }

    if (room.inGame) {
      room.inGame = false;
      room.engine.returnToTitle();
      this.broadcastLobby(room, 'online.notice_match_stopped', { name: removed.name });
      return;
    }

    this.broadcastLobby(room, 'online.notice_left', { name: removed.name });
  }

  private sanitizeName(raw: string): string {
    const cleaned = (raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 14);
    return cleaned || 'Pemain';
  }

  private generateUniqueCode(): string {
    for (let attempt = 0; attempt < 32; attempt++) {
      let code = '';
      for (let i = 0; i < 5; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return `K${Date.now().toString(36).toUpperCase().slice(-4)}`;
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private buildLobbyState(room: RoomRecord): RoomLobbyState {
    return {
      code: room.code,
      hostId: room.hostId,
      maxPlayers: room.maxPlayers,
      speed: room.speed,
      inGame: room.inGame,
      roundNumber: room.engine.getState().roundNumber,
      members: room.members.map((m) => ({
        id: m.id,
        name: m.name,
        isHost: m.id === room.hostId,
        score: m.score,
        wins: m.wins
      }))
    };
  }

  private broadcastLobby(
    room: RoomRecord,
    noticeKey?: string,
    noticeParams?: Record<string, string | number>
  ): void {
    const lobby = this.buildLobbyState(room);
    for (const member of room.members) {
      this.send(member.ws, {
        type: 'lobby_update',
        lobby,
        noticeKey,
        noticeParams
      });
    }
  }

  private syncMemberScores(room: RoomRecord): void {
    const st = room.engine.getState();
    for (const member of room.members) {
      const player = st.players.find((p) => p.id === member.id);
      if (player) {
        member.score = player.score;
        member.wins = player.wins;
      }
    }
  }

  private broadcastGameState(room: RoomRecord): void {
    for (const member of room.members) {
      this.send(member.ws, {
        type: 'game_state',
        state: room.engine.getStateForViewer(member.id)
      });
    }
  }

  private broadcastGameEvent(room: RoomRecord, event: EngineEvent): void {
    for (const member of room.members) {
      if (event.type === 'stat_record' && event.stat.playerId !== member.id) {
        continue;
      }
      this.send(member.ws, {
        type: 'game_event',
        event: room.engine.projectEventForViewer(event, member.id)
      });
    }
  }

  private createRoom(
    ws: WebSocket,
    playerName: string,
    maxPlayers: 2 | 3 | 4,
    speed: GameSpeed
  ): void {
    if (this.sockets.has(ws)) {
      this.handleDisconnect(ws);
    }

    const code = this.generateUniqueCode();
    const safeMax: 2 | 3 | 4 = maxPlayers === 2 || maxPlayers === 3 || maxPlayers === 4 ? maxPlayers : 4;
    const safeSpeed: GameSpeed = speed === 'fast' ? 'fast' : 'normal';
    const hostId = 'p1';
    const hostMember: RoomMember = {
      id: hostId,
      name: this.sanitizeName(playerName),
      ws,
      score: 0,
      wins: 0
    };

    const room: RoomRecord = {
      code,
      hostId,
      maxPlayers: safeMax,
      speed: safeSpeed,
      inGame: false,
      nextSeatSeq: 2,
      members: [hostMember],
      engine: null as unknown as GameEngine
    };

    room.engine = new GameEngine({
      instantTimers: this.instantTimers,
      onlineMode: true,
      onStateChange: () => {
        if (!room.inGame) return;
        this.syncMemberScores(room);
        this.broadcastGameState(room);
      },
      onEvent: (ev) => {
        if (!room.inGame) return;
        this.broadcastGameEvent(room, ev);
      }
    });

    this.rooms.set(code, room);
    this.sockets.set(ws, { roomCode: code, playerId: hostId });
    this.send(ws, {
      type: 'room_joined',
      playerId: hostId,
      lobby: this.buildLobbyState(room)
    });
  }

  private joinRoom(ws: WebSocket, rawCode: string, playerName: string): void {
    if (this.sockets.has(ws)) {
      this.handleDisconnect(ws);
    }

    const code = (rawCode ?? '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      this.send(ws, { type: 'error', code: 'room_not_found' });
      return;
    }
    if (room.inGame) {
      this.send(ws, { type: 'error', code: 'match_in_progress' });
      return;
    }
    if (room.members.length >= room.maxPlayers) {
      this.send(ws, { type: 'error', code: 'room_full' });
      return;
    }

    const playerId = `p${room.nextSeatSeq++}`;
    const member: RoomMember = {
      id: playerId,
      name: this.sanitizeName(playerName),
      ws,
      score: 0,
      wins: 0
    };
    room.members.push(member);
    this.sockets.set(ws, { roomCode: code, playerId });

    this.send(ws, {
      type: 'room_joined',
      playerId,
      lobby: this.buildLobbyState(room)
    });
    this.broadcastLobby(room, 'online.notice_joined', { name: member.name });
  }

  private updateRoom(ws: WebSocket, speed?: GameSpeed, maxPlayers?: 2 | 3 | 4): void {
    const link = this.sockets.get(ws);
    if (!link) return;
    const room = this.rooms.get(link.roomCode);
    if (!room || room.inGame || room.hostId !== link.playerId) return;

    if (speed === 'fast' || speed === 'normal') {
      room.speed = speed;
    }
    if (maxPlayers === 2 || maxPlayers === 3 || maxPlayers === 4) {
      if (maxPlayers < room.members.length) {
        this.send(ws, { type: 'error', code: 'room_too_small' });
        return;
      }
      room.maxPlayers = maxPlayers;
    }

    this.broadcastLobby(room);
  }

  private startMatch(ws: WebSocket): void {
    const link = this.sockets.get(ws);
    if (!link) return;
    const room = this.rooms.get(link.roomCode);
    if (!room || room.inGame || room.hostId !== link.playerId) return;

    // Online rooms strictly disallow bots: at least 2 real human players required.
    if (room.members.length < 2) {
      this.send(ws, { type: 'error', code: 'need_two_players' });
      return;
    }

    room.inGame = true;
    for (const member of room.members) {
      member.score = 0;
      member.wins = 0;
    }
    this.broadcastLobby(room);
    room.engine.startOnlineMatch(
      room.members.map((m) => ({ id: m.id, name: m.name })),
      room.speed
    );
  }

  private handleGameAction(ws: WebSocket, action: OnlinePlayerAction): void {
    const link = this.sockets.get(ws);
    if (!link) return;
    const room = this.rooms.get(link.roomCode);
    if (!room || !room.inGame) return;

    const actorId = link.playerId;

    switch (action.kind) {
      case 'pick_initial_peek':
        room.engine.pickInitialPeekCard(action.slotIndex, actorId);
        break;
      case 'ready_peek':
        room.engine.finishInitialPeek(actorId);
        break;
      case 'draw_deck':
        room.engine.humanDrawFromDeck(actorId);
        break;
      case 'call_kabul':
        room.engine.humanCallKabul(actorId);
        break;
      case 'swap_slot':
        room.engine.humanSwapDrawnWithSlot(action.slotIndex, actorId);
        break;
      case 'discard_drawn':
        room.engine.humanDiscardDrawn(actorId);
        break;
      case 'skill_select':
        room.engine.humanSelectCardForSkill(action.ownerId, action.slotIndex, actorId);
        break;
      case 'close_skill_peek':
        room.engine.humanCloseSkillPeek(actorId);
        break;
      case 'queen_decide':
        room.engine.humanChooseQueenSwap(action.shouldSwap, actorId);
        break;
      case 'slam':
        room.engine.attemptSlam(actorId, action.slotIndex);
        break;
      case 'skip_slam':
        room.engine.skipSlamWindow(actorId);
        break;
      case 'shuffle_click':
        room.engine.performShuffleClick(actorId);
        break;
      case 'deal_cards':
        room.engine.finishShuffleAndDeal(actorId);
        break;
      case 'next_round':
        if (room.engine.getState().phase === 'SHOWDOWN') {
          room.engine.markNextRoundReady(actorId);
        }
        break;
      case 'quick_emote':
        room.engine.triggerQuickEmote(actorId, action.emote);
        break;
      case 'return_lobby':
        if (actorId === room.hostId) {
          room.inGame = false;
          room.engine.returnToTitle();
          this.broadcastLobby(room);
        }
        break;
      case 'gaze':
        room.engine.setPlayerGaze(actorId, action.gaze);
        break;
      default:
        break;
    }
  }
}
