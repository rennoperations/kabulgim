import type { EngineEvent, GameSpeed, GameState, Player, QuickEmoteId } from '../game/types.ts';

export interface RoomMemberInfo {
  id: string;
  name: string;
  isHost: boolean;
  score: number;
  wins: number;
}

export interface RoomLobbyState {
  code: string;
  hostId: string;
  maxPlayers: 2 | 3 | 4;
  speed: GameSpeed;
  inGame: boolean;
  roundNumber: number;
  members: RoomMemberInfo[];
}

export type OnlinePlayerAction =
  | { kind: 'pick_initial_peek'; slotIndex: number }
  | { kind: 'ready_peek' }
  | { kind: 'draw_deck' }
  | { kind: 'call_kabul' }
  | { kind: 'swap_slot'; slotIndex: number }
  | { kind: 'discard_drawn' }
  | { kind: 'skill_select'; ownerId: string; slotIndex: number }
  | { kind: 'close_skill_peek' }
  | { kind: 'queen_decide'; shouldSwap: boolean }
  | { kind: 'slam'; slotIndex: number }
  | { kind: 'skip_slam' }
  | { kind: 'shuffle_click' }
  | { kind: 'deal_cards' }
  | { kind: 'next_round' }
  | { kind: 'return_lobby' }
  | { kind: 'quick_emote'; emote: QuickEmoteId }
  | { kind: 'gaze'; gaze: Player['gazeTarget'] };

export type ClientMessage =
  | {
      type: 'create_room';
      playerName: string;
      maxPlayers: 2 | 3 | 4;
      speed: GameSpeed;
    }
  | {
      type: 'join_room';
      roomCode: string;
      playerName: string;
    }
  | {
      type: 'update_room';
      speed?: GameSpeed;
      maxPlayers?: 2 | 3 | 4;
    }
  | { type: 'start_match' }
  | { type: 'leave_room' }
  | { type: 'game_action'; action: OnlinePlayerAction };

export type ServerMessage =
  | {
      type: 'room_joined';
      playerId: string;
      lobby: RoomLobbyState;
    }
  | {
      type: 'lobby_update';
      lobby: RoomLobbyState;
      noticeKey?: string;
      noticeParams?: Record<string, string | number>;
    }
  | {
      type: 'game_state';
      state: GameState;
    }
  | {
      type: 'game_event';
      event: EngineEvent;
    }
  | {
      type: 'error';
      code: string;
    };
