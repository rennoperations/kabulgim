export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';

export type Rank =
  | 'JOKER'
  | 'A'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'
  | 'J'
  | 'Q'
  | 'K';

export type SkillType =
  | 'NONE'
  | 'PEEK_SELF'
  | 'SPY_OTHER'
  | 'PEEK_BOTH'
  | 'PEEK_BOTH_AND_SWAP';

/** Natural poker-face expressions driven by real gameplay events and reaction timing. */
export type EmoteType =
  | 'calm'
  | 'focused'
  | 'smirk'
  | 'sweat'
  | 'shock'
  | 'glare'
  | 'triumph';

/** Natural behavioral cues observed across the table without manual buttons. */
export type BehaviorSignal =
  | 'fast_swap'
  | 'hesitated'
  | 'peeked_low'
  | 'peeked_high'
  | 'slammed'
  | 'missed_slam';

export type BotPersonality = 'naive' | 'bluffer' | 'pokerface';

export type LanguageCode = 'id' | 'en';

export type GameSpeed = 'normal' | 'fast';

export type CardBackColor = 'red' | 'blue';

export type QuickEmoteId = 'thumbs_up' | 'laugh' | 'shock' | 'sweat' | 'angry' | 'fire';

export interface Card {
  id: string;
  suit: Suit;
  rank: Rank;
  /** True only for the local human player if they know/peeked this card at its current slot. */
  humanKnown: boolean;
  /** True when redacted for non-viewing clients in authoritative online mode. */
  hidden?: boolean;
}

export interface Player {
  id: string;
  name: string;
  isHuman: boolean;
  personality?: BotPersonality;
  hand: Card[];
  score: number;
  wins: number;
  lastEmote: EmoteType;
  lastEmoteAt: number;
  gazeTarget: 'table' | 'deck' | 'discard' | 'hand' | 'opponent';
  isHesitating: boolean;
  isShufflerPenalty: boolean;
}

export type GamePhase =
  | 'TITLE'
  | 'FIRST_TURN_TOSS'
  | 'SHUFFLE_PENALTY'
  | 'DEALING'
  | 'INITIAL_PEEK'
  | 'TURN_CHOOSE'
  | 'DRAWN_DECISION'
  | 'SKILL_PEEK_SELF'
  | 'SKILL_SPY_OTHER'
  | 'SKILL_J_SELF'
  | 'SKILL_J_OTHER'
  | 'SKILL_J_VIEW'
  | 'SKILL_Q_SELF'
  | 'SKILL_Q_OTHER'
  | 'SKILL_Q_DECIDE'
  | 'SLAM_WINDOW'
  | 'SHOWDOWN';

export interface FirstTurnTossState {
  stage: 'flipping' | 'landed';
  winnerId: string;
  winnerName: string;
}

export interface AnticipationState {
  kind: 'draw' | 'swap' | 'skill' | 'slam' | 'kabul' | 'reveal';
  actorId: string;
  targetCards?: Array<{ playerId: string; slotIndex: number }>;
}

export interface PeekReveal {
  viewerId: string;
  targets: Array<{
    playerId: string;
    slotIndex: number;
    card: Card;
  }>;
  sourceRank: Rank;
}

export interface ActiveSlotHighlight {
  playerId: string;
  slotIndex: number;
  style: 'peek' | 'swap' | 'slam_ok' | 'slam_fail' | 'reveal';
}

export interface CardFlightEvent {
  card: Card;
  faceUp: boolean;
  fromZone: { type: 'deck' | 'discard' | 'hand' | 'drawn'; playerId?: string; slotIndex?: number };
  toZone: { type: 'deck' | 'discard' | 'hand' | 'drawn'; playerId?: string; slotIndex?: number };
  durationMs: number;
}

export interface FloatingTextEvent {
  text: string;
  tone: 'gold' | 'cyan' | 'red' | 'green' | 'white';
  target: { type: 'center' | 'discard' | 'player' | 'card'; playerId?: string; slotIndex?: number };
}

