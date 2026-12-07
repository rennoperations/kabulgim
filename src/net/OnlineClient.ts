import type { EngineEvent, GameSpeed, GameState } from '../game/types.ts';
import type {
  ClientMessage,
  OnlinePlayerAction,
  RoomLobbyState,
  ServerMessage
} from './protocol.ts';

export interface OnlineClientCallbacks {
  onLobbyUpdate: (
    lobby: RoomLobbyState,
    localPlayerId: string,
    noticeKey?: string,
    noticeParams?: Record<string, string | number>
  ) => void;
  onGameState: (state: GameState) => void;
  onGameEvent: (event: EngineEvent) => void;
  onError: (code: string) => void;
  onDisconnected: () => void;
}

function resolveWebSocketUrl(): string {
  const customUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_WS_URL;
  if (customUrl) return customUrl;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

/**
 * Resilient browser WebSocket transport connecting to the authoritative KABUL server.
 */
export class OnlineClient {
  private ws: WebSocket | null = null;
  private localPlayerId: string | null = null;
  private pendingQueue: ClientMessage[] = [];
  private intentionalClose = false;
  private callbacks: OnlineClientCallbacks;

  constructor(callbacks: OnlineClientCallbacks) {
    this.callbacks = callbacks;
  }

  getLocalPlayerId(): string | null {
    return this.localPlayerId;
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  createRoom(playerName: string, maxPlayers: 2 | 3 | 4, speed: GameSpeed): void {
    this.sendOrConnect({
      type: 'create_room',
      playerName,
      maxPlayers,
      speed
    });
  }

  joinRoom(roomCode: string, playerName: string): void {
    this.sendOrConnect({
      type: 'join_room',
      roomCode,
      playerName
    });
  }

  updateRoomSettings(patch: { speed?: GameSpeed; maxPlayers?: 2 | 3 | 4 }): void {
    this.send({ type: 'update_room', ...patch });
  }

  startMatch(): void {
    this.send({ type: 'start_match' });
  }

  sendAction(action: OnlinePlayerAction): void {
    this.send({ type: 'game_action', action });
  }

  leaveRoom(): void {
    this.intentionalClose = true;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave_room' } satisfies ClientMessage));
    }
    this.cleanupSocket();
  }

  private sendOrConnect(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }

    this.pendingQueue = [msg];
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return;
    }

    this.intentionalClose = false;
    const url = resolveWebSocketUrl();
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.pendingQueue = [];
      this.callbacks.onError('connection_failed');
      return;
    }

    this.ws = socket;

    socket.addEventListener('open', () => {
      if (this.ws !== socket) return;
      const queued = [...this.pendingQueue];
      this.pendingQueue = [];
      for (const item of queued) {
        socket.send(JSON.stringify(item));
      }
    });

    socket.addEventListener('message', (ev) => {
      if (this.ws !== socket) return;
      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }

      switch (parsed.type) {
        case 'room_joined':
          this.localPlayerId = parsed.playerId;
          this.callbacks.onLobbyUpdate(parsed.lobby, parsed.playerId);
          break;
        case 'lobby_update':
          if (this.localPlayerId) {
            this.callbacks.onLobbyUpdate(
              parsed.lobby,
              this.localPlayerId,
              parsed.noticeKey,
              parsed.noticeParams
            );
          }
          break;
        case 'game_state':
          this.callbacks.onGameState(parsed.state);
          break;
        case 'game_event':
          this.callbacks.onGameEvent(parsed.event);
          break;
        case 'error':
          this.callbacks.onError(parsed.code);
          break;
      }
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      const wasIntentional = this.intentionalClose;
      this.cleanupSocket();
      if (!wasIntentional) {
        this.callbacks.onDisconnected();
      }
    });

    socket.addEventListener('error', () => {
      if (this.ws !== socket) return;
      if (this.pendingQueue.length > 0) {
        this.pendingQueue = [];
        this.callbacks.onError('connection_failed');
      }
    });
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private cleanupSocket(): void {
    this.pendingQueue = [];
    this.localPlayerId = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
  }
}
