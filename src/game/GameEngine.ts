import { BOT_PROFILES, BotBrain } from './BotAI.ts';
import {
  MAX_HAND_SIZE,
  canSlamCard,
  createDeck,
  evaluateKabulShowdown,
  getCardSkill,
  getCardValue,
  shuffleDeck
} from './rules.ts';
import {
  createEmptyStats,
  loadStats as loadStoredStats,
  saveStats as saveStoredStats
} from './StatsStore.ts';
import type {
  ActiveSlotHighlight,
  AnticipationState,
  BehaviorSignal,
  Card,
  EmoteType,
  EngineEvent,
  EngineSettings,
  FirstTurnTossState,
  GamePhase,
  GameSpeed,
  GameState,
  MatchStats,
  Player,
  QuickEmoteId,
  Rank,
  ShowdownResult
} from './types.ts';

const VALID_QUICK_EMOTES = new Set<QuickEmoteId>([
  'thumbs_up',
  'laugh',
  'shock',
  'sweat',
  'angry',
  'fire'
]);

const LEGACY_SETTINGS_STORAGE_KEY = 'kabul_arcade_settings_v2';
const SETTINGS_STORAGE_KEY = 'kabul_arcade_settings_v3';

const DEFAULT_SETTINGS: EngineSettings = {
  playerCount: 2,
  language: 'id',
  crtEnabled: false,
  muted: false,
  musicEnabled: true,
  speed: 'normal',
  cardBackColor: 'red',
  tutorialCompleted: false
};

interface ScheduledTask {
  id: ReturnType<typeof setTimeout> | null;
  token: number;
  epoch: number;
  remainingMs: number;
  startedAt: number;
  fn: () => void;
}

export interface GameEngineOptions {
  instantTimers?: boolean;
  onlineMode?: boolean;
  onStateChange?: (state: GameState) => void;
  onEvent?: (event: EngineEvent) => void;
}

/**
 * Deterministic state machine for KABUL with pause-able timers (for the step-by-step
 * interactive tutorial), anticipation wind-up beats, and natural poker-face reactions.
 */
export class GameEngine {
  private roundNumber = 0;
  private roundToken = 0;
  private phase: GamePhase = 'TITLE';
  private firstTurnToss: FirstTurnTossState | null = null;
  private nextRoundFirstPlayerId: string | null = null;
  private players: Player[] = [];
  private brains = new Map<string, BotBrain>();
  private currentPlayerIndex = 0;
  private dealtSlotsCount = 0;
  private drawPile: Card[] = [];
  private discardPile: Card[] = [];
  private drawnCard: Card | null = null;
  private drawnAt = 0;
  private drawnFromDiscard = false;
  private kabulCallerId: string | null = null;
  private finalTurnsRemaining = 0;
  private activeSkillRank: Rank | null = null;
  private selectedSelfSlot: number | null = null;
  private selectedOtherTarget: { playerId: string; slotIndex: number } | null = null;
  private peekReveal: GameState['peekReveal'] = null;
  private anticipation: AnticipationState | null = null;
  private lastDiscardSlammable = false;
  private slamWinnerId: string | null = null;
  private slamEndsAt = 0;
  private slamDurationMs = 2600;
  private slamRemainingMs = 0;
  private initialPeekEndsAt = 0;
  private initialPeekDurationMs = 10000;
  private initialPeekRemainingMs = 0;
  private pauseReasons = new Set<'tutorial' | 'menu'>();
  private tutorialPaused = false;
  private shuffleClicksDone = 0;
  private readonly shuffleClicksRequired = 3;
  private shufflerId: string | null = null;
  private highlights: ActiveSlotHighlight[] = [];
  private statusMessageKey = 'status.title';
  private statusMessageParams: Record<string, string | number> | undefined;
  private showdownResult: ShowdownResult | null = null;
  private showdownRevealStep = 0;
  private showdownRevealedKeys: string[] = [];
  private showdownLatestKey: string | null = null;
  private showdownLiveScores: Record<string, number> = {};
  private showdownModalReady = false;
  private showdownClimaxPlayed = false;
  private knownCards = new Map<string, Set<string>>();
  private initialPeekChosenByPlayer = new Map<string, number[]>();
  private initialPeekReadyIds = new Set<string>();
  private slamSkipIds = new Set<string>();
  private nextRoundReadyIds = new Set<string>();
  private lastQuickEmoteAt = new Map<string, number>();

  private tasks = new Set<ScheduledTask>();
  private timerEpoch = 0;
  private stats: MatchStats;
  private settings: EngineSettings;
  private readonly instantTimers: boolean;
  private readonly onlineMode: boolean;
  private onStateChange?: (state: GameState) => void;
  private onEvent?: (event: EngineEvent) => void;

  constructor(options: GameEngineOptions = {}) {
    this.instantTimers = Boolean(options.instantTimers);
    this.onlineMode = Boolean(options.onlineMode);
    this.onStateChange = options.onStateChange;
    this.onEvent = options.onEvent;
    this.stats = this.loadStats();
    this.settings = this.loadSettings();
    this.initPlayers(this.settings.playerCount);
  }

  private loadStats(): MatchStats {
    if (this.onlineMode) return createEmptyStats();
    return loadStoredStats('solo');
  }

  private saveStats(): void {
    if (this.onlineMode) return;
    saveStoredStats('solo', this.stats);
  }