export interface ShowdownPlayerSummary {
  playerId: string;
  name: string;
  totalScore: number;
  cardScores: number[];
  isCaller: boolean;
  isWinner: boolean;
  isNewShuffler: boolean;
}

export interface ShowdownResult {
  callerId: string | null;
  callerSucceeded: boolean | null;
  winnerIds: string[];
  shufflerId: string | null;
  reason: 'kabul' | 'empty_hand' | 'deck_exhausted';
  summaries: ShowdownPlayerSummary[];
}

export interface MatchStats {
  roundsPlayed: number;
  humanWins: number;
  kabulCalls: number;
  kabulSuccesses: number;
  successfulSlams: number;
  failedSlams: number;
  bestScore: number | null;
}

export type PlayerStatEvent =
  | { kind: 'kabul_call'; playerId: string }
  | { kind: 'slam_success'; playerId: string }
  | { kind: 'slam_fail'; playerId: string }
  | {
      kind: 'round_finish';
      playerId: string;
      won: boolean;
      kabulSucceeded: boolean;
      totalScore: number;
    };

export interface EngineSettings {
  playerCount: 2 | 3 | 4;
  language: LanguageCode;
  crtEnabled: boolean;
  muted: boolean;
  musicEnabled: boolean;
  speed: GameSpeed;
  cardBackColor: CardBackColor;
  tutorialCompleted: boolean;
}

export interface GameState {
  roundNumber: number;
  phase: GamePhase;
  firstTurnToss: FirstTurnTossState | null;
  players: Player[];
  currentPlayerIndex: number;
  dealtSlotsCount: number;
  drawPileCount: number;
  discardPile: Card[];
  drawnCard: Card | null;
  drawnFromDiscard: boolean;
  kabulCallerId: string | null;
  finalTurnsRemaining: number;
  activeSkillRank: Rank | null;
  selectedSelfSlot: number | null;
  selectedOtherTarget: { playerId: string; slotIndex: number } | null;
  peekReveal: PeekReveal | null;
  anticipation: AnticipationState | null;
  lastDiscardSlammable: boolean;
  slamWinnerId: string | null;
  slamEndsAt: number;
  slamDurationMs: number;
  slamRemainingMs: number;
  initialPeekEndsAt: number;
  initialPeekDurationMs: number;
  initialPeekRemainingMs: number;
  tutorialPaused: boolean;
  shuffleClicksDone: number;
  shuffleClicksRequired: number;
  shufflerId: string | null;
  highlights: ActiveSlotHighlight[];
  statusMessageKey: string;
  statusMessageParams?: Record<string, string | number>;
  showdownResult: ShowdownResult | null;
  showdownRevealStep: number;
  showdownRevealedKeys: string[];
  showdownLatestKey: string | null;
  showdownLiveScores: Record<string, number>;
  showdownModalReady: boolean;
  initialPeekReadyCount?: number;
  initialPeekTotalCount?: number;
  localInitialPeekReady?: boolean;
  localInitialPeekSlots?: number[];
  slamSkipCount?: number;
  localSlamSkipped?: boolean;
  nextRoundReadyIds?: string[];
  stats: MatchStats;
  settings: EngineSettings;
}

export type EngineEvent =
  | { type: 'deal_step'; playerId: string; slotIndex: number }
  | { type: 'card_flight'; flight: CardFlightEvent }
  | { type: 'floating_text'; text: FloatingTextEvent }
  | { type: 'sound'; name: string; step?: number }
  | { type: 'shake'; intensity: number; hitstopMs?: number }
  | { type: 'confetti'; burst: 'win' | 'slam' | 'kabul' }
  | { type: 'wrong_slash'; target: FloatingTextEvent['target'] }
  | {
      type: 'showdown_climax';
      winnerIds: string[];
      callerSucceeded: boolean | null;
      callerId: string | null;
    }
  | { type: 'emote'; playerId: string; emote: EmoteType }
  | { type: 'quick_emote'; playerId: string; emote: QuickEmoteId }
  | { type: 'shuffle_riffle'; count: number }
  | { type: 'stat_record'; stat: PlayerStatEvent };