  private loadSettings(): EngineSettings {
    if (this.onlineMode) return { ...DEFAULT_SETTINGS };
    try {
      if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS };
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<EngineSettings>) };
      }

      const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
      if (legacyRaw) {
        const migrated: EngineSettings = {
          ...DEFAULT_SETTINGS,
          ...(JSON.parse(legacyRaw) as Partial<EngineSettings>),
          crtEnabled: false
        };
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }

      return { ...DEFAULT_SETTINGS };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private saveSettings(): void {
    if (this.onlineMode) return;
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage failures.
    }
  }

  private clearTimers(): void {
    this.timerEpoch++;
    for (const task of this.tasks) {
      if (task.id !== null) clearTimeout(task.id);
    }
    this.tasks.clear();
  }

  private delayMs(ms: number): number {
    if (this.instantTimers) return 0;
    return this.settings.speed === 'fast' ? Math.round(ms * 0.7) : ms;
  }

  private armTask(task: ScheduledTask): void {
    if (task.id !== null) return;
    task.startedAt = Date.now();
    task.id = setTimeout(() => {
      task.id = null;
      this.tasks.delete(task);
      if (task.token !== this.roundToken || task.epoch !== this.timerEpoch) return;
      task.fn();
    }, Math.max(0, task.remainingMs));
  }

  private schedule(fn: () => void, ms: number): void {
    const task: ScheduledTask = {
      id: null,
      token: this.roundToken,
      epoch: this.timerEpoch,
      remainingMs: this.delayMs(ms),
      startedAt: Date.now(),
      fn
    };
    this.tasks.add(task);
    if (!this.tutorialPaused) {
      this.armTask(task);
    }
  }

  /**
   * Freezes or resumes all pending phase & AI timers cleanly across independent
   * pause sources (step-by-step tutorial vs hamburger pause menu).
   */
  setPauseReason(reason: 'tutorial' | 'menu', paused: boolean): void {
    if (this.onlineMode) return;
    if (paused) {
      this.pauseReasons.add(reason);
    } else {
      this.pauseReasons.delete(reason);
    }

    const shouldPause = this.pauseReasons.size > 0;
    if (this.tutorialPaused === shouldPause) return;
    const now = Date.now();

    if (shouldPause) {
      this.tutorialPaused = true;
      for (const task of this.tasks) {
        if (task.id !== null) {
          clearTimeout(task.id);
          task.id = null;
          task.remainingMs = Math.max(0, task.remainingMs - (now - task.startedAt));
        }
      }
      if (this.phase === 'INITIAL_PEEK' && this.initialPeekDurationMs > 0) {
        this.initialPeekRemainingMs = Math.max(0, this.initialPeekEndsAt - now);
      } else if (this.phase === 'SLAM_WINDOW') {
        this.slamRemainingMs = Math.max(0, this.slamEndsAt - now);
      }
      this.emitState();
      return;
    }

    this.tutorialPaused = false;
    if (this.phase === 'INITIAL_PEEK' && this.initialPeekDurationMs > 0) {
      this.initialPeekEndsAt = now + this.initialPeekRemainingMs;
    } else if (this.phase === 'SLAM_WINDOW') {
      this.slamEndsAt = now + this.slamRemainingMs;
    }

    const pending = [...this.tasks];
    for (const task of pending) {
      if (task.token === this.roundToken && task.epoch === this.timerEpoch && task.id === null) {
        this.armTask(task);
      }
    }
    this.emitState();
  }

  setTutorialPaused(paused: boolean): void {
    this.setPauseReason('tutorial', paused);
  }

  private emit(event: EngineEvent): void {
    this.onEvent?.(event);
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }

  private setStatus(key: string, params?: Record<string, string | number>): void {
    this.statusMessageKey = key;
    this.statusMessageParams = params;
  }

  private formatRankLabel(rank: Rank): string {
    return rank === 'JOKER' ? 'Joker' : rank;
  }

  getState(): GameState {
    const now = Date.now();
    const liveSlamRemainingMs =
      this.phase === 'SLAM_WINDOW'
        ? this.tutorialPaused
          ? this.slamRemainingMs
          : Math.max(0, this.slamEndsAt - now)
        : 0;
    const liveInitialPeekRemainingMs =
      this.phase === 'INITIAL_PEEK' && this.initialPeekDurationMs > 0
        ? this.tutorialPaused
          ? this.initialPeekRemainingMs
          : Math.max(0, this.initialPeekEndsAt - now)
        : 0;
    return {
      roundNumber: this.roundNumber,
      phase: this.phase,
      firstTurnToss: this.firstTurnToss ? { ...this.firstTurnToss } : null,
      players: this.players.map((p) => ({
        ...p,
        hand: p.hand.map((c) => ({ ...c }))
      })),
      currentPlayerIndex: this.currentPlayerIndex,
      dealtSlotsCount: this.dealtSlotsCount,
      drawPileCount: this.drawPile.length,
      discardPile: this.discardPile.map((c) => ({ ...c })),
      drawnCard:
        this.drawnCard &&
        !(
          !this.onlineMode &&
          this.phase === 'DRAWN_DECISION' &&
          !this.players[this.currentPlayerIndex]?.isHuman
        )
          ? { ...this.drawnCard }
          : null,
      drawnFromDiscard: this.drawnFromDiscard,
      kabulCallerId: this.kabulCallerId,
      finalTurnsRemaining: this.finalTurnsRemaining,
      activeSkillRank: this.activeSkillRank,
      selectedSelfSlot: this.selectedSelfSlot,
      selectedOtherTarget: this.selectedOtherTarget ? { ...this.selectedOtherTarget } : null,
      peekReveal: this.peekReveal
        ? {
            ...this.peekReveal,
            targets: this.peekReveal.targets.map((t) => ({ ...t, card: { ...t.card } }))
          }
        : null,
      anticipation: this.anticipation
        ? {
            ...this.anticipation,
            targetCards: this.anticipation.targetCards
              ? this.anticipation.targetCards.map((tc) => ({ ...tc }))
              : undefined
          }
        : null,
      lastDiscardSlammable: this.lastDiscardSlammable,
      slamWinnerId: this.slamWinnerId,
      slamEndsAt: this.slamEndsAt,
      slamDurationMs: this.slamDurationMs,
      slamRemainingMs: liveSlamRemainingMs,
      initialPeekEndsAt: this.initialPeekEndsAt,
      initialPeekDurationMs: this.initialPeekDurationMs,
      initialPeekRemainingMs: liveInitialPeekRemainingMs,
      tutorialPaused: this.tutorialPaused,
      shuffleClicksDone: this.shuffleClicksDone,
      shuffleClicksRequired: this.shuffleClicksRequired,
      shufflerId: this.shufflerId,
      highlights: this.highlights.map((h) => ({ ...h })),
      statusMessageKey: this.statusMessageKey,
      statusMessageParams: this.statusMessageParams ? { ...this.statusMessageParams } : undefined,
      showdownResult: this.showdownResult
        ? {
            ...this.showdownResult,
            winnerIds: [...this.showdownResult.winnerIds],
            summaries: this.showdownResult.summaries.map((s) => ({
              ...s,
              cardScores: [...s.cardScores]
            }))
          }
        : null,
      showdownRevealStep: this.showdownRevealStep,
      showdownRevealedKeys: [...this.showdownRevealedKeys],
      showdownLatestKey: this.showdownLatestKey,
      showdownLiveScores: { ...this.showdownLiveScores },
      showdownModalReady: this.showdownModalReady,
      localInitialPeekSlots: [...(this.initialPeekChosenByPlayer.get('human') ?? [])],
      nextRoundReadyIds: Array.from(this.nextRoundReadyIds),
      stats: { ...this.stats },
      settings: { ...this.settings }
    };
  }

  updateSettings(patch: Partial<EngineSettings>): void {
    const prevCount = this.settings.playerCount;
    const prevLang = this.settings.language;
    this.settings = { ...this.settings, ...patch };
    this.saveSettings();
    if (patch.language && patch.language !== prevLang) {
      const nextHumanName = patch.language === 'en' ? 'You' : 'Kamu';
      const human = this.players.find((p) => p.isHuman);
      if (human) human.name = nextHumanName;
      if (this.showdownResult) {
        const humanSummary = this.showdownResult.summaries.find((s) => s.playerId === 'human');
        if (humanSummary) humanSummary.name = nextHumanName;
      }
      if (this.statusMessageParams) {
        const updated = { ...this.statusMessageParams };
        for (const key of ['name', 'owner', 'actor', 'target'] as const) {
          if (updated[key] === 'Kamu' || updated[key] === 'You') {
            updated[key] = nextHumanName;
          }
        }
        this.statusMessageParams = updated;
      }
    }
    if (patch.playerCount && patch.playerCount !== prevCount && this.phase === 'TITLE') {
      this.initPlayers(this.settings.playerCount);
    }
    this.emitState();
  }

  private initPlayers(count: 2 | 3 | 4): void {
    this.brains.clear();
    const human: Player = {
      id: 'human',
      name: this.settings.language === 'en' ? 'You' : 'Kamu',
      isHuman: true,
      hand: [],
      score: 0,
      wins: 0,
      lastEmote: 'calm',
      lastEmoteAt: 0,
      gazeTarget: 'table',
      isHesitating: false,
      isShufflerPenalty: false
    };
    const botCount = count - 1;
    const bots: Player[] = BOT_PROFILES.slice(0, botCount).map((profile) => {
      this.brains.set(profile.id, new BotBrain(profile));
      return {
        id: profile.id,
        name: profile.name,
        isHuman: false,
        personality: profile.personality,
        hand: [],
        score: 0,
        wins: 0,
        lastEmote: 'calm',
        lastEmoteAt: 0,
        gazeTarget: 'table',
        isHesitating: false,
        isShufflerPenalty: false
      };
    });
    this.players = [human, ...bots];
  }

  private markCardKnown(playerId: string, card: Card): void {
    let set = this.knownCards.get(playerId);
    if (!set) {
      set = new Set();
      this.knownCards.set(playerId, set);
    }
    set.add(card.id);
    if (!this.onlineMode && playerId === 'human') {
      card.humanKnown = true;
    }
  }

  private clearCardKnown(playerId: string, card: Card): void {
    this.knownCards.get(playerId)?.delete(card.id);
    if (!this.onlineMode && playerId === 'human') {
      card.humanKnown = false;
    }
  }

  private clearAllKnowledgeForCard(card: Card): void {
    for (const set of this.knownCards.values()) {
      set.delete(card.id);
    }
    card.humanKnown = false;
  }

  private isCardKnownBy(viewerId: string, card: Card): boolean {
    return this.knownCards.get(viewerId)?.has(card.id) ?? false;
  }

  private makeHiddenCard(playerId: string, slotIndex: number, known: boolean): Card {
    return {
      id: `hidden:${playerId}:${slotIndex}`,
      suit: 'spades',
      rank: 'A',
      humanKnown: known,
      hidden: true
    };
  }

  /**
   * Projects an anti-cheat snapshot strictly scoped to `viewerId`.
   * Face-down cards, opponents' drawn cards, and unrevealed peeks never contain
   * suit/rank values across WebSocket frames.
   */
  getStateForViewer(viewerId: string): GameState {
    const raw = this.getState();
    const curPlayer = raw.players[raw.currentPlayerIndex];
    const inInitialPeek = raw.phase === 'INITIAL_PEEK';
    const localInitialReady = this.initialPeekReadyIds.has(viewerId);
    const viewerChosen = this.initialPeekChosenByPlayer.get(viewerId) ?? [];
    const slamFailSet = new Set(
      raw.highlights
        .filter((h) => h.style === 'slam_fail')
        .map((h) => `${h.playerId}:${h.slotIndex}`)
    );

    const activePeek =
      !inInitialPeek && raw.peekReveal && raw.peekReveal.viewerId === viewerId
        ? raw.peekReveal
        : null;

    const visiblePeekTargets = new Set(
      (activePeek?.targets ?? []).map((t) => `${t.playerId}:${t.slotIndex}`)
    );
    const showdownRevealed = new Set(raw.showdownRevealedKeys);

    const players = this.players.map((origPlayer, idx) => {
      const copy = raw.players[idx]!;
      const hand = origPlayer.hand.map((realCard, slotIndex) => {
        const key = `${origPlayer.id}:${slotIndex}`;
        const canSeeInitial =
          inInitialPeek &&
          origPlayer.id === viewerId &&
          !localInitialReady &&
          viewerChosen.includes(slotIndex);
        const canSee =
          canSeeInitial ||
          (raw.phase === 'SHOWDOWN' && showdownRevealed.has(key)) ||
          visiblePeekTargets.has(key) ||
          slamFailSet.has(key);
        const viewerKnows = this.isCardKnownBy(viewerId, realCard);
        if (canSee) {
          return { ...realCard, humanKnown: viewerKnows, hidden: false };
        }
        return this.makeHiddenCard(origPlayer.id, slotIndex, viewerKnows);
      });
      return { ...copy, hand };
    });

    let peekReveal: GameState['peekReveal'] = activePeek;
    if (inInitialPeek && !localInitialReady) {
      const viewerOrig = this.players.find((p) => p.id === viewerId);
      const targets = viewerChosen
        .map((slotIndex) => {
          const card = viewerOrig?.hand[slotIndex];
          return card
            ? {
                playerId: viewerId,
                slotIndex,
                card: { ...card, humanKnown: true, hidden: false }
              }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      peekReveal = targets.length > 0 ? { viewerId, targets, sourceRank: '7' } : null;
    }

    const highlights = inInitialPeek
      ? localInitialReady
        ? []
        : viewerChosen
            .filter((slot) => Boolean(this.players.find((p) => p.id === viewerId)?.hand[slot]))
            .map((slotIndex) => ({
              playerId: viewerId,
              slotIndex,
              style: 'peek' as const
            }))
      : raw.highlights;

    const canSeeDrawn = curPlayer?.id === viewerId && raw.phase === 'DRAWN_DECISION';

    let statusMessageKey = raw.statusMessageKey;
    let statusMessageParams = raw.statusMessageParams;
    if (inInitialPeek) {
      if (localInitialReady) {
        statusMessageKey = 'status.initial_peek_waiting';
        statusMessageParams = undefined;
      } else if (viewerChosen.length < 2) {
        statusMessageKey = 'status.initial_peek_pick';
        statusMessageParams = { remaining: 2 - viewerChosen.length };
      } else {
        statusMessageKey = 'status.initial_peek';
        statusMessageParams = undefined;
      }
    } else if (curPlayer?.id !== viewerId) {
      if (raw.phase === 'DRAWN_DECISION') {
        statusMessageKey = 'status.online_player_thinking';
        statusMessageParams = { name: curPlayer?.name ?? '' };
      } else if (raw.phase === 'SKILL_J_VIEW') {
        statusMessageKey = 'status.online_player_inspecting';
        statusMessageParams = { name: curPlayer?.name ?? '' };
      } else if (raw.phase === 'SKILL_Q_DECIDE') {
        statusMessageKey = 'status.online_player_queen_decide';
        statusMessageParams = { name: curPlayer?.name ?? '' };
      }
    }

    const viewerToss =
      raw.firstTurnToss && raw.firstTurnToss.stage === 'flipping'
        ? { stage: 'flipping' as const, winnerId: '', winnerName: '' }
        : raw.firstTurnToss;

    return {
      ...raw,
      firstTurnToss: viewerToss,
      players,
      drawnCard: canSeeDrawn ? raw.drawnCard : null,
      peekReveal,
      highlights,
      statusMessageKey,
      statusMessageParams,
      showdownResult: this.showdownClimaxPlayed ? raw.showdownResult : null,
      initialPeekReadyCount: this.initialPeekReadyIds.size,
      initialPeekTotalCount: this.players.length,
      localInitialPeekReady: localInitialReady,
      localInitialPeekSlots: [...viewerChosen],
      slamSkipCount: this.slamSkipIds.size,
      localSlamSkipped: this.slamSkipIds.has(viewerId)
    };
  }

  projectEventForViewer(event: EngineEvent, viewerId: string): EngineEvent {
    if (event.type !== 'card_flight') return event;
    const { flight } = event;
    const isPublicDiscard = flight.toZone.type === 'discard';
    const isViewerPrivateDraw =
      flight.fromZone.type === 'deck' &&
      flight.toZone.type === 'drawn' &&
      flight.toZone.playerId === viewerId;

    if (isPublicDiscard || (isViewerPrivateDraw && flight.faceUp)) {
      return event;
    }

    return {
      type: 'card_flight',
      flight: {
        ...flight,
        faceUp: false,
        card: this.makeHiddenCard(flight.fromZone.playerId ?? 'deck', 0, false)
      }
    };
  }

  startOnlineMatch(
    roster: Array<{ id: string; name: string }>,
    speed: GameSpeed,
    shufflerId: string | null = null
  ): void {
    if (roster.length < 2 || roster.length > 4) {
      throw new Error('Online match requires 2 to 4 human players');
    }
    this.roundToken++;
    this.clearTimers();
    this.brains.clear();
    this.settings = { ...this.settings, speed, playerCount: roster.length as 2 | 3 | 4 };
    this.roundNumber = 0;
    this.shufflerId = shufflerId;
    this.nextRoundFirstPlayerId = null;
    this.firstTurnToss = null;
    this.initialPeekChosenByPlayer.clear();
    this.nextRoundReadyIds.clear();
    this.lastQuickEmoteAt.clear();
    this.pauseReasons.clear();
    this.tutorialPaused = false;
    this.players = roster.map((member) => ({
      id: member.id,
      name: member.name,
      isHuman: true,
      hand: [],
      score: 0,
      wins: 0,
      lastEmote: 'calm',
      lastEmoteAt: 0,
      gazeTarget: 'table',
      isHesitating: false,
      isShufflerPenalty: false
    }));
    this.enterFirstTurnTossPhase();
  }

  setPlayerGaze(actorId: string, gaze: Player['gazeTarget']): void {
    if (
      this.phase === 'TITLE' ||
      this.phase === 'FIRST_TURN_TOSS' ||
      this.phase === 'SHOWDOWN' ||
      this.phase === 'SHUFFLE_PENALTY'
    ) {
      return;
    }
    const player = this.players.find((p) => p.id === actorId);
    if (!player || player.gazeTarget === gaze) return;
    player.gazeTarget = gaze;
    this.emitState();
  }

  startNewMatch(playerCount?: 2 | 3 | 4): void {
    if (playerCount) {
      this.settings = { ...this.settings, playerCount };
      this.saveSettings();
    }
    this.roundNumber = 0;
    this.shufflerId = null;
    this.nextRoundFirstPlayerId = null;
    this.firstTurnToss = null;
    this.initialPeekChosenByPlayer.clear();
    this.nextRoundReadyIds.clear();
    this.lastQuickEmoteAt.clear();
    this.pauseReasons.clear();
    this.tutorialPaused = false;
    this.initPlayers(this.settings.playerCount);
    this.enterFirstTurnTossPhase();
  }

  private enterFirstTurnTossPhase(): void {
    this.roundToken++;
    this.clearTimers();
    const winnerIdx = Math.floor(Math.random() * this.players.length);
    const winner = this.players[winnerIdx]!;
    this.nextRoundFirstPlayerId = winner.id;
    this.currentPlayerIndex = winnerIdx;
    this.phase = 'FIRST_TURN_TOSS';
    this.firstTurnToss = {
      stage: 'flipping',
      winnerId: winner.id,
      winnerName: winner.name
    };
    this.drawnCard = null;
    this.peekReveal = null;
    this.anticipation = null;
    this.highlights = [];
    this.showdownResult = null;
    this.setStatus('status.coin_toss_flipping');
    this.emit({ type: 'sound', name: 'coin_toss' });
    this.emitState();

    this.schedule(() => {
      if (this.phase !== 'FIRST_TURN_TOSS') return;
      this.firstTurnToss = {
        stage: 'landed',
        winnerId: winner.id,
        winnerName: winner.name
      };
      winner.lastEmote = 'smirk';
      this.setStatus('status.coin_toss_result', { name: winner.name });
      this.emit({ type: 'sound', name: 'coin_land' });
      this.emitState();

      this.schedule(() => {
        if (this.phase !== 'FIRST_TURN_TOSS') return;
        this.firstTurnToss = null;
        this.startRound();
      }, 1200);
    }, 1350);
  }

  returnToTitle(): void {
    this.roundToken++;
    this.clearTimers();
    this.pauseReasons.clear();
    this.tutorialPaused = false;
    this.phase = 'TITLE';
    this.firstTurnToss = null;
    this.nextRoundFirstPlayerId = null;
    this.initialPeekChosenByPlayer.clear();
    this.nextRoundReadyIds.clear();
    this.lastQuickEmoteAt.clear();
    this.drawnCard = null;
    this.peekReveal = null;
    this.anticipation = null;
    this.showdownResult = null;
    this.showdownRevealStep = 0;
    this.showdownRevealedKeys = [];
    this.showdownLatestKey = null;
    this.showdownLiveScores = {};
    this.showdownModalReady = false;
    this.showdownClimaxPlayed = false;
    this.highlights = [];
    this.setStatus('status.title');
    this.emitState();
  }

  startNextRound(): void {
    this.nextRoundReadyIds.clear();
    if (this.shufflerId) {
      this.enterShufflePenaltyPhase(this.shufflerId);
    } else {
      this.startRound();
    }
  }

  markNextRoundReady(actorId = 'human'): void {
    if (this.phase !== 'SHOWDOWN' || !this.showdownResult) return;
    const player = this.players.find((p) => p.id === actorId);
    if (!player || this.nextRoundReadyIds.has(actorId)) return;

    this.nextRoundReadyIds.add(actorId);
    this.emit({ type: 'sound', name: 'ready_thumb' });
    this.emitState();

    if (this.nextRoundReadyIds.size >= this.players.length) {
      this.schedule(() => {
        if (this.phase === 'SHOWDOWN') this.startNextRound();
      }, 480);
      return;
    }

    if (!this.onlineMode && actorId === 'human') {
      const pendingBots = this.players.filter(
        (p) => !p.isHuman && !this.nextRoundReadyIds.has(p.id)
      );
      pendingBots.forEach((bot, idx) => {
        this.schedule(() => {
          if (this.phase !== 'SHOWDOWN' || this.nextRoundReadyIds.has(bot.id)) return;
          this.nextRoundReadyIds.add(bot.id);
          this.emit({ type: 'sound', name: 'ready_thumb' });
          this.emitState();
          if (this.nextRoundReadyIds.size >= this.players.length) {
            this.schedule(() => {
              if (this.phase === 'SHOWDOWN') this.startNextRound();
            }, 480);
          }
        }, 520 + idx * 420);
      });
    }
  }

  triggerQuickEmote(actorId: string, emote: QuickEmoteId): boolean {
    if (this.phase === 'TITLE') return false;
    if (!VALID_QUICK_EMOTES.has(emote)) return false;

    const player = this.players.find((p) => p.id === actorId);
    if (!player) return false;

    const now = Date.now();
    const last = this.lastQuickEmoteAt.get(actorId) ?? 0;
    if (now - last < 1200) return false;

    this.lastQuickEmoteAt.set(actorId, now);
    const faceMap: Record<QuickEmoteId, EmoteType> = {
      thumbs_up: 'triumph',
      laugh: 'smirk',
      shock: 'shock',
      sweat: 'sweat',
      angry: 'glare',
      fire: 'triumph'
    };
    player.lastEmote = faceMap[emote];
    player.lastEmoteAt = now;

    this.emit({ type: 'quick_emote', playerId: actorId, emote });
    this.emit({ type: 'sound', name: 'emote_pop' });
    this.emitState();

    if (!this.onlineMode && !this.instantTimers && actorId === 'human') {
      const bots = this.players.filter((p) => !p.isHuman);
      if (bots.length > 0 && Math.random() < 0.35) {
        const responder = bots[Math.floor(Math.random() * bots.length)]!;
        const pool: QuickEmoteId[] =
          emote === 'thumbs_up' || emote === 'laugh' || emote === 'fire'
            ? ['thumbs_up', 'laugh', 'fire']
            : ['sweat', 'shock', 'thumbs_up'];
        const reply = pool[Math.floor(Math.random() * pool.length)]!;
        this.schedule(() => {
          this.triggerQuickEmote(responder.id, reply);
        }, 750);
      }
    }

    return true;
  }

  private enterShufflePenaltyPhase(shufflerId: string): void {
    this.roundToken++;
    this.clearTimers();
    this.phase = 'SHUFFLE_PENALTY';
    this.shufflerId = shufflerId;
    this.kabulCallerId = null;
    this.finalTurnsRemaining = 0;
    this.shuffleClicksDone = 0;
    this.showdownResult = null;
    this.showdownRevealStep = 0;
    this.showdownRevealedKeys = [];
    this.showdownLatestKey = null;
    this.showdownLiveScores = {};
    this.showdownModalReady = false;
    this.showdownClimaxPlayed = false;
    this.peekReveal = null;
    this.anticipation = null;
    this.drawnCard = null;
    this.highlights = [];

    for (const p of this.players) {
      p.isShufflerPenalty = p.id === shufflerId;
      p.lastEmote = p.id === shufflerId ? 'shock' : 'calm';
    }

    const shuffler = this.players.find((p) => p.id === shufflerId)!;
    this.setStatus('status.shuffle_penalty', { name: shuffler.name });
    this.emitState();

    if (!shuffler.isHuman) {
      const botTarget = this.instantTimers
        ? this.shuffleClicksRequired
        : 1 + Math.floor(Math.random() * this.shuffleClicksRequired);
      const autoClick = (step: number): void => {
        if (this.phase !== 'SHUFFLE_PENALTY') return;
        if (step <= botTarget) {
          this.shuffleClicksDone = step;
          this.emit({ type: 'sound', name: 'shuffle' });
          this.emit({ type: 'shuffle_riffle', count: step });
          this.emit({ type: 'shake', intensity: 2 });
          this.emitState();
          this.schedule(() => autoClick(step + 1), 620);
        } else {
          this.schedule(() => this.startRound(), 450);
        }
      };
      this.schedule(() => autoClick(1), 550);
    }
  }

  performShuffleClick(actorId = 'human'): void {
    if (this.phase !== 'SHUFFLE_PENALTY' || this.shufflerId !== actorId) return;
    if (this.shuffleClicksDone >= this.shuffleClicksRequired) return;
    this.shuffleClicksDone++;
    this.emit({ type: 'sound', name: 'shuffle' });
    this.emit({ type: 'shuffle_riffle', count: this.shuffleClicksDone });
    this.emit({ type: 'shake', intensity: 2 });
    this.emitState();
  }

  finishShuffleAndDeal(actorId = 'human'): void {
    if (this.phase !== 'SHUFFLE_PENALTY' || this.shufflerId !== actorId) return;
    if (this.shuffleClicksDone < 1) return;
    this.startRound();
  }

  startRound(): void {
    this.roundToken++;
    this.clearTimers();
    this.roundNumber++;

    const preferredIdx = this.nextRoundFirstPlayerId
      ? this.players.findIndex((p) => p.id === this.nextRoundFirstPlayerId)
      : -1;
    this.currentPlayerIndex = preferredIdx >= 0 ? preferredIdx : 0;

    for (const p of this.players) {
      p.hand = [];
      p.lastEmote = 'calm';
      p.lastEmoteAt = 0;
      p.gazeTarget = 'table';
      p.isHesitating = false;
      p.isShufflerPenalty = false;
      this.brains.get(p.id)?.reset();
    }

    this.drawPile = shuffleDeck(createDeck());
    this.discardPile = [];
    this.drawnCard = null;
    this.drawnFromDiscard = false;
    this.kabulCallerId = null;
    this.finalTurnsRemaining = 0;
    this.activeSkillRank = null;
    this.selectedSelfSlot = null;
    this.selectedOtherTarget = null;
    this.peekReveal = null;
    this.anticipation = null;
    this.lastDiscardSlammable = false;
    this.slamWinnerId = null;
    this.showdownResult = null;
    this.showdownRevealStep = 0;
    this.showdownRevealedKeys = [];
    this.showdownLatestKey = null;
    this.showdownLiveScores = {};
    this.showdownModalReady = false;
    this.showdownClimaxPlayed = false;
    this.highlights = [];
    this.firstTurnToss = null;
    this.shufflerId = null;
    this.dealtSlotsCount = 0;
    this.knownCards.clear();
    this.initialPeekChosenByPlayer.clear();
    this.initialPeekReadyIds.clear();
    this.slamSkipIds.clear();
    for (const p of this.players) {
      this.knownCards.set(p.id, new Set());
    }

    // Deal 4 closed cards per player; Discard pile starts completely empty.
    for (let slot = 0; slot < 4; slot++) {
      for (const player of this.players) {
        const card = this.drawPile.pop()!;
        card.humanKnown = false;
        player.hand.push(card);
      }
    }

    // Bots freely pick any 2 distinct slots of #1-#4 to peek at round start.
    for (const player of this.players) {
      if (player.isHuman) continue;
      const botSlots = shuffleDeck([0, 1, 2, 3]).slice(0, 2);
      this.initialPeekChosenByPlayer.set(player.id, botSlots);
      for (const slot of botSlots) {
        const card = player.hand[slot];
        if (card) {
          this.brains.get(player.id)?.recordExactCard(player.id, slot, card);
        }
      }
    }

    this.phase = 'DEALING';
    this.setStatus('status.dealing');
    this.emit({ type: 'sound', name: 'shuffle' });
    this.emitState();

    // Progressive dealing animation: 16 cards fly in one by one (~60ms apart).
    const totalCardsToDeal = this.players.length * 4;
    const stepDeal = (step: number): void => {
      if (this.phase !== 'DEALING') return;
      if (step < totalCardsToDeal) {
        this.dealtSlotsCount = step + 1;
        this.emit({ type: 'sound', name: 'deal' });
        this.emitState();
        this.schedule(() => stepDeal(step + 1), 70);
      } else {
        this.schedule(() => this.enterInitialPeekPhase(), 260);
      }
    };
    this.schedule(() => stepDeal(0), 220);
  }

  private enterInitialPeekPhase(): void {
    this.phase = 'INITIAL_PEEK';
    this.dealtSlotsCount = this.players.length * 4;
    this.initialPeekReadyIds.clear();
    this.peekReveal = null;
    this.highlights = [];

    for (const player of this.players) {
      if (!player.isHuman) continue;
      this.initialPeekChosenByPlayer.set(player.id, []);
      player.lastEmote = 'focused';
      player.gazeTarget = 'hand';
    }

    if (this.onlineMode) {
      this.initialPeekDurationMs = this.delayMs(15000);
      this.initialPeekRemainingMs = this.initialPeekDurationMs;
      this.initialPeekEndsAt = Date.now() + this.initialPeekDurationMs;
      this.schedule(() => {
        this.completeInitialPeek();
      }, 15000);
    } else {
      // Solo waits with no countdown until the player picks any 2 of slots #1-#4.
      this.initialPeekDurationMs = 0;
      this.initialPeekRemainingMs = 0;
      this.initialPeekEndsAt = 0;
    }

    this.setStatus('status.initial_peek_pick', { remaining: 2 });
    this.emitState();

    // Bots naturally react to the 2 cards they chose to peek.
    for (const player of this.players) {
      if (player.isHuman) continue;
      const brain = this.brains.get(player.id);
      const botSlots = this.initialPeekChosenByPlayer.get(player.id) ?? [0, 1];
      const botSum = botSlots.reduce(
        (sum, idx) => sum + getCardValue(player.hand[idx]!.rank),
        0
      );
      const botAvg = Math.round(botSum / Math.max(1, botSlots.length));
      const reaction = brain?.pickNaturalReaction(botAvg) ?? 'calm';
      this.schedule(() => {
        this.applyNaturalExpression(player.id, reaction, 'hand', null);
      }, 900 + Math.random() * 2000);
    }
  }

  pickInitialPeekCard(slotIndex: number, actorId = 'human'): void {
    if (this.phase !== 'INITIAL_PEEK') return;
    if (this.initialPeekReadyIds.has(actorId)) return;
    const player = this.players.find((p) => p.id === actorId);
    if (!player || !player.isHuman) return;
    if (slotIndex < 0 || slotIndex >= player.hand.length) return;

    const chosen = [...(this.initialPeekChosenByPlayer.get(actorId) ?? [])];
    if (chosen.length >= 2 || chosen.includes(slotIndex)) return;

    const card = player.hand[slotIndex];
    if (!card) return;

    chosen.push(slotIndex);
    this.initialPeekChosenByPlayer.set(actorId, chosen);
    this.markCardKnown(actorId, card);
    this.emit({ type: 'sound', name: 'flip' });

    if (!this.onlineMode) {
      const peekTargets = chosen.map((slot) => ({
        playerId: actorId,
        slotIndex: slot,
        card: player.hand[slot]!
      }));
      this.peekReveal = {
        viewerId: actorId,
        targets: peekTargets,
        sourceRank: '7'
      };
      this.highlights = peekTargets.map((t) => ({
        playerId: t.playerId,
        slotIndex: t.slotIndex,
        style: 'peek' as const
      }));

      if (chosen.length < 2) {
        this.setStatus('status.initial_peek_pick', { remaining: 2 - chosen.length });
      } else {
        this.setStatus('status.initial_peek');
        this.initialPeekDurationMs = this.delayMs(10000);
        this.initialPeekRemainingMs = this.initialPeekDurationMs;
        this.initialPeekEndsAt = Date.now() + this.initialPeekDurationMs;
        this.schedule(() => {
          this.completeInitialPeek();
        }, 10000);
      }
    }

    this.emitState();
  }

  finishInitialPeek(actorId = 'human'): void {
    if (this.phase !== 'INITIAL_PEEK') return;
    const chosen = this.initialPeekChosenByPlayer.get(actorId) ?? [];
    if (chosen.length < 2) return;
    if (this.onlineMode) {
      if (!this.players.some((p) => p.id === actorId)) return;
      this.initialPeekReadyIds.add(actorId);
      const p = this.players.find((pl) => pl.id === actorId);
      if (p) {
        p.lastEmote = 'calm';
        p.gazeTarget = 'table';
      }
      if (this.initialPeekReadyIds.size < this.players.length) {
        this.emitState();
        return;
      }
    }
    this.completeInitialPeek();
  }

  private completeInitialPeek(): void {
    if (this.phase !== 'INITIAL_PEEK') return;
    this.clearTimers();
    this.initialPeekReadyIds.clear();
    this.initialPeekChosenByPlayer.clear();
    this.initialPeekDurationMs = 0;
    this.initialPeekRemainingMs = 0;
    this.initialPeekEndsAt = 0;
    this.peekReveal = null;
    this.highlights = [];
    for (const p of this.players) {
      if (p.isHuman) {
        p.lastEmote = 'calm';
        p.gazeTarget = 'table';
      }
    }
    this.emit({ type: 'sound', name: 'flip' });
    this.beginTurn();
  }

  private currentPlayer(): Player {
    return this.players[this.currentPlayerIndex]!;
  }

  private beginTurn(): void {
    if (this.checkImmediateEmptyHand()) return;

    const player = this.currentPlayer();
    this.drawnCard = null;
    this.drawnFromDiscard = false;
    this.activeSkillRank = null;
    this.selectedSelfSlot = null;
    this.selectedOtherTarget = null;
    this.peekReveal = null;
    this.anticipation = null;
    this.highlights = [];
    player.isHesitating = false;
    player.gazeTarget = 'deck';

    this.phase = 'TURN_CHOOSE';
    if (this.kabulCallerId && player.id === this.kabulCallerId) {
      this.triggerShowdown('kabul');
      return;
    }

    this.setStatus(
      this.kabulCallerId ? 'status.final_turn' : 'status.turn_choose',
      { name: player.name }
    );
    this.emitState();

    if (!player.isHuman) {
      this.schedule(() => this.runBotTurn(), 880);
    }
  }

  private advanceAfterTurn(): void {
    if (this.checkImmediateEmptyHand()) return;

    if (this.kabulCallerId) {
      this.finalTurnsRemaining--;
      if (this.finalTurnsRemaining <= 0) {
        this.triggerShowdown('kabul');
        return;
      }
    }

    this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
    if (
      this.kabulCallerId &&
      this.currentPlayer().id === this.kabulCallerId &&
      this.finalTurnsRemaining > 0
    ) {
      this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
    }
    this.beginTurn();
  }

  private ensureDrawPile(): boolean {
    if (this.drawPile.length > 0) return true;
    if (this.discardPile.length <= 1) {
      this.triggerShowdown('deck_exhausted');
      return false;
    }
    const top = this.discardPile.pop()!;
    const recycled = this.discardPile.map((c) => ({ ...c, humanKnown: false }));
    this.drawPile = shuffleDeck(recycled);
    this.discardPile = [top];
    this.emit({
      type: 'floating_text',
      text: { text: 'KOCOK ULANG!', tone: 'cyan', target: { type: 'center' } }
    });
    this.emit({ type: 'sound', name: 'shuffle' });
    return true;
  }

  // ---- Natural Poker Face Reaction Driver (No Manual Emote Buttons) ----

  private applyNaturalExpression(
    playerId: string,
    emote: EmoteType,
    gaze: Player['gazeTarget'],
    behavior?: { signal: BehaviorSignal; hintSlot: { ownerId: string; slotIndex: number } | null } | null
  ): void {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    const now = Date.now();
    player.lastEmote = emote;
    player.lastEmoteAt = now;
    player.gazeTarget = gaze;

    if (behavior) {
      for (const [, brain] of this.brains) {
        brain.observeBehavior(playerId, behavior.signal, behavior.hintSlot, now);
      }
    }
    this.emit({ type: 'emote', playerId, emote });
  }

  // ---- Human & Shared Turn Actions ----

  humanDrawFromDeck(actorId = 'human'): void {
    if (this.phase !== 'TURN_CHOOSE' || this.currentPlayer().id !== actorId) return;
    if (this.anticipation) return;
    this.executeDrawFromDeck();
  }

  humanCallKabul(actorId = 'human'): void {
    if (this.phase !== 'TURN_CHOOSE' || this.currentPlayer().id !== actorId) return;
    if (this.anticipation || this.kabulCallerId !== null) return;
    this.executeCallKabulWithAnticipation(this.currentPlayer());
  }

  private executeCallKabulWithAnticipation(caller: Player): void {
    // Anticipation beat before the bass drop!
    this.anticipation = { kind: 'kabul', actorId: caller.id };
    caller.lastEmote = 'focused';
    this.emit({ type: 'sound', name: 'kabul_riser' });
    this.setStatus('status.kabul_anticipation', { name: caller.name });
    this.emitState();

    this.schedule(() => {
      this.anticipation = null;
      this.kabulCallerId = caller.id;
      this.finalTurnsRemaining = this.players.length - 1;
      if (this.onlineMode) {
        this.emit({ type: 'stat_record', stat: { kind: 'kabul_call', playerId: caller.id } });
      } else if (caller.isHuman) {
        this.stats.kabulCalls++;
        this.saveStats();
      }
      for (const p of this.players) {
        if (p.id !== caller.id) p.lastEmote = 'shock';
        else p.lastEmote = 'smirk';
      }
      this.emit({ type: 'sound', name: 'kabul' });
      this.emit({ type: 'shake', intensity: 12, hitstopMs: 95 });
      this.emit({ type: 'confetti', burst: 'kabul' });
      this.emit({
        type: 'floating_text',
        text: { text: 'KABUL!', tone: 'gold', target: { type: 'player', playerId: caller.id } }
      });
      this.setStatus('status.kabul_called', { name: caller.name });
      this.emitState();

      this.schedule(() => {
        if (this.checkImmediateEmptyHand()) return;
        this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
        this.beginTurn();
      }, 1250);
    }, 320);
  }

  private executeDrawFromDeck(): void {
    if (!this.ensureDrawPile()) return;
    const player = this.currentPlayer();
    const card = this.drawPile.pop()!;
    this.drawnCard = card;
    this.drawnAt = Date.now();
    this.drawnFromDiscard = false;
    this.phase = 'DRAWN_DECISION';
    player.gazeTarget = 'hand';

    this.emit({ type: 'sound', name: 'deal' });
    this.emit({
      type: 'card_flight',
      flight: {
        card,
        faceUp: player.isHuman,
        fromZone: { type: 'deck' },
        toZone: { type: 'drawn', playerId: player.id },
        durationMs: 260
      }
    });

    if (player.isHuman) {
      player.lastEmote = 'focused';
      this.setStatus('status.drawn_decision', {
        rank: this.formatRankLabel(card.rank),
        val: getCardValue(card.rank)
      });
      this.emitState();

      // Natural hesitation tell if human holds the drawn card > 3.5s.
      this.schedule(() => {
        if (this.phase === 'DRAWN_DECISION' && this.currentPlayer().id === player.id) {
          player.isHesitating = true;
          this.applyNaturalExpression(player.id, 'sweat', 'hand', null);
          this.emitState();
        }
      }, 3500);
    } else {
      const brain = this.brains.get(player.id)!;
      const val = getCardValue(card.rank);
      const thinkMs = brain.getThinkDelayMs(val);
      const reaction = brain.pickNaturalReaction(val);
      player.isHesitating = reaction === 'sweat';
      this.applyNaturalExpression(player.id, reaction, 'hand', null);
      this.setStatus('status.bot_thinking', { name: player.name });
      this.emitState();

      this.schedule(() => this.resolveBotDrawnDecision(), thinkMs);
    }
  }

  humanSwapDrawnWithSlot(slotIndex: number, actorId = 'human'): void {
    if (this.currentPlayer().id !== actorId) return;
    if (this.phase !== 'DRAWN_DECISION') return;

    const player = this.currentPlayer();
    const elapsed = Date.now() - this.drawnAt;
    const isFast = elapsed < 1600;
    const isSlow = elapsed >= 3500 || player.isHesitating;

    this.executeSwapDrawnIntoSlot(player, slotIndex, isFast ? 'fast' : isSlow ? 'slow' : 'normal');
  }

  private executeSwapDrawnIntoSlot(
    player: Player,
    slotIndex: number,
    tempo: 'fast' | 'slow' | 'normal' = 'normal'
  ): void {
    const newCard = this.drawnCard;
    const oldCard = player.hand[slotIndex];
    if (!newCard || !oldCard) return;

    player.isHesitating = false;
    this.clearAllKnowledgeForCard(oldCard);
    this.clearAllKnowledgeForCard(newCard);
    if (player.isHuman) {
      this.markCardKnown(player.id, newCard);
    }
    player.hand[slotIndex] = newCard;
    this.drawnCard = null;
    this.drawnFromDiscard = false;

    this.discardPile.push(oldCard);
    this.lastDiscardSlammable = true;

    for (const [botId, brain] of this.brains) {
      if (botId === player.id) {
        brain.recordExactCard(player.id, slotIndex, newCard);
      } else {
        brain.invalidateSlot(player.id, slotIndex);
      }
    }

    // Record natural poker-face signal from timing!
    if (tempo === 'fast') {
      this.applyNaturalExpression(player.id, 'smirk', 'discard', {
        signal: 'fast_swap',
        hintSlot: { ownerId: player.id, slotIndex }
      });
    } else if (tempo === 'slow') {
      this.applyNaturalExpression(player.id, 'sweat', 'discard', {
        signal: 'hesitated',
        hintSlot: { ownerId: player.id, slotIndex }
      });
    } else {
      this.applyNaturalExpression(player.id, 'calm', 'discard', null);
    }

    this.emit({ type: 'sound', name: 'flip' });
    this.emit({
      type: 'card_flight',
      flight: {
        card: newCard,
        faceUp: false,
        fromZone: { type: 'drawn', playerId: player.id },
        toZone: { type: 'hand', playerId: player.id, slotIndex },
        durationMs: 260
      }
    });
    this.emit({
      type: 'card_flight',
      flight: {
        card: oldCard,
        faceUp: true,
        fromZone: { type: 'hand', playerId: player.id, slotIndex },
        toZone: { type: 'discard' },
        durationMs: 310
      }
    });
    this.setStatus('status.swapped_discard', {
      name: player.name,
      rank: this.formatRankLabel(oldCard.rank)
    });
    this.enterSlamWindow();
    if (this.phase === 'SLAM_WINDOW') {
      this.highlights = [
        ...this.highlights,
        { playerId: player.id, slotIndex, style: 'swap' }
      ];
      this.emitState();
      this.schedule(() => {
        this.highlights = this.highlights.filter(
          (h) => !(h.style === 'swap' && h.playerId === player.id && h.slotIndex === slotIndex)
        );
        this.emitState();
      }, 560);
    }
  }

  humanDiscardDrawn(actorId = 'human'): void {
    if (this.phase !== 'DRAWN_DECISION' || this.currentPlayer().id !== actorId) return;
    this.executeDiscardDrawn(this.currentPlayer());
  }

  private executeDiscardDrawn(player: Player): void {
    const card = this.drawnCard;
    if (!card) return;
    player.isHesitating = false;
    this.clearAllKnowledgeForCard(card);
    this.drawnCard = null;
    this.discardPile.push(card);
    this.lastDiscardSlammable = true;
    player.lastEmote = 'calm';
    player.gazeTarget = 'discard';

    this.emit({ type: 'sound', name: 'flip' });
    this.emit({
      type: 'card_flight',
      flight: {
        card,
        faceUp: true,
        fromZone: { type: 'drawn', playerId: player.id },
        toZone: { type: 'discard' },
        durationMs: 260
      }
    });

    const skill = getCardSkill(card.rank);
    if (skill === 'NONE') {
      this.setStatus('status.discarded_card', {
        name: player.name,
        rank: this.formatRankLabel(card.rank)
      });
      this.enterSlamWindow();
      return;
    }

    this.activeSkillRank = card.rank;
    this.emit({ type: 'sound', name: 'skill' });
    this.emit({
      type: 'floating_text',
      text: {
        text: `SKILL ${card.rank}!`,
        tone: 'cyan',
        target: { type: 'discard' }
      }
    });
    this.beginSkillFlow(player, skill);
  }

  private beginSkillFlow(player: Player, skill: ReturnType<typeof getCardSkill>): void {
    const hasOwnCards = player.hand.length > 0;
    const hasOpponentsWithCards = this.players.some(
      (p) => p.id !== player.id && p.hand.length > 0
    );

    if (skill === 'PEEK_SELF') {
      if (!hasOwnCards) {
        this.enterSlamWindow();
        return;
      }
      this.phase = 'SKILL_PEEK_SELF';
      player.gazeTarget = 'hand';
      this.setStatus('status.skill_peek_self', { name: player.name });
      this.emitState();
      if (!player.isHuman) this.schedule(() => this.runBotSkillStep(), 760);
      return;
    }

    if (skill === 'SPY_OTHER') {
      if (!hasOpponentsWithCards) {
        this.enterSlamWindow();
        return;
      }
      this.phase = 'SKILL_SPY_OTHER';
      player.gazeTarget = 'opponent';
      this.setStatus('status.skill_spy_other', { name: player.name });
      this.emitState();
      if (!player.isHuman) this.schedule(() => this.runBotSkillStep(), 760);
      return;
    }

    if (skill === 'PEEK_BOTH') {
      if (!hasOwnCards && !hasOpponentsWithCards) {
        this.enterSlamWindow();
        return;
      }
      this.phase = hasOwnCards ? 'SKILL_J_SELF' : 'SKILL_J_OTHER';
      this.setStatus(hasOwnCards ? 'status.skill_j_self' : 'status.skill_j_other', {
        name: player.name
      });
      this.emitState();
      if (!player.isHuman) this.schedule(() => this.runBotSkillStep(), 760);
      return;
    }

    if (skill === 'PEEK_BOTH_AND_SWAP') {
      if (!hasOwnCards || !hasOpponentsWithCards) {
        if (hasOwnCards) {
          this.phase = 'SKILL_PEEK_SELF';
          this.setStatus('status.skill_peek_self', { name: player.name });
          this.emitState();
          if (!player.isHuman) this.schedule(() => this.runBotSkillStep(), 760);
          return;
        }
        this.enterSlamWindow();
        return;
      }
      this.phase = 'SKILL_Q_SELF';
      this.setStatus('status.skill_q_self', { name: player.name });
      this.emitState();
      if (!player.isHuman) this.schedule(() => this.runBotSkillStep(), 760);
    }
  }

  humanSelectCardForSkill(ownerId: string, slotIndex: number, actorId = 'human'): void {
    const actor = this.currentPlayer();
    if (actor.id !== actorId) return;

    const owner = this.players.find((p) => p.id === ownerId);
    if (!owner || !owner.hand[slotIndex]) return;

    if (this.phase === 'SKILL_PEEK_SELF' && ownerId === actor.id) {
      this.showPeekResult(actor, [{ playerId: actor.id, slotIndex, card: owner.hand[slotIndex]! }]);
      return;
    }

    if (this.phase === 'SKILL_SPY_OTHER' && ownerId !== actor.id) {
      this.showPeekResult(actor, [{ playerId: ownerId, slotIndex, card: owner.hand[slotIndex]! }]);
      return;
    }

    if (this.phase === 'SKILL_J_SELF' && ownerId === actor.id) {
      this.selectedSelfSlot = slotIndex;
      this.highlights = [{ playerId: actor.id, slotIndex, style: 'peek' }];
      this.phase = 'SKILL_J_OTHER';
      this.setStatus('status.skill_j_other', { name: actor.name });
      this.emit({ type: 'sound', name: 'hover' });
      this.emitState();
      return;
    }

    if (this.phase === 'SKILL_J_OTHER' && ownerId !== actor.id) {
      this.selectedOtherTarget = { playerId: ownerId, slotIndex };
      const targets: Array<{ playerId: string; slotIndex: number; card: Card }> = [];
      if (this.selectedSelfSlot !== null && actor.hand[this.selectedSelfSlot]) {
        targets.push({
          playerId: actor.id,
          slotIndex: this.selectedSelfSlot,
          card: actor.hand[this.selectedSelfSlot]!
        });
      }
      targets.push({ playerId: ownerId, slotIndex, card: owner.hand[slotIndex]! });
      this.showPeekResult(actor, targets);
      return;
    }

    if (this.phase === 'SKILL_Q_SELF' && ownerId === actor.id) {
      this.selectedSelfSlot = slotIndex;
      this.highlights = [{ playerId: actor.id, slotIndex, style: 'peek' }];
      this.phase = 'SKILL_Q_OTHER';
      this.setStatus('status.skill_q_other', { name: actor.name });
      this.emit({ type: 'sound', name: 'hover' });
      this.emitState();
      return;
    }

    if (this.phase === 'SKILL_Q_OTHER' && ownerId !== actor.id) {
      this.selectedOtherTarget = { playerId: ownerId, slotIndex };
      this.showQueenDecision(actor, this.selectedSelfSlot!, ownerId, slotIndex);
    }
  }

  private showPeekResult(
    actor: Player,
    targets: Array<{ playerId: string; slotIndex: number; card: Card }>
  ): void {
    const now = Date.now();
    for (const target of targets) {
      if (actor.isHuman) {
        this.markCardKnown(actor.id, target.card);
      } else {
        this.brains.get(actor.id)?.recordExactCard(target.playerId, target.slotIndex, target.card, now);
      }
    }

    this.highlights = targets.map((t) => ({
      playerId: t.playerId,
      slotIndex: t.slotIndex,
      style: 'peek'
    }));

    if (actor.isHuman) {
      this.peekReveal = {
        viewerId: actor.id,
        targets,
        sourceRank: this.activeSkillRank ?? '7'
      };
      this.phase = 'SKILL_J_VIEW';
      // Natural poker face reaction on human based on peeked card value!
      const primary = targets[0];
      if (primary) {
        const v = getCardValue(primary.card.rank);
        if (v <= 2) {
          this.applyNaturalExpression(actor.id, 'smirk', 'hand', {
            signal: 'peeked_low',
            hintSlot: { ownerId: primary.playerId, slotIndex: primary.slotIndex }
          });
        } else if (v >= 10) {
          this.applyNaturalExpression(actor.id, 'sweat', 'hand', {
            signal: 'peeked_high',
            hintSlot: { ownerId: primary.playerId, slotIndex: primary.slotIndex }
          });
        } else {
          this.applyNaturalExpression(actor.id, 'focused', 'hand', null);
        }
      }
      this.setStatus('status.skill_view_confirm');
      this.emit({ type: 'sound', name: 'flip' });
      this.emitState();
    } else {
      const first = targets[0];
      const val = first ? getCardValue(first.card.rank) : 5;
      const reaction = this.brains.get(actor.id)?.pickNaturalReaction(val) ?? 'focused';
      this.applyNaturalExpression(actor.id, reaction, 'opponent', null);

      const ownerName = first
        ? this.players.find((p) => p.id === first.playerId)?.name ?? ''
        : '';
      this.setStatus('status.bot_peeked_slot', {
        name: actor.name,
        owner: ownerName,
        slot: (first?.slotIndex ?? 0) + 1
      });
      this.emit({ type: 'sound', name: 'flip' });
      this.emitState();

      this.schedule(() => {
        this.highlights = [];
        this.enterSlamWindow();
      }, 1250);
    }
  }

  humanCloseSkillPeek(actorId = 'human'): void {
    if (this.phase !== 'SKILL_J_VIEW' || this.currentPlayer().id !== actorId) return;
    this.peekReveal = null;
    this.highlights = [];
    this.currentPlayer().lastEmote = 'calm';
    this.emit({ type: 'sound', name: 'flip' });
    this.enterSlamWindow();
  }

  private showQueenDecision(
    actor: Player,
    selfSlot: number,
    otherId: string,
    otherSlot: number
  ): void {
    const other = this.players.find((p) => p.id === otherId)!;
    const selfCard = actor.hand[selfSlot]!;
    const otherCard = other.hand[otherSlot]!;
    const now = Date.now();

    if (actor.isHuman) {
      this.markCardKnown(actor.id, selfCard);
      this.markCardKnown(actor.id, otherCard);
    } else {
      const brain = this.brains.get(actor.id);
      brain?.recordExactCard(actor.id, selfSlot, selfCard, now);
      brain?.recordExactCard(otherId, otherSlot, otherCard, now);
    }

    this.highlights = [
      { playerId: actor.id, slotIndex: selfSlot, style: 'peek' },
      { playerId: otherId, slotIndex: otherSlot, style: 'peek' }
    ];
    this.phase = 'SKILL_Q_DECIDE';

    if (actor.isHuman) {
      this.peekReveal = {
        viewerId: actor.id,
        targets: [
          { playerId: actor.id, slotIndex: selfSlot, card: selfCard },
          { playerId: otherId, slotIndex: otherSlot, card: otherCard }
        ],
        sourceRank: 'Q'
      };
      this.setStatus('status.skill_q_decide');
      this.emit({ type: 'sound', name: 'flip' });
      this.emitState();
    } else {
      this.setStatus('status.bot_queen_thinking', { name: actor.name });
      this.emit({ type: 'sound', name: 'flip' });
      this.emitState();

      this.schedule(() => {
        const brain = this.brains.get(actor.id)!;
        const shouldSwap = brain.shouldQueenSwap(selfCard, otherCard);
        if (shouldSwap) {
          // Anticipation beat: lean both target cards together before the cross-flight!
          this.anticipation = {
            kind: 'swap',
            actorId: actor.id,
            targetCards: [
              { playerId: actor.id, slotIndex: selfSlot },
              { playerId: otherId, slotIndex: otherSlot }
            ]
          };
          this.emit({ type: 'sound', name: 'anticipation' });
          this.emitState();
          this.schedule(() => {
            this.anticipation = null;
            this.resolveQueenSwap(true);
          }, 380);
        } else {
          this.resolveQueenSwap(false);
        }
      }, 950);
    }
  }

  humanChooseQueenSwap(shouldSwap: boolean, actorId = 'human'): void {
    if (this.phase !== 'SKILL_Q_DECIDE' || this.currentPlayer().id !== actorId) return;
    this.resolveQueenSwap(shouldSwap);
  }

  private resolveQueenSwap(shouldSwap: boolean): void {
    const actor = this.currentPlayer();
    const selfSlot = this.selectedSelfSlot;
    const target = this.selectedOtherTarget;

    if (shouldSwap && selfSlot !== null && target) {
      const other = this.players.find((p) => p.id === target.playerId);
      const cardSelf = actor.hand[selfSlot];
      const cardOther = other?.hand[target.slotIndex];
      if (other && cardSelf && cardOther) {
        actor.hand[selfSlot] = cardOther;
        other.hand[target.slotIndex] = cardSelf;

        this.clearAllKnowledgeForCard(cardSelf);
        this.clearAllKnowledgeForCard(cardOther);
        if (actor.isHuman) {
          this.markCardKnown(actor.id, cardOther);
          this.markCardKnown(actor.id, cardSelf);
        }

        for (const [, brain] of this.brains) {
          brain.handleSwapObserved(
            actor.id,
            selfSlot,
            other.id,
            target.slotIndex,
            actor.id,
            cardSelf,
            cardOther
          );
        }

        // Natural glare on the victim of a Queen swap!
        this.applyNaturalExpression(other.id, 'glare', 'opponent', null);
        this.applyNaturalExpression(actor.id, 'smirk', 'hand', null);

        this.highlights = [
          { playerId: actor.id, slotIndex: selfSlot, style: 'swap' },
          { playerId: other.id, slotIndex: target.slotIndex, style: 'swap' }
        ];
        this.emit({ type: 'sound', name: 'swap' });
        this.emit({
          type: 'card_flight',
          flight: {
            card: cardSelf,
            faceUp: false,
            fromZone: { type: 'hand', playerId: actor.id, slotIndex: selfSlot },
            toZone: { type: 'hand', playerId: other.id, slotIndex: target.slotIndex },
            durationMs: 360
          }
        });
        this.emit({
          type: 'card_flight',
          flight: {
            card: cardOther,
            faceUp: false,
            fromZone: { type: 'hand', playerId: other.id, slotIndex: target.slotIndex },
            toZone: { type: 'hand', playerId: actor.id, slotIndex: selfSlot },
            durationMs: 360
          }
        });
        this.emit({
          type: 'floating_text',
          text: { text: 'TUKAR!', tone: 'gold', target: { type: 'center' } }
        });
        this.setStatus('status.queen_swapped', {
          actor: actor.name,
          target: other.name
        });
      }
    } else {
      this.setStatus('status.queen_kept', { name: actor.name });
    }

    this.peekReveal = null;
    this.emitState();
    this.schedule(() => {
      this.highlights = [];
      this.enterSlamWindow();
    }, 520);
  }

  // ---- Slam Window & Mechanics ----

  private enterSlamWindow(): void {
    if (this.checkImmediateEmptyHand()) return;

    this.peekReveal = null;
    this.anticipation = null;
    this.selectedSelfSlot = null;
    this.selectedOtherTarget = null;
    this.activeSkillRank = null;
    this.slamWinnerId = null;
    this.slamSkipIds.clear();

    if (!this.lastDiscardSlammable || this.discardPile.length === 0) {
      this.advanceAfterTurn();
      return;
    }

    const topDiscard = this.discardPile[this.discardPile.length - 1]!;
    this.phase = 'SLAM_WINDOW';
    this.slamDurationMs = this.delayMs(2600);
    this.slamRemainingMs = this.slamDurationMs;
    this.slamEndsAt = Date.now() + this.slamDurationMs;
    this.setStatus('status.slam_window', { rank: this.formatRankLabel(topDiscard.rank) });
    this.emitState();

    // Schedule eligible bots with an anticipation wind-up before slapping!
    for (const player of this.players) {
      if (player.isHuman || player.hand.length === 0) continue;
      const brain = this.brains.get(player.id);
      const match = brain?.findMatchingSlamSlot(player, topDiscard);
      if (match) {
        const windupDelay = Math.max(250, match.delayMs - 240);
        this.schedule(() => {
          if (this.phase !== 'SLAM_WINDOW' || !this.lastDiscardSlammable) return;
          this.anticipation = {
            kind: 'slam',
            actorId: player.id,
            targetCards: [{ playerId: player.id, slotIndex: match.slotIndex }]
          };
          player.gazeTarget = 'discard';
          this.emit({ type: 'sound', name: 'anticipation' });
          this.emitState();

          this.schedule(() => {
            if (this.phase !== 'SLAM_WINDOW' || !this.lastDiscardSlammable) return;
            this.anticipation = null;
            this.attemptSlam(player.id, match.slotIndex);
          }, 240);
        }, windupDelay);
      }
    }

    this.schedule(() => {
      if (this.phase === 'SLAM_WINDOW') {
        this.lastDiscardSlammable = false;
        this.anticipation = null;
        this.highlights = [];
        this.advanceAfterTurn();
      }
    }, 2600);
  }

  skipSlamWindow(actorId = 'human'): void {
    if (this.phase !== 'SLAM_WINDOW') return;
    if (this.onlineMode) {
      if (!this.players.some((p) => p.id === actorId)) return;
      this.slamSkipIds.add(actorId);
      if (this.slamSkipIds.size < this.players.length) {
        this.emitState();
        return;
      }
    }
    this.slamSkipIds.clear();
    this.clearTimers();
    this.anticipation = null;
    this.lastDiscardSlammable = false;
    this.highlights = [];
    this.advanceAfterTurn();
  }

  attemptSlam(playerId: string, slotIndex: number): { success: boolean; reason?: string } {
    if (this.phase !== 'SLAM_WINDOW' || !this.lastDiscardSlammable) {
      return { success: false, reason: 'not_in_slam_window' };
    }
    const player = this.players.find((p) => p.id === playerId);
    const topDiscard = this.discardPile[this.discardPile.length - 1];
    const card = player?.hand[slotIndex];
    if (!player || !topDiscard || !card) {
      return { success: false, reason: 'invalid_target' };
    }

    this.clearTimers();
    this.anticipation = null;
    this.lastDiscardSlammable = false;

    if (canSlamCard(card, topDiscard)) {
      const oldLen = player.hand.length;
      player.hand.splice(slotIndex, 1);
      this.clearAllKnowledgeForCard(card);
      this.discardPile.push(card);
      this.slamWinnerId = player.id;

      for (const [, brain] of this.brains) {
        brain.handleSlotRemoved(player.id, slotIndex, oldLen);
      }

      if (this.onlineMode) {
        this.emit({ type: 'stat_record', stat: { kind: 'slam_success', playerId: player.id } });
      } else if (player.isHuman) {
        this.stats.successfulSlams++;
        this.saveStats();
      }

      this.applyNaturalExpression(player.id, 'triumph', 'discard', {
        signal: 'slammed',
        hintSlot: null
      });

      this.emit({ type: 'sound', name: 'slam_ok' });
      this.emit({ type: 'shake', intensity: 11, hitstopMs: 85 });
      this.emit({ type: 'confetti', burst: 'slam' });
      this.emit({
        type: 'card_flight',
        flight: {
          card,
          faceUp: true,
          fromZone: { type: 'hand', playerId: player.id, slotIndex },
          toZone: { type: 'discard' },
          durationMs: 240
        }
      });
      this.emit({
        type: 'floating_text',
        text: { text: 'SLAM!', tone: 'green', target: { type: 'discard' } }
      });

      this.setStatus('status.slam_success', {
        name: player.name,
        rank: this.formatRankLabel(card.rank)
      });
      this.emitState();

      if (this.checkImmediateEmptyHand()) {
        return { success: true };
      }

      this.lastDiscardSlammable = true;
      this.schedule(() => {
        this.enterSlamWindow();
      }, 460);
      return { success: true };
    }

    // Wrong Slam -> natural shock + +1 penalty card!
    if (this.onlineMode) {
      this.emit({ type: 'stat_record', stat: { kind: 'slam_fail', playerId: player.id } });
    } else if (player.isHuman) {
      this.stats.failedSlams++;
      this.saveStats();
    }
    this.clearCardKnown(player.id, card);
    this.highlights = [{ playerId: player.id, slotIndex, style: 'slam_fail' }];
    this.applyNaturalExpression(player.id, 'shock', 'hand', {
      signal: 'missed_slam',
      hintSlot: { ownerId: player.id, slotIndex }
    });

    this.emit({ type: 'sound', name: 'slam_fail' });
    this.emit({ type: 'shake', intensity: 9 });
    this.emit({
      type: 'wrong_slash',
      target: { type: 'card', playerId: player.id, slotIndex }
    });
    const failRankLabel = this.formatRankLabel(card.rank);
    this.emit({
      type: 'floating_text',
      text: {
        text: `${failRankLabel}? +1`,
        tone: 'red',
        target: { type: 'player', playerId: player.id }
      }
    });

    if (player.hand.length < MAX_HAND_SIZE && this.ensureDrawPile()) {
      const penaltyCard = this.drawPile.pop()!;
      penaltyCard.humanKnown = false;
      player.hand.push(penaltyCard);
    }

    this.setStatus('status.slam_fail', { name: player.name, rank: failRankLabel });
    this.emitState();

    this.schedule(() => {
      this.highlights = [];
      this.advanceAfterTurn();
    }, 1150);

    return { success: false, reason: 'wrong_rank' };
  }

  private checkImmediateEmptyHand(): boolean {
    const emptyPlayer = this.players.find((p) => p.hand.length === 0);
    if (!emptyPlayer) return false;
    this.triggerShowdown('empty_hand');
    return true;
  }

  private applyShowdownFinalVisuals(): void {
    if (this.showdownClimaxPlayed || !this.showdownResult || this.phase !== 'SHOWDOWN') return;
    this.showdownClimaxPlayed = true;
    const result = this.showdownResult;

    for (const summary of result.summaries) {
      const p = this.players.find((pl) => pl.id === summary.playerId);
      if (!p) continue;
      p.isShufflerPenalty = summary.isNewShuffler;
      p.lastEmote = summary.isWinner
        ? 'triumph'
        : summary.isNewShuffler
        ? 'shock'
        : 'calm';
    }

    this.showdownLatestKey = null;
    if (this.onlineMode) {
      this.setStatus('status.showdown_done_online');
      for (const summary of result.summaries) {
        this.emit({
          type: 'stat_record',
          stat: {
            kind: 'round_finish',
            playerId: summary.playerId,
            won: summary.isWinner,
            kabulSucceeded:
              result.callerId === summary.playerId && Boolean(result.callerSucceeded),
            totalScore: summary.totalScore
          }
        });
      }
      this.emit({
        type: 'showdown_climax',
        winnerIds: [...result.winnerIds],
        callerSucceeded: result.callerSucceeded,
        callerId: result.callerId
      });
      if (result.callerSucceeded === false) {
        this.emit({ type: 'shake', intensity: 8 });
        if (result.callerId) {
          this.emit({
            type: 'wrong_slash',
            target: { type: 'player', playerId: result.callerId }
          });
        }
      }
      return;
    }

    const humanSummary = result.summaries.find((s) => s.playerId === 'human');
    if (humanSummary?.isWinner) {
      this.setStatus('status.showdown_done_win');
      this.emit({ type: 'sound', name: 'win' });
      this.emit({ type: 'confetti', burst: 'win' });
    } else {
      this.setStatus('status.showdown_done_lose');
      this.emit({ type: 'sound', name: 'lose' });
      if (result.callerSucceeded === false) {
        this.emit({ type: 'shake', intensity: 8 });
        if (result.callerId) {
          this.emit({
            type: 'wrong_slash',
            target: { type: 'player', playerId: result.callerId }
          });
        }
      }
    }
  }

  skipShowdownReveal(): void {
    if (this.phase !== 'SHOWDOWN' || !this.showdownResult || this.showdownModalReady) return;
    this.clearTimers();
    this.anticipation = null;
    this.showdownLatestKey = null;

    const allKeys: string[] = [];
    for (const p of this.players) {
      p.hand.forEach((_, slotIndex) => {
        allKeys.push(`${p.id}:${slotIndex}`);
      });
    }
    this.showdownRevealedKeys = allKeys;
    this.showdownRevealStep = allKeys.length;
    for (const s of this.showdownResult.summaries) {
      this.showdownLiveScores[s.playerId] = s.totalScore;
    }

    this.applyShowdownFinalVisuals();
    this.showdownModalReady = true;
    this.emitState();
  }

  private triggerShowdown(reason: 'kabul' | 'empty_hand' | 'deck_exhausted'): void {
    this.clearTimers();
    this.nextRoundReadyIds.clear();
    this.phase = 'SHOWDOWN';
    this.peekReveal = null;
    this.anticipation = null;
    this.drawnCard = null;
    this.highlights = [];

    const result = evaluateKabulShowdown(this.players, this.kabulCallerId, reason);
    this.showdownResult = result;
    this.shufflerId = result.shufflerId;
    this.nextRoundFirstPlayerId = result.winnerIds[0] ?? null;
    this.showdownRevealStep = 0;
    this.showdownRevealedKeys = [];
    this.showdownLatestKey = null;
    this.showdownLiveScores = Object.fromEntries(this.players.map((p) => [p.id, 0]));
    this.showdownModalReady = false;
    this.showdownClimaxPlayed = false;

    for (const summary of result.summaries) {
      const p = this.players.find((pl) => pl.id === summary.playerId)!;
      p.score += summary.totalScore;
      if (summary.isWinner) p.wins++;
      // Defer winner/shuffler expression & badge reveal until all cards flip open.
      p.isShufflerPenalty = false;
      p.lastEmote = 'focused';
    }

    if (!this.onlineMode) {
      const humanSummary = result.summaries.find((s) => s.playerId === 'human');
      if (humanSummary) {
        this.stats.roundsPlayed++;
        if (humanSummary.isWinner) this.stats.humanWins++;
        if (result.callerId === 'human' && result.callerSucceeded) {
          this.stats.kabulSuccesses++;
        }
        if (this.stats.bestScore === null || humanSummary.totalScore < this.stats.bestScore) {
          this.stats.bestScore = humanSummary.totalScore;
        }
        this.saveStats();
      }
    }

    this.setStatus('status.showdown');
    this.emitState();

    const orderedPlayers = [...this.players].sort((a, b) => {
      const aCaller = a.id === this.kabulCallerId ? 1 : 0;
      const bCaller = b.id === this.kabulCallerId ? 1 : 0;
      if (aCaller !== bCaller) return aCaller - bCaller;
      if (a.isHuman !== b.isHuman) return a.isHuman ? 1 : -1;
      return 0;
    });

    const revealQueue: Array<{
      playerId: string;
      playerName: string;
      slotIndex: number;
      card: Card;
    }> = [];
    for (const p of orderedPlayers) {
      p.hand.forEach((card, slotIndex) => {
        revealQueue.push({ playerId: p.id, playerName: p.name, slotIndex, card });
      });
    }

    if (revealQueue.length === 0) {
      this.applyShowdownFinalVisuals();
      this.showdownModalReady = true;
      this.emitState();
      return;
    }

    const stepReveal = (idx: number, prevPlayerId: string | null): void => {
      if (this.phase !== 'SHOWDOWN') return;
      const item = revealQueue[idx]!;
      const isLastCard = idx === revealQueue.length - 1;
      const isNewPlayer = prevPlayerId !== null && prevPlayerId !== item.playerId;
      const windupMs = isLastCard ? 340 : isNewPlayer ? 300 : 210;

      this.anticipation = {
        kind: 'reveal',
        actorId: item.playerId,
        targetCards: [{ playerId: item.playerId, slotIndex: item.slotIndex }]
      };
      this.showdownLatestKey = null;
      this.setStatus('status.showdown_opening', {
        name: item.playerName,
        slot: item.slotIndex + 1
      });
      this.emit({ type: 'sound', name: 'reveal_windup' });
      this.emitState();

      this.schedule(() => {
        if (this.phase !== 'SHOWDOWN') return;
        this.anticipation = null;
        const key = `${item.playerId}:${item.slotIndex}`;
        this.showdownRevealedKeys.push(key);
        this.showdownLatestKey = key;
        this.showdownRevealStep = idx + 1;

        const val = getCardValue(item.card.rank);
        this.showdownLiveScores[item.playerId] =
          (this.showdownLiveScores[item.playerId] ?? 0) + val;

        // Render revealed card first so floating score popups measure its live DOM slot.
        this.emitState();
        this.emit({ type: 'sound', name: 'flip' });
        this.emit({ type: 'sound', name: 'score_tick', step: (idx % 8) + 1 });

        if (val < 0) {
          this.emit({
            type: 'floating_text',
            text: {
              text: `${val} JOKER!`,
              tone: 'cyan',
              target: { type: 'card', playerId: item.playerId, slotIndex: item.slotIndex }
            }
          });
          this.emit({ type: 'shake', intensity: 4 });
        } else if (val === 0) {
          this.emit({
            type: 'floating_text',
            text: {
              text: '0 KING!',
              tone: 'gold',
              target: { type: 'card', playerId: item.playerId, slotIndex: item.slotIndex }
            }
          });
          this.emit({ type: 'shake', intensity: 4 });
        } else if (val >= 10) {
          this.emit({
            type: 'floating_text',
            text: {
              text: `+${val}!`,
              tone: 'red',
              target: { type: 'card', playerId: item.playerId, slotIndex: item.slotIndex }
            }
          });
          this.emit({ type: 'shake', intensity: 5 });
        } else {
          this.emit({
            type: 'floating_text',
            text: {
              text: `+${val}`,
              tone: val <= 3 ? 'green' : 'white',
              target: { type: 'card', playerId: item.playerId, slotIndex: item.slotIndex }
            }
          });
        }

        if (idx + 1 < revealQueue.length) {
          const nextItem = revealQueue[idx + 1]!;
          const nextPauseMs = nextItem.playerId !== item.playerId ? 600 : 420;
          this.schedule(() => stepReveal(idx + 1, item.playerId), nextPauseMs);
        } else {
          this.schedule(() => {
            if (this.phase !== 'SHOWDOWN') return;
            this.applyShowdownFinalVisuals();
            this.emitState();
            this.schedule(() => {
              if (this.phase !== 'SHOWDOWN') return;
              this.showdownModalReady = true;
              this.emitState();
            }, 1050);
          }, 480);
        }
      }, windupMs);
    };

    this.schedule(() => stepReveal(0, null), 320);
  }

  // ---- Bot Turn Execution with Visible Anticipation Beats ----

  private runBotTurn(): void {
    const bot = this.currentPlayer();
    const brain = this.brains.get(bot.id);
    if (!bot || bot.isHuman || !brain || this.phase !== 'TURN_CHOOSE') return;

    const opponents = this.players.filter((p) => p.id !== bot.id);
    const choice = brain.chooseTurnAction(
      bot,
      opponents,
      this.kabulCallerId !== null
    );

    if (choice.action === 'call_kabul') {
      this.executeCallKabulWithAnticipation(bot);
      return;
    }

    // Anticipation before drawing from deck.
    this.anticipation = { kind: 'draw', actorId: bot.id };
    bot.gazeTarget = 'deck';
    this.emit({ type: 'sound', name: 'anticipation' });
    this.emitState();

    this.schedule(() => {
      this.anticipation = null;
      this.executeDrawFromDeck();
    }, 400);
  }

  private resolveBotDrawnDecision(): void {
    const bot = this.currentPlayer();
    const brain = this.brains.get(bot.id);
    if (!bot || bot.isHuman || !brain || !this.drawnCard || this.phase !== 'DRAWN_DECISION') {
      return;
    }

    const decision = brain.chooseDrawnCardAction(bot, this.drawnCard);
    if (decision.action === 'swap') {
      this.anticipation = {
        kind: 'swap',
        actorId: bot.id,
        targetCards: [{ playerId: bot.id, slotIndex: decision.slotIndex }]
      };
      this.emit({ type: 'sound', name: 'anticipation' });
      this.emitState();
      this.schedule(() => {
        this.anticipation = null;
        const val = this.drawnCard ? getCardValue(this.drawnCard.rank) : 5;
        const tempo = val <= 2 && bot.personality !== 'bluffer' ? 'fast' : 'normal';
        this.executeSwapDrawnIntoSlot(bot, decision.slotIndex, tempo);
      }, 380);
    } else {
      this.executeDiscardDrawn(bot);
    }
  }

  private runBotSkillStep(): void {
    const bot = this.currentPlayer();
    const brain = this.brains.get(bot.id);
    if (!bot || bot.isHuman || !brain) return;

    const opponents = this.players.filter((p) => p.id !== bot.id);

    if (this.phase === 'SKILL_PEEK_SELF') {
      const slot = brain.pickSelfSlotToPeek(bot);
      const card = bot.hand[slot];
      if (!card) {
        this.enterSlamWindow();
        return;
      }
      this.anticipation = {
        kind: 'skill',
        actorId: bot.id,
        targetCards: [{ playerId: bot.id, slotIndex: slot }]
      };
      this.emit({ type: 'sound', name: 'anticipation' });
      this.emitState();
      this.schedule(() => {
        this.anticipation = null;
        this.showPeekResult(bot, [{ playerId: bot.id, slotIndex: slot, card }]);
      }, 380);
      return;
    }

    if (this.phase === 'SKILL_SPY_OTHER') {
      const target = brain.pickOpponentTarget(opponents, false);
      const opp = this.players.find((p) => p.id === target.playerId);
      const card = opp?.hand[target.slotIndex];
      if (!opp || !card) {
        this.enterSlamWindow();
        return;
      }
      this.anticipation = {
        kind: 'skill',
        actorId: bot.id,
        targetCards: [{ playerId: opp.id, slotIndex: target.slotIndex }]
      };
      this.emit({ type: 'sound', name: 'anticipation' });
      this.emitState();
      this.schedule(() => {
        this.anticipation = null;
        this.showPeekResult(bot, [{ playerId: opp.id, slotIndex: target.slotIndex, card }]);
      }, 380);
      return;
    }

    if (this.phase === 'SKILL_J_SELF') {
      const selfSlot = brain.pickSelfSlotForJOrQ(bot, false);
      const target = brain.pickOpponentTarget(opponents, false);
      const opp = this.players.find((p) => p.id === target.playerId);
      const selfCard = bot.hand[selfSlot];
      const oppCard = opp?.hand[target.slotIndex];
      const targets: Array<{ playerId: string; slotIndex: number; card: Card }> = [];
      if (selfCard) targets.push({ playerId: bot.id, slotIndex: selfSlot, card: selfCard });
      if (opp && oppCard) {
        targets.push({ playerId: opp.id, slotIndex: target.slotIndex, card: oppCard });
      }
      if (targets.length === 0) {
        this.enterSlamWindow();
        return;
      }
      this.anticipation = {
        kind: 'skill',
        actorId: bot.id,
        targetCards: targets.map((t) => ({ playerId: t.playerId, slotIndex: t.slotIndex }))
      };
      this.emit({ type: 'sound', name: 'anticipation' });
      this.emitState();
      this.schedule(() => {
        this.anticipation = null;
        this.showPeekResult(bot, targets);
      }, 380);
      return;
    }

    if (this.phase === 'SKILL_Q_SELF') {
      const selfSlot = brain.pickSelfSlotForJOrQ(bot, true);
      const target = brain.pickOpponentTarget(opponents, true);
      this.selectedSelfSlot = selfSlot;
      this.selectedOtherTarget = target;
      this.anticipation = {
        kind: 'skill',
        actorId: bot.id,
        targetCards: [
          { playerId: bot.id, slotIndex: selfSlot },
          { playerId: target.playerId, slotIndex: target.slotIndex }
        ]
      };
      this.emit({ type: 'sound', name: 'anticipation' });
      this.emitState();
      this.schedule(() => {
        this.anticipation = null;
        this.showQueenDecision(bot, selfSlot, target.playerId, target.slotIndex);
      }, 380);
    }
  }
}
