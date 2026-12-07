import { BgmEngine } from '../audio/BgmEngine.ts';
import { SoundEngine } from '../audio/SoundEngine.ts';
import { BOT_PROFILES } from '../game/BotAI.ts';
import { GameEngine } from '../game/GameEngine.ts';
import { getCardSkill, getCardValue } from '../game/rules.ts';
import { applyStatDelta, loadStats, saveStats } from '../game/StatsStore.ts';
import type {
  Card,
  CardFlightEvent,
  EngineEvent,
  GameState,
  MatchStats,
  Player,
  QuickEmoteId
} from '../game/types.ts';

const QUICK_EMOTES: ReadonlyArray<{ id: QuickEmoteId; icon: string }> = [
  { id: 'thumbs_up', icon: '👍' },
  { id: 'laugh', icon: '😂' },
  { id: 'shock', icon: '😱' },
  { id: 'sweat', icon: '😅' },
  { id: 'angry', icon: '😤' },
  { id: 'fire', icon: '🔥' }
];
import { getBotDescription, t } from '../i18n/strings.ts';
import { OnlineClient } from '../net/OnlineClient.ts';
import type { RoomLobbyState } from '../net/protocol.ts';
import { BackgroundShader, type ShaderMood } from '../vfx/BackgroundShader.ts';
import { ParticleSystem } from '../vfx/ParticleSystem.ts';
import { renderAvatarSvg } from './AvatarSvg.ts';
import { renderCardBackHtml, renderCardFaceHtml } from './CardSvg.ts';
import { TutorialOverlay } from './TutorialOverlay.ts';

/**
 * Full-bleed open-table UI following Jakob's Law and user visual references:
 * - Zero box/card-area outlines; huge clear cards filling empty space
 * - Floating top-right hamburger icon replacing full header bars
 * - Direct Deck/Discard clicking on the table + consistent right-side Action Hub
 */
export class UIController {
  private root: HTMLElement;
  private topBarSlot: HTMLElement;
  private stageSlot: HTMLElement;
  private modalSlot: HTMLElement;
  private tutorialSlot: HTMLElement;

  private crtOverlay: HTMLElement;
  private flightLayer: HTMLElement;
  private engine: GameEngine;
  private sound: SoundEngine;
  private shader: BackgroundShader;
  private particles: ParticleSystem;
  private tutorial: TutorialOverlay;

  private state: GameState;
  private onlineStats: MatchStats = loadStats('online');
  private showRulesModal = false;
  private showPauseMenu = false;
  private readonly bgm: BgmEngine;
  private drawerAnimatedIn = false;
  private confirmQuit = false;
  private showSavedBadge = false;
  private savedBadgeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHoverAt = 0;
  private lastHoveredControl: HTMLElement | null = null;
  private progressRafId = 0;
  private timerPhase: 'NONE' | 'INITIAL_PEEK' | 'SLAM_WINDOW' = 'NONE';
  private timerDeadlinePerf = 0;
  private timerDurationMs = 1;
  private timerFrozenRemainingMs = 0;
  private shuffleAnimNonce = 0;
  private lastTopDiscardId: string | null = null;
  private animateDiscardLand = false;
  private discardLandTimer: ReturnType<typeof setTimeout> | null = null;
  private showdownMountedKey: string | null = null;
  private showdownReadySeen = new Set<string>();
  private showdownActionsSignature = '';

  private appMode: 'solo' | 'online' = 'solo';
  private onlineEntryTab: 'create' | 'join' = 'create';
  private onlineNameInput = '';
  private onlineCodeInput = '';
  private onlineLobby: RoomLobbyState | null = null;
  private onlineLocalPlayerId: string | null = null;
  private onlineError = '';
  private onlineNotice = '';
  private onlineConnecting = false;
  private copiedCode = false;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSentGaze: Player['gazeTarget'] = 'table';
  private lastGazeSentAt = 0;
  private showEmotePicker = false;
  private lastLocalEmoteAt = 0;
  private onlineClient: OnlineClient;

  constructor(
    root: HTMLElement,
    crtOverlay: HTMLElement,
    shader: BackgroundShader,
    particles: ParticleSystem,
    sound: SoundEngine,
    bgm = new BgmEngine()
  ) {
    this.root = root;
    this.crtOverlay = crtOverlay;
    this.shader = shader;
    this.particles = particles;
    this.sound = sound;
    this.bgm = bgm;

    this.root.innerHTML = '';
    this.topBarSlot = document.createElement('div');
    this.stageSlot = document.createElement('div');
    this.stageSlot.className = 'app-slot-stage';
    this.modalSlot = document.createElement('div');
    this.tutorialSlot = document.createElement('div');
    this.root.append(this.topBarSlot, this.stageSlot, this.modalSlot, this.tutorialSlot);

    this.flightLayer = document.createElement('div');
    this.flightLayer.className = 'flight-layer';
    document.body.appendChild(this.flightLayer);

    this.engine = new GameEngine({
      onStateChange: (next) => {
        if (this.appMode === 'solo') this.onStateUpdated(next);
      },
      onEvent: (ev) => {
        if (this.appMode === 'solo') this.onEngineEvent(ev);
      }
    });

    this.tutorial = new TutorialOverlay(this.tutorialSlot, this.engine, (name) =>
      this.sound.handleSoundEvent(name)
    );

    this.onlineNameInput = this.loadSavedPlayerName();
    this.onlineClient = new OnlineClient({
      onLobbyUpdate: (lobby, localId, noticeKey, noticeParams) =>
        this.onOnlineLobbyUpdate(lobby, localId, noticeKey, noticeParams),
      onGameState: (next) => this.onOnlineStateUpdated(next),
      onGameEvent: (ev) => this.onEngineEvent(ev),
      onError: (code) => this.onOnlineError(code),
      onDisconnected: () => this.onOnlineDisconnected()
    });

    this.state = this.engine.getState();
    this.syncLocalTimer(this.state);
    this.sound.setMuted(this.state.settings.muted);
    this.bgm.setEnabled(this.state.settings.musicEnabled);
    this.bgm.setMuted(this.state.settings.muted);
    this.crtOverlay.classList.toggle('crt-on', this.state.settings.crtEnabled);

    this.bindRootEvents();
    this.render();
    this.startProgressLoop();
  }

  private escapeHtml(raw: string): string {
    return raw
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  private loadSavedPlayerName(): string {
    try {
      const saved = localStorage.getItem('kabul_online_name_v1');
      if (saved && saved.trim()) return saved.trim().slice(0, 14);
    } catch {
      // Ignore storage errors.
    }
    return '';
  }

  private savePlayerName(name: string): void {
    try {
      localStorage.setItem('kabul_online_name_v1', name.slice(0, 14));
    } catch {
      // Ignore storage errors.
    }
  }

  private getLocalPlayerId(): string {
    if (this.appMode === 'online' && this.onlineLocalPlayerId) {
      return this.onlineLocalPlayerId;
    }
    return 'human';
  }

  private mergeLocalPrefsIntoState(remote: GameState): GameState {
    const localSettings = this.engine.getState().settings;
    return {
      ...remote,
      settings: {
        ...remote.settings,
        language: localSettings.language,
        crtEnabled: localSettings.crtEnabled,
        muted: localSettings.muted,
        musicEnabled: localSettings.musicEnabled,
        cardBackColor: localSettings.cardBackColor
      }
    };
  }

  private onOnlineLobbyUpdate(
    lobby: RoomLobbyState,
    localId: string,
    noticeKey?: string,
    noticeParams?: Record<string, string | number>
  ): void {
    this.appMode = 'online';
    this.onlineConnecting = false;
    this.onlineError = '';
    this.onlineLobby = lobby;
    this.onlineLocalPlayerId = localId;

    const lang = this.engine.getState().settings.language;
    this.onlineNotice = noticeKey ? t(lang, noticeKey, noticeParams) : '';

    if (!lobby.inGame) {
      this.tutorial.resetTracking();
      this.showEmotePicker = false;
      this.state = {
        ...this.engine.getState(),
        phase: 'TITLE',
        roundNumber: lobby.roundNumber
      };
      this.shader.setMood('normal');
    }
    this.render();
  }

  private trackDiscardLanding(state: GameState): void {
    const topId = state.discardPile[state.discardPile.length - 1]?.id ?? null;
    if (state.phase === 'TITLE' || !topId) {
      this.lastTopDiscardId = topId;
      this.animateDiscardLand = false;
      return;
    }
    if (topId !== this.lastTopDiscardId) {
      this.lastTopDiscardId = topId;
      this.animateDiscardLand = true;
      if (this.discardLandTimer) clearTimeout(this.discardLandTimer);
      this.discardLandTimer = setTimeout(() => {
        this.animateDiscardLand = false;
        this.discardLandTimer = null;
        this.stageSlot.querySelector('[data-zone="discard"]')?.classList.remove('discard-land-pop');
      }, 280);
    }
  }

  private onOnlineStateUpdated(next: GameState): void {
    if (this.appMode !== 'online') return;
    const merged = this.mergeLocalPrefsIntoState(next);
    this.state = merged;
    this.trackDiscardLanding(merged);
    this.syncLocalTimer(merged);
    this.sound.setMuted(merged.settings.muted);
    this.bgm.setEnabled(merged.settings.musicEnabled);
    this.bgm.setMuted(merged.settings.muted);
    this.crtOverlay.classList.toggle('crt-on', merged.settings.crtEnabled);
    this.updateShaderMood(merged);
    this.render();
  }

  private mapOnlineError(code: string): string {
    const lang = this.engine.getState().settings.language;
    switch (code) {
      case 'room_not_found':
        return t(lang, 'online.err_not_found');
      case 'room_full':
        return t(lang, 'online.err_full');
      case 'match_in_progress':
        return t(lang, 'online.err_in_progress');
      case 'need_two_players':
        return t(lang, 'online.err_need_two');
      case 'room_too_small':
        return t(lang, 'online.err_too_small');
      default:
        return t(lang, 'online.err_connection');
    }
  }

  private onOnlineError(code: string): void {
    this.onlineConnecting = false;
    this.onlineError = this.mapOnlineError(code);
    this.render();
  }

  private onOnlineDisconnected(): void {
    this.onlineConnecting = false;
    this.onlineLobby = null;
    this.onlineLocalPlayerId = null;
    this.lastSentGaze = 'table';
    this.state = this.engine.getState();
    this.shader.setMood('normal');
    const lang = this.state.settings.language;
    this.onlineError = t(lang, 'online.err_disconnected');
    this.render();
  }

  private leaveOnlineRoom(clearError = true): void {
    this.onlineClient.leaveRoom();
    this.onlineLobby = null;
    this.onlineLocalPlayerId = null;
    this.onlineConnecting = false;
    this.onlineNotice = '';
    this.lastSentGaze = 'table';
    this.showEmotePicker = false;
    if (clearError) this.onlineError = '';
    this.engine.returnToTitle();
    this.state = this.engine.getState();
    this.shader.setMood('normal');
    this.render();
  }

  private onStateUpdated(next: GameState): void {
    this.state = next;
    this.trackDiscardLanding(next);
    this.syncLocalTimer(next);
    this.sound.setMuted(next.settings.muted);
    this.bgm.setEnabled(next.settings.musicEnabled);
    this.bgm.setMuted(next.settings.muted);
    this.crtOverlay.classList.toggle('crt-on', next.settings.crtEnabled);
    this.updateShaderMood(next);
    this.render();
    this.tutorial.evaluate(next);
  }

  private updateShaderMood(state: GameState): void {
    let mood: ShaderMood = 'normal';
    const localId = this.getLocalPlayerId();
    const totalCards = state.players.reduce((sum, p) => sum + p.hand.length, 0);
    const revealComplete =
      state.showdownModalReady ||
      (state.phase === 'SHOWDOWN' && state.showdownRevealedKeys.length >= totalCards);

    if (state.phase === 'SHOWDOWN' && state.showdownResult) {
      if (!revealComplete) {
        mood = 'kabul';
      } else if (state.showdownResult.winnerIds.includes(localId)) {
        mood = 'win';
      }
    } else if (state.kabulCallerId || state.phase === 'SHUFFLE_PENALTY') {
      mood = 'kabul';
    } else if (state.phase.startsWith('SKILL_')) {
      mood = 'skill';
    }
    this.shader.setMood(mood);
    this.bgm.setMood(mood === 'kabul' ? 'intense' : 'calm');
  }

  private onEngineEvent(ev: EngineEvent): void {
    switch (ev.type) {
      case 'sound':
        this.sound.handleSoundEvent(ev.name, ev.step);
        break;
      case 'shake':
        this.particles.triggerShake(ev.intensity, ev.hitstopMs ?? 0);
        break;
      case 'confetti': {
        const pt = this.getZoneCenter({ type: ev.burst === 'slam' ? 'discard' : 'center' });
        this.particles.spawnBurst(pt.x, pt.y, ev.burst);
        break;
      }
      case 'floating_text': {
        const pt = this.getZoneCenter(ev.text.target);
        this.particles.spawnFloatingText(pt.x, pt.y, ev.text.text, ev.text.tone);
        break;
      }
      case 'card_flight':
        this.animateCardFlight(ev.flight);
        break;
      case 'wrong_slash': {
        const pt = this.getZoneCenter(ev.target);
        this.particles.spawnWrongSlash(pt.x, pt.y, 54);
        break;
      }
      case 'showdown_climax': {
        const localId = this.getLocalPlayerId();
        if (ev.winnerIds.includes(localId)) {
          this.sound.playWin();
          const pt = this.getZoneCenter({ type: 'center' });
          this.particles.spawnBurst(pt.x, pt.y, 'win');
        } else {
          this.sound.playLose();
        }
        break;
      }
      case 'shuffle_riffle':
        this.shuffleAnimNonce++;
        break;
      case 'quick_emote':
        this.spawnEmoteBubble(ev.playerId, ev.emote);
        break;
      case 'stat_record':
        if (this.appMode === 'online' && ev.stat.playerId === this.onlineLocalPlayerId) {
          this.onlineStats = applyStatDelta(this.onlineStats, ev.stat);
          saveStats('online', this.onlineStats);
        }
        break;
      default:
        break;
    }
  }

  private getZoneCenter(target: {
    type: 'center' | 'discard' | 'player' | 'card' | 'deck' | 'drawn' | 'hand';
    playerId?: string;
    slotIndex?: number;
  }): { x: number; y: number } {
    let selector = '';
    if (target.type === 'deck') selector = '[data-zone="deck"]';
    else if (target.type === 'discard') selector = '[data-zone="discard"]';
    else if (target.type === 'drawn') {
      if (this.stageSlot.querySelector('[data-zone="drawn"]')) {
        selector = '[data-zone="drawn"]';
      } else if (target.playerId && this.stageSlot.querySelector(`[data-drawn-owner="${target.playerId}"]`)) {
        selector = `[data-drawn-owner="${target.playerId}"]`;
      } else if (target.playerId) {
        selector = `[data-player-box="${target.playerId}"]`;
      }
    } else if (target.type === 'player' && target.playerId) {
      selector = `[data-player-box="${target.playerId}"]`;
    } else if (
      (target.type === 'card' || target.type === 'hand') &&
      target.playerId !== undefined &&
      target.slotIndex !== undefined
    ) {
      selector = `[data-card-key="${target.playerId}:${target.slotIndex}"]`;
    }

    if (selector) {
      const el = this.stageSlot.querySelector(selector);
      if (el) {
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
    }
    return { x: window.innerWidth / 2, y: window.innerHeight * 0.45 };
  }

  private animateCardFlight(flight: CardFlightEvent): void {
    const fromPt = this.getZoneCenter(flight.fromZone);

    const ghost = document.createElement('div');
    ghost.className = 'card-slot flying-card';
    ghost.style.left = `${fromPt.x}px`;
    ghost.style.top = `${fromPt.y}px`;
    ghost.style.transitionDuration = `${flight.durationMs}ms`;
    ghost.innerHTML = `<div class="card-inner">${
      flight.faceUp
        ? renderCardFaceHtml(flight.card, false)
        : renderCardBackHtml(false, 'default', this.state.settings.cardBackColor)
    }</div>`;
    this.flightLayer.appendChild(ghost);

    requestAnimationFrame(() => {
      const toPt = this.getZoneCenter(flight.toZone);
      const dx = toPt.x - fromPt.x;
      const dy = toPt.y - fromPt.y;
      ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(0.96) rotate(${
        dx >= 0 ? 7 : -7
      }deg)`;
    });

    setTimeout(() => {
      ghost.remove();
    }, flight.durationMs + 60);
  }

  private spawnEmoteBubble(playerId: string, emote: QuickEmoteId): void {
    const icon = QUICK_EMOTES.find((item) => item.id === emote)?.icon;
    if (!icon) return;

    const modalAnchor = this.modalSlot.querySelector<HTMLElement>(
      `[data-showdown-player="${playerId}"]`
    );
    const tableAnchor = this.stageSlot.querySelector<HTMLElement>(
      `[data-player-box="${playerId}"]`
    );
    const anchor = modalAnchor ?? tableAnchor;

    let x = window.innerWidth / 2;
    let y = window.innerHeight * 0.45;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      x = rect.left + rect.width / 2;
      y = Math.max(46, rect.top - 6);
    }

    const clampedX = Math.min(window.innerWidth - 44, Math.max(44, x));
    const bubble = document.createElement('div');
    bubble.className = 'emote-bubble';
    bubble.textContent = icon;
    bubble.style.left = `${clampedX}px`;
    bubble.style.top = `${y}px`;
    this.flightLayer.appendChild(bubble);

    setTimeout(() => {
      bubble.remove();
    }, 2150);
  }

  private syncLocalTimer(state: GameState): void {
    const p = state.phase;
    const total = p === 'INITIAL_PEEK' ? state.initialPeekDurationMs : state.slamDurationMs;
    if ((p !== 'INITIAL_PEEK' && p !== 'SLAM_WINDOW') || total <= 0) {
      this.timerPhase = 'NONE';
      this.timerDeadlinePerf = 0;
      this.timerDurationMs = 1;
      this.timerFrozenRemainingMs = 0;
      return;
    }

    const remaining = p === 'INITIAL_PEEK' ? state.initialPeekRemainingMs : state.slamRemainingMs;

    this.timerDurationMs = Math.max(1, total);

    if (state.tutorialPaused) {
      this.timerFrozenRemainingMs = Math.max(0, Math.min(this.timerDurationMs, remaining));
      this.timerDeadlinePerf = 0;
      this.timerPhase = p;
      return;
    }

    const nowPerf = performance.now();
    const wasPaused = this.timerPhase === p && this.timerDeadlinePerf === 0;
    const isFreshWindow = this.timerPhase !== p || remaining >= this.timerDurationMs - 90;

    if (isFreshWindow || wasPaused) {
      this.timerPhase = p;
      this.timerFrozenRemainingMs = 0;
      this.timerDeadlinePerf = nowPerf + Math.max(0, remaining);
      return;
    }

    // Keep monotonic local RAF progress; only adjust on meaningful drift (> 240ms).
    const currentLocalRem = Math.max(0, this.timerDeadlinePerf - nowPerf);
    if (Math.abs(currentLocalRem - remaining) > 240) {
      this.timerDeadlinePerf = nowPerf + Math.max(0, remaining);
    }
    this.timerFrozenRemainingMs = 0;
  }

  private getLocalTimerState(): { ratio: number; remainingMs: number } {
    const p = this.state.phase;
    if (p !== 'INITIAL_PEEK' && p !== 'SLAM_WINDOW') {
      return { ratio: 0, remainingMs: 0 };
    }
    const total = Math.max(1, this.timerDurationMs);
    const remainingMs = this.state.tutorialPaused
      ? Math.max(0, this.timerFrozenRemainingMs)
      : Math.max(0, this.timerDeadlinePerf - performance.now());
    const ratio = Math.max(0, Math.min(1, remainingMs / total));
    return { ratio, remainingMs };
  }

  private startProgressLoop(): void {
    const tick = (): void => {
      const fill = this.stageSlot.querySelector<HTMLElement>('[data-timer-fill]');
      const secsEl = this.stageSlot.querySelector<HTMLElement>('[data-timer-secs]');
      if (fill) {
        const { ratio, remainingMs } = this.getLocalTimerState();
        fill.style.transform = `scaleX(${ratio.toFixed(4)})`;
        if (secsEl) {
          const unit = this.state.settings.language === 'en' ? 's' : 'd';
          const nextText = `${Math.ceil(remainingMs / 1000)}${unit}`;
          if (secsEl.textContent !== nextText) {
            secsEl.textContent = nextText;
          }
        }
      }
      this.progressRafId = requestAnimationFrame(tick);
    };
    this.progressRafId = requestAnimationFrame(tick);
  }

  destroy(): void {
    cancelAnimationFrame(this.progressRafId);
    this.bgm.destroy();
  }

  private spawnButtonRipple(el: HTMLElement, ev: MouseEvent): void {
    const rect = el.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'btn-ripple';
    const size = Math.max(rect.width, rect.height) * 1.1;
    const x = ev.clientX ? ev.clientX - rect.left : rect.width / 2;
    const y = ev.clientY ? ev.clientY - rect.top : rect.height / 2;
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${x - size / 2}px`;
    ripple.style.top = `${y - size / 2}px`;
    el.appendChild(ripple);
    setTimeout(() => ripple.remove(), 440);
  }

  private playUiActionSound(action: string): void {
    if (
      action === 'open-menu' ||
      action === 'close-menu' ||
      action === 'toggle-menu' ||
      action === 'toggle-info' ||
      action === 'open-rules' ||
      action === 'close-rules' ||
      action === 'toggle-crt' ||
      action === 'toggle-mute' ||
      action === 'toggle-music' ||
      action === 'draw-deck' ||
      action === 'call-kabul' ||
      action === 'card-click' ||
      action === 'shuffle-click' ||
      action === 'deal-cards' ||
      action === 'queen-swap' ||
      action === 'ready-peek' ||
      action === 'send-emote' ||
      action === 'next-round'
    ) {
      return;
    }
    this.sound.playUiClick();
  }

  private handleInvalidTableClick(el: HTMLElement): void {
    if (this.showPauseMenu || this.showRulesModal || this.state.tutorialPaused) return;
    const p = this.state.phase;
    if (
      p === 'TITLE' ||
      p === 'FIRST_TURN_TOSS' ||
      p === 'DEALING' ||
      p === 'INITIAL_PEEK' ||
      p === 'SHOWDOWN' ||
      p === 'SHUFFLE_PENALTY'
    ) {
      return;
    }

    const cardEl = el.closest<HTMLElement>('.card-slot, .pile-empty');
    if (!cardEl || !this.stageSlot.contains(cardEl)) return;
    if (cardEl.classList.contains('clickable') || cardEl.classList.contains('showcase-card')) return;
    if (cardEl.closest('.drawn-spotlight, .peek-compare-box')) return;

    const rect = cardEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    this.particles.spawnWrongSlash(cx, cy, Math.min(54, Math.max(36, rect.width * 0.55)));
    this.sound.playWrongSoft();

    cardEl.classList.remove('card-wrong-shake');
    void cardEl.offsetWidth;
    cardEl.classList.add('card-wrong-shake');
    setTimeout(() => cardEl.classList.remove('card-wrong-shake'), 300);
  }

  private bindRootEvents(): void {
    this.root.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      if (inp.dataset.input === 'player-name') {
        this.onlineNameInput = inp.value.slice(0, 14);
        this.savePlayerName(this.onlineNameInput);
      } else if (inp.dataset.input === 'room-code') {
        const clean = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        this.onlineCodeInput = clean;
        if (inp.value !== clean) inp.value = clean;
      }
    });

    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const inp = e.target as HTMLElement;
      if (inp.dataset?.input === 'player-name' || inp.dataset?.input === 'room-code') {
        e.preventDefault();
        if (this.onlineEntryTab === 'create') {
          this.handleAction('online-create', inp);
        } else {
          this.handleAction('online-join', inp);
        }
      }
    });

    this.root.addEventListener('pointerdown', () => {
      this.sound.unlock();
      this.bgm.unlockAndSync();
    });

    this.root.addEventListener('click', (e) => {
      this.sound.unlock();
      this.bgm.unlockAndSync();
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!target) {
        if (this.showEmotePicker && !(e.target as HTMLElement).closest('.emote-dock')) {
          this.showEmotePicker = false;
          this.render();
          return;
        }
        this.handleInvalidTableClick(e.target as HTMLElement);
        return;
      }
      const action = target.dataset.action;
      if (!action || action === 'noop') return;

      const control = (e.target as HTMLElement).closest<HTMLElement>(
        '.btn, .switch-btn, .back-swatch, .seg-btn, .drawer-link-row'
      );
      if (control && !control.hasAttribute('disabled')) {
        this.spawnButtonRipple(control, e);
      }
      this.playUiActionSound(action);
      this.handleAction(action, target);
    });

    this.root.addEventListener('pointerover', (e) => {
      const control = (e.target as HTMLElement).closest<HTMLElement>(
        '.btn:not(:disabled), .switch-btn, .back-swatch, .seg-btn, .drawer-link-row, .hamburger-btn, .info-corner-btn'
      );
      if (!control) {
        this.lastHoveredControl = null;
        return;
      }
      if (control === this.lastHoveredControl) return;
      this.lastHoveredControl = control;
      const now = performance.now();
      if (now - this.lastHoverAt >= 75) {
        this.lastHoverAt = now;
        this.sound.playHover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.showRulesModal) {
        this.closeRulesModal();
      } else if (this.showPauseMenu) {
        this.closeMenu();
      } else if (this.state.phase !== 'TITLE') {
        this.openMenu();
      }
    });

    document.addEventListener('pointermove', (e) => {
      const nxScreen = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 4.4;
      const nyScreen = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 3.2;
      this.root.style.setProperty('--eye-x', `${nxScreen.toFixed(2)}px`);
      this.root.style.setProperty('--eye-y', `${nyScreen.toFixed(2)}px`);

      if (
        this.appMode === 'online' &&
        this.onlineLobby?.inGame &&
        (this.state.phase === 'TURN_CHOOSE' ||
          this.state.phase === 'DRAWN_DECISION' ||
          this.state.phase === 'SLAM_WINDOW')
      ) {
        const el = e.target as HTMLElement | null;
        let nextGaze: Player['gazeTarget'] = 'table';
        if (el?.closest('[data-zone="deck"]')) nextGaze = 'deck';
        else if (el?.closest('[data-zone="discard"]')) nextGaze = 'discard';
        else if (el?.closest('.bottom-human')) nextGaze = 'hand';
        else if (el?.closest('.opponents-bar')) nextGaze = 'opponent';

        const now = Date.now();
        if (nextGaze !== this.lastSentGaze && now - this.lastGazeSentAt >= 450) {
          this.lastSentGaze = nextGaze;
          this.lastGazeSentAt = now;
          this.onlineClient.sendAction({ kind: 'gaze', gaze: nextGaze });
        }
      }

      const cardEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        '.card-slot.clickable, .showcase-card'
      );
      if (!cardEl) return;
      const rect = cardEl.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
      cardEl.style.setProperty('--rx', `${(-ny * 18).toFixed(1)}deg`);
      cardEl.style.setProperty('--ry', `${(nx * 20).toFixed(1)}deg`);
      cardEl.style.setProperty('--glare-x', `${((nx + 0.5) * 100).toFixed(0)}%`);
      cardEl.style.setProperty('--glare-y', `${((ny + 0.5) * 100).toFixed(0)}%`);
    });

    this.root.addEventListener('pointerout', (e) => {
      const cardEl = (e.target as HTMLElement).closest<HTMLElement>(
        '.card-slot.clickable, .showcase-card'
      );
      if (!cardEl) return;
      cardEl.style.removeProperty('--rx');
      cardEl.style.removeProperty('--ry');
    });
  }

  private triggerSavedBadge(): void {
    this.showSavedBadge = true;
    if (this.savedBadgeTimer) clearTimeout(this.savedBadgeTimer);
    const pill = this.modalSlot.querySelector<HTMLElement>('.saved-pill');
    if (pill) {
      pill.classList.add('is-visible');
    }
    this.savedBadgeTimer = setTimeout(() => {
      this.showSavedBadge = false;
      this.savedBadgeTimer = null;
      const p = this.modalSlot.querySelector<HTMLElement>('.saved-pill');
      p?.classList.remove('is-visible');
    }, 1400);
  }

  private openMenu(): void {
    this.showPauseMenu = true;
    this.confirmQuit = false;
    this.drawerAnimatedIn = false;
    if (this.state.phase !== 'TITLE') {
      this.engine.setPauseReason('menu', true);
    }
    this.sound.playMenuOpen();
    this.render();
  }

  private closeMenu(): void {
    this.showPauseMenu = false;
    this.confirmQuit = false;
    this.drawerAnimatedIn = false;
    this.engine.setPauseReason('menu', false);
    this.sound.playMenuClose();
    this.render();
    this.tutorial.evaluate(this.engine.getState());
  }

  private openRulesModal(): void {
    this.showPauseMenu = false;
    this.confirmQuit = false;
    this.drawerAnimatedIn = false;
    this.showRulesModal = true;
    if (this.state.phase !== 'TITLE') {
      this.engine.setPauseReason('menu', true);
    }
    this.sound.playMenuOpen();
    this.render();
  }

  private closeRulesModal(): void {
    this.showRulesModal = false;
    this.engine.setPauseReason('menu', false);
    this.sound.playMenuClose();
    this.render();
    this.tutorial.evaluate(this.engine.getState());
  }

  private syncLocalPrefsAfterChange(): void {
    const localSettings = this.engine.getState().settings;
    if (this.appMode === 'online') {
      this.state = this.mergeLocalPrefsIntoState(this.state);
      this.sound.setMuted(localSettings.muted);
      this.bgm.setEnabled(localSettings.musicEnabled);
      this.bgm.setMuted(localSettings.muted);
      this.crtOverlay.classList.toggle('crt-on', localSettings.crtEnabled);
      this.render();
    }
  }

  private handleAction(action: string, el: HTMLElement): void {
    if (action !== 'toggle-emote-picker' && action !== 'send-emote') {
      this.showEmotePicker = false;
    }
    switch (action) {
      case 'toggle-menu':
        if (this.showPauseMenu) {
          this.closeMenu();
        } else {
          this.showRulesModal = false;
          this.openMenu();
        }
        break;
      case 'toggle-info':
        if (this.showRulesModal) {
          this.closeRulesModal();
        } else {
          this.openRulesModal();
        }
        break;
      case 'open-menu':
        this.openMenu();
        break;
      case 'close-menu':
        this.closeMenu();
        break;
      case 'set-lang': {
        const lang = el.dataset.lang === 'en' ? 'en' : 'id';
        if (lang !== this.state.settings.language) {
          this.engine.updateSettings({ language: lang });
          this.syncLocalPrefsAfterChange();
          this.triggerSavedBadge();
        }
        break;
      }
      case 'toggle-lang':
        this.engine.updateSettings({
          language: this.state.settings.language === 'id' ? 'en' : 'id'
        });
        this.syncLocalPrefsAfterChange();
        this.triggerSavedBadge();
        break;
      case 'toggle-crt': {
        const nextCrt = !this.state.settings.crtEnabled;
        if (nextCrt) this.sound.playToggleOn();
        else this.sound.playToggleOff();
        this.engine.updateSettings({ crtEnabled: nextCrt });
        this.syncLocalPrefsAfterChange();
        this.triggerSavedBadge();
        break;
      }
      case 'toggle-mute': {
        const nextMuted = !this.state.settings.muted;
        if (!nextMuted) {
          this.sound.setMuted(false);
          this.sound.playToggleOn();
        } else {
          this.sound.playToggleOff();
        }
        this.bgm.setMuted(nextMuted);
        if (!nextMuted) this.bgm.unlockAndSync();
        this.engine.updateSettings({ muted: nextMuted });
        this.syncLocalPrefsAfterChange();
        this.triggerSavedBadge();
        break;
      }
      case 'toggle-music': {
        const nextMusic = !this.state.settings.musicEnabled;
        if (nextMusic) {
          this.sound.playToggleOn();
          this.bgm.setEnabled(true);
          this.bgm.unlockAndSync();
        } else {
          this.sound.playToggleOff();
          this.bgm.setEnabled(false);
        }
        this.engine.updateSettings({ musicEnabled: nextMusic });
        this.syncLocalPrefsAfterChange();
        this.triggerSavedBadge();
        break;
      }
      case 'set-card-back': {
        const color = el.dataset.color === 'blue' ? 'blue' : 'red';
        this.engine.updateSettings({ cardBackColor: color });
        this.syncLocalPrefsAfterChange();
        this.triggerSavedBadge();
        break;
      }
      case 'open-rules':
        this.openRulesModal();
        break;
      case 'close-rules':
        this.closeRulesModal();
        break;
      case 'noop':
        break;
      case 'replay-tutorial':
        this.showPauseMenu = false;
        this.showRulesModal = false;
        this.confirmQuit = false;
        this.drawerAnimatedIn = false;
        this.engine.setPauseReason('menu', false);
        if (this.appMode === 'online') break;
        if (this.state.phase === 'TITLE') {
          this.engine.updateSettings({ tutorialCompleted: false });
          this.engine.startNewMatch();
        } else {
          this.renderModal();
          this.tutorial.replay();
        }
        break;
      case 'set-app-mode': {
        const nextMode = el.dataset.mode === 'online' ? 'online' : 'solo';
        if (this.appMode !== nextMode) {
          if (this.appMode === 'online' && this.onlineLobby) {
            this.leaveOnlineRoom();
          }
          this.appMode = nextMode;
          this.onlineError = '';
          this.onlineNotice = '';
          this.state = this.engine.getState();
          this.render();
        }
        break;
      }
      case 'set-online-tab': {
        const tab = el.dataset.tab === 'join' ? 'join' : 'create';
        if (this.onlineEntryTab !== tab) {
          this.onlineEntryTab = tab;
          this.onlineError = '';
          this.render();
        }
        break;
      }
      case 'online-create': {
        const fallbackName = this.state.settings.language === 'en' ? 'Player 1' : 'Pemain 1';
        const name = (this.onlineNameInput || fallbackName).trim().slice(0, 14);
        this.onlineConnecting = true;
        this.onlineError = '';
        this.appMode = 'online';
        this.render();
        const s = this.engine.getState().settings;
        this.onlineClient.createRoom(name, s.playerCount, s.speed);
        break;
      }
      case 'online-join': {
        const code = this.onlineCodeInput.trim().toUpperCase();
        if (!code) {
          this.onlineError = t(this.state.settings.language, 'online.err_not_found');
          this.render();
          break;
        }
        const fallbackName = this.state.settings.language === 'en' ? 'Guest' : 'Tamu';
        const name = (this.onlineNameInput || fallbackName).trim().slice(0, 14);
        this.onlineConnecting = true;
        this.onlineError = '';
        this.appMode = 'online';
        this.render();
        this.onlineClient.joinRoom(code, name);
        break;
      }
      case 'lobby-set-players': {
        const count = Number(el.dataset.count) as 2 | 3 | 4;
        if (count === 2 || count === 3 || count === 4) {
          this.onlineClient.updateRoomSettings({ maxPlayers: count });
        }
        break;
      }
      case 'lobby-set-speed': {
        const spd = el.dataset.speed === 'fast' ? 'fast' : 'normal';
        this.onlineClient.updateRoomSettings({ speed: spd });
        break;
      }
      case 'lobby-copy-code': {
        const code = this.onlineLobby?.code;
        if (!code) break;
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(code);
        }
        this.copiedCode = true;
        if (this.copiedTimer) clearTimeout(this.copiedTimer);
        this.render();
        this.copiedTimer = setTimeout(() => {
          this.copiedCode = false;
          this.copiedTimer = null;
          this.render();
        }, 1500);
        break;
      }
      case 'lobby-start':
        this.onlineError = '';
        this.onlineClient.startMatch();
        break;
      case 'lobby-leave':
        this.leaveOnlineRoom();
        break;
      case 'return-lobby':
        this.onlineClient.sendAction({ kind: 'return_lobby' });
        break;
      case 'set-players': {
        const count = Number(el.dataset.count) as 2 | 3 | 4;
        if (count === 2 || count === 3 || count === 4) {
          this.engine.updateSettings({ playerCount: count });
          if (this.appMode === 'online' && !this.onlineLobby) {
            this.state = this.engine.getState();
            this.render();
          }
        }
        break;
      }
      case 'set-speed': {
        const spd = el.dataset.speed === 'fast' ? 'fast' : 'normal';
        this.engine.updateSettings({ speed: spd });
        if (this.appMode === 'online' && !this.onlineLobby) {
          this.state = this.engine.getState();
          this.render();
        } else {
          this.syncLocalPrefsAfterChange();
        }
        this.triggerSavedBadge();
        break;
      }
      case 'request-quit':
        if (!this.confirmQuit) {
          this.confirmQuit = true;
          this.renderModal();
        } else {
          this.showPauseMenu = false;
          this.confirmQuit = false;
          this.drawerAnimatedIn = false;
          if (this.appMode === 'online') {
            this.leaveOnlineRoom();
          } else {
            this.tutorial.resetTracking();
            this.engine.returnToTitle();
          }
        }
        break;
      case 'start-game':
        this.appMode = 'solo';
        this.showPauseMenu = false;
        this.confirmQuit = false;
        this.drawerAnimatedIn = false;
        this.engine.startNewMatch();
        break;
      case 'return-title':
        this.showPauseMenu = false;
        this.confirmQuit = false;
        this.drawerAnimatedIn = false;
        this.showRulesModal = false;
        this.showEmotePicker = false;
        if (this.appMode === 'online') {
          this.leaveOnlineRoom();
        } else {
          this.tutorial.resetTracking();
          this.engine.returnToTitle();
        }
        break;
      case 'ready-peek':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'ready_peek' });
        else this.engine.finishInitialPeek();
        break;
      case 'draw-deck':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'draw_deck' });
        else this.engine.humanDrawFromDeck();
        break;
      case 'call-kabul':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'call_kabul' });
        else this.engine.humanCallKabul();
        break;
      case 'discard-drawn':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'discard_drawn' });
        else this.engine.humanDiscardDrawn();
        break;
      case 'close-skill-peek':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'close_skill_peek' });
        else this.engine.humanCloseSkillPeek();
        break;
      case 'queen-swap':
        if (this.appMode === 'online') {
          this.onlineClient.sendAction({ kind: 'queen_decide', shouldSwap: true });
        } else {
          this.engine.humanChooseQueenSwap(true);
        }
        break;
      case 'queen-keep':
        if (this.appMode === 'online') {
          this.onlineClient.sendAction({ kind: 'queen_decide', shouldSwap: false });
        } else {
          this.engine.humanChooseQueenSwap(false);
        }
        break;
      case 'skip-slam':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'skip_slam' });
        else this.engine.skipSlamWindow();
        break;
      case 'skip-showdown':
        if (this.appMode === 'solo') this.engine.skipShowdownReveal();
        break;
      case 'shuffle-click':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'shuffle_click' });
        else this.engine.performShuffleClick();
        break;
      case 'deal-cards':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'deal_cards' });
        else this.engine.finishShuffleAndDeal();
        break;
      case 'next-round':
        if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'next_round' });
        else this.engine.markNextRoundReady('human');
        break;
      case 'toggle-emote-picker':
        this.showEmotePicker = !this.showEmotePicker;
        this.render();
        break;
      case 'send-emote': {
        const rawEmote = el.dataset.emote as QuickEmoteId | undefined;
        if (!rawEmote || !QUICK_EMOTES.some((item) => item.id === rawEmote)) break;
        const now = Date.now();
        if (now - this.lastLocalEmoteAt < 1200) break;
        this.lastLocalEmoteAt = now;
        this.showEmotePicker = false;
        if (this.appMode === 'online') {
          this.onlineClient.sendAction({ kind: 'quick_emote', emote: rawEmote });
          this.render();
        } else {
          this.engine.triggerQuickEmote('human', rawEmote);
        }
        break;
      }
      case 'card-click': {
        const ownerId = el.dataset.ownerId;
        const slotIndex = Number(el.dataset.slotIndex);
        if (!ownerId || Number.isNaN(slotIndex)) return;
        this.handleCardClick(ownerId, slotIndex);
        break;
      }
    }
  }

  private handleCardClick(ownerId: string, slotIndex: number): void {
    const p = this.state.phase;
    const localId = this.getLocalPlayerId();
    const isLocalTurn = this.state.players[this.state.currentPlayerIndex]?.id === localId;

    if (p === 'INITIAL_PEEK' && ownerId === localId) {
      if (this.appMode === 'online') {
        this.onlineClient.sendAction({ kind: 'pick_initial_peek', slotIndex });
      } else {
        this.engine.pickInitialPeekCard(slotIndex);
      }
      return;
    }

    if (p === 'SLAM_WINDOW' && ownerId === localId) {
      if (this.appMode === 'online') this.onlineClient.sendAction({ kind: 'slam', slotIndex });
      else this.engine.attemptSlam(localId, slotIndex);
      return;
    }

    if (!isLocalTurn) return;

    if (p === 'DRAWN_DECISION' && ownerId === localId) {
      if (this.appMode === 'online') {
        this.onlineClient.sendAction({ kind: 'swap_slot', slotIndex });
      } else {
        this.engine.humanSwapDrawnWithSlot(slotIndex);
      }
      return;
    }

    if (
      p === 'SKILL_PEEK_SELF' ||
      p === 'SKILL_SPY_OTHER' ||
      p === 'SKILL_J_SELF' ||
      p === 'SKILL_J_OTHER' ||
      p === 'SKILL_Q_SELF' ||
      p === 'SKILL_Q_OTHER'
    ) {
      if (this.appMode === 'online') {
        this.onlineClient.sendAction({ kind: 'skill_select', ownerId, slotIndex });
      } else {
        this.engine.humanSelectCardForSkill(ownerId, slotIndex);
      }
    }
  }

  // ---- Rendering ----

  private getShowdownMountKey(lang: GameState['settings']['language']): string | null {
    if (
      this.state.phase === 'SHOWDOWN' &&
      Boolean(this.state.showdownResult) &&
      this.state.showdownModalReady &&
      !this.showPauseMenu &&
      !this.showRulesModal
    ) {
      return `${this.state.roundNumber}:${lang}:${this.appMode}:${this.onlineLobby?.hostId ?? ''}`;
    }
    return null;
  }

  private render(): void {
    const lang = this.state.settings.language;
    const showdownKey = this.getShowdownMountKey(lang);
    const canPatchShowdownInPlace = Boolean(
      showdownKey &&
        this.showdownMountedKey === showdownKey &&
        this.modalSlot.querySelector('.showdown-modal-panel')
    );
    if (canPatchShowdownInPlace) {
      this.patchShowdownReadyState(lang);
      return;
    }

    this.topBarSlot.innerHTML = this.renderFloatingCorners(lang);

    if (this.appMode === 'online' && this.onlineLobby && !this.onlineLobby.inGame) {
      this.stageSlot.innerHTML = this.renderOnlineLobby(lang);
    } else if (this.state.phase === 'TITLE') {
      this.stageSlot.innerHTML = this.renderTitleScreen(lang);
    } else {
      this.stageSlot.innerHTML = this.renderTable(lang);
    }

    this.renderModal();
  }

  private renderModal(): void {
    const lang = this.state.settings.language;
    if (this.showPauseMenu) {
      this.showdownMountedKey = null;
      this.showdownReadySeen.clear();
      this.showdownActionsSignature = '';
      this.modalSlot.innerHTML = this.renderPauseMenuModal(lang);
      this.drawerAnimatedIn = true;
    } else if (this.showRulesModal) {
      this.showdownMountedKey = null;
      this.showdownReadySeen.clear();
      this.showdownActionsSignature = '';
      this.modalSlot.innerHTML = this.renderRulesModal(lang);
    } else if (this.state.phase === 'FIRST_TURN_TOSS' && this.state.firstTurnToss) {
      this.showdownMountedKey = null;
      this.showdownReadySeen.clear();
      this.showdownActionsSignature = '';
      this.modalSlot.innerHTML = this.renderCoinTossModal(lang);
    } else if (this.state.phase === 'SHUFFLE_PENALTY') {
      this.showdownMountedKey = null;
      this.showdownReadySeen.clear();
      this.showdownActionsSignature = '';
      this.modalSlot.innerHTML = this.renderShuffleModal(lang);
    } else if (
      this.state.phase === 'SHOWDOWN' &&
      this.state.showdownResult &&
      this.state.showdownModalReady
    ) {
      const showdownKey = this.getShowdownMountKey(lang);
      if (
        showdownKey &&
        this.showdownMountedKey === showdownKey &&
        this.modalSlot.querySelector('.showdown-modal-panel')
      ) {
        this.patchShowdownReadyState(lang);
      } else {
        this.modalSlot.innerHTML = this.renderShowdownModal(lang);
        this.showdownMountedKey = showdownKey;
        this.showdownReadySeen = new Set(this.state.nextRoundReadyIds ?? []);
        this.showdownActionsSignature = this.getShowdownActionsSignature();
      }
    } else {
      this.showdownMountedKey = null;
      this.showdownReadySeen.clear();
      this.showdownActionsSignature = '';
      this.modalSlot.innerHTML = '';
    }
  }

  /**
   * Minimal floating corner controls over the open table/title background:
   * - Top-left: circular `(i)` Info & Tutorial button (+ live Kabul/Paused alert chips in-game)
   * - Top-right: 3-bar Hamburger button opening the Settings Drawer
   */
  private renderFloatingCorners(lang: GameState['settings']['language']): string {
    const inOnlineLobby = this.appMode === 'online' && Boolean(this.onlineLobby) && !this.onlineLobby?.inGame;
    const inGame = this.state.phase !== 'TITLE' && !inOnlineLobby;
    const kabulChip =
      inGame &&
      this.state.kabulCallerId &&
      this.state.phase !== 'SHOWDOWN' &&
      this.state.phase !== 'SHUFFLE_PENALTY'
        ? `<span class="kabul-banner-chip">${t(lang, 'hud.kabul_active', {
            turns: Math.max(0, this.state.finalTurnsRemaining)
          })}</span>`
        : '';
    const pausedChip =
      inGame && this.appMode === 'solo' && this.state.tutorialPaused
        ? `<span class="paused-chip">${t(lang, 'hud.paused')}</span>`
        : '';

    const infoOpen = this.showRulesModal;
    const leftCorner = `
      <div class="floating-hud-left">
        <button class="info-corner-btn ${infoOpen ? 'is-open' : ''}" data-action="toggle-info" aria-label="${t(lang, 'hud.info')}" aria-expanded="${infoOpen}" title="${t(lang, 'hud.info')}">
          <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2.3"/>
            <circle cx="12" cy="7.5" r="1.45" fill="currentColor"/>
            <line x1="12" y1="11" x2="12" y2="16.8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
          </svg>
        </button>
        ${kabulChip}
        ${pausedChip}
      </div>
    `;

    const menuOpen = this.showPauseMenu;

    return `
      ${leftCorner}
      <button class="hamburger-btn ${menuOpen ? 'is-open' : ''}" data-action="toggle-menu" aria-label="${t(lang, 'hud.menu')}" aria-expanded="${menuOpen}">
        <span class="hamburger-bar"></span>
        <span class="hamburger-bar"></span>
        <span class="hamburger-bar"></span>
      </button>
    `;
  }

  private renderTitleScreen(lang: GameState['settings']['language']): string {
    const s = this.engine.getState().settings;
    const isOnlineEntry = this.appMode === 'online';
    const st = isOnlineEntry ? this.onlineStats : this.state.stats;
    const activeBots = BOT_PROFILES.slice(0, s.playerCount - 1);

    const demoCards: Array<{ html: string; rot: string; y: string; delay: string }> = [
      {
        html: renderCardBackHtml(false, 'default', s.cardBackColor),
        rot: '-13deg',
        y: '14px',
        delay: '0s'
      },
      {
        html: renderCardFaceHtml({ id: 'demo-5d', suit: 'diamonds', rank: '5', humanKnown: true }),
        rot: '-4.5deg',
        y: '2px',
        delay: '0.25s'
      },
      {
        html: renderCardFaceHtml({ id: 'demo-ks', suit: 'spades', rank: 'K', humanKnown: true }),
        rot: '4.5deg',
        y: '2px',
        delay: '0.5s'
      },
      {
        html: renderCardFaceHtml({ id: 'demo-qh', suit: 'hearts', rank: 'Q', humanKnown: true }),
        rot: '13deg',
        y: '14px',
        delay: '0.75s'
      }
    ];

    const safeName = this.escapeHtml(this.onlineNameInput);
    const safeCode = this.escapeHtml(this.onlineCodeInput);

    const modeBodyHtml = !isOnlineEntry
      ? `
          <div class="title-setup-row">
            <div class="title-pill-group">
              <span class="title-pill-label">${t(lang, 'title.players_short')}</span>
              <div class="seg-control">
                ${([2, 3, 4] as const)
                  .map(
                    (n) =>
                      `<button class="seg-btn ${s.playerCount === n ? 'is-active' : ''}" data-action="set-players" data-count="${n}" aria-pressed="${s.playerCount === n}">${n}P</button>`
                  )
                  .join('')}
              </div>
            </div>

            <div class="title-pill-divider" aria-hidden="true"></div>

            <div class="title-pill-group">
              <span class="title-pill-label">${t(lang, 'title.speed')}</span>
              <div class="seg-control">
                <button class="seg-btn ${s.speed === 'normal' ? 'is-active' : ''}" data-action="set-speed" data-speed="normal" aria-pressed="${s.speed === 'normal'}">${t(lang, 'title.speed_normal')}</button>
                <button class="seg-btn ${s.speed === 'fast' ? 'is-active' : ''}" data-action="set-speed" data-speed="fast" aria-pressed="${s.speed === 'fast'}">${t(lang, 'title.speed_fast')}</button>
              </div>
            </div>
          </div>

          <div class="title-primary-action">
            <button class="btn btn-primary title-play-cta" data-action="start-game">${t(lang, 'title.play')}</button>
          </div>
        `
      : `
          <div class="online-form-wrap">
            <div class="online-subtabs seg-control">
              <button class="seg-btn ${this.onlineEntryTab === 'create' ? 'is-active' : ''}" data-action="set-online-tab" data-tab="create">${t(lang, 'online.tab_create')}</button>
              <button class="seg-btn ${this.onlineEntryTab === 'join' ? 'is-active' : ''}" data-action="set-online-tab" data-tab="join">${t(lang, 'online.tab_join')}</button>
            </div>

            <div class="online-fields-row">
              <label class="online-field">
                <span>${t(lang, 'online.name_label')}</span>
                <input class="online-input" type="text" maxlength="14" data-input="player-name" value="${safeName}" placeholder="${t(lang, 'online.name_placeholder')}" />
              </label>

              ${
                this.onlineEntryTab === 'join'
                  ? `<label class="online-field">
                       <span>${t(lang, 'online.code_label')}</span>
                       <input class="online-input online-code-input" type="text" maxlength="6" data-input="room-code" value="${safeCode}" placeholder="${t(lang, 'online.code_placeholder')}" />
                     </label>`
                  : `<div class="online-create-pills">
                       <div class="title-pill-group">
                         <span class="title-pill-label">${t(lang, 'title.players_short')}</span>
                         <div class="seg-control">
                           ${([2, 3, 4] as const)
                             .map(
                               (n) =>
                                 `<button class="seg-btn ${s.playerCount === n ? 'is-active' : ''}" data-action="set-players" data-count="${n}" aria-pressed="${s.playerCount === n}">${n}P</button>`
                             )
                             .join('')}
                         </div>
                       </div>
                       <div class="title-pill-group">
                         <span class="title-pill-label">${t(lang, 'title.speed')}</span>
                         <div class="seg-control">
                           <button class="seg-btn ${s.speed === 'normal' ? 'is-active' : ''}" data-action="set-speed" data-speed="normal" aria-pressed="${s.speed === 'normal'}">${t(lang, 'title.speed_normal')}</button>
                           <button class="seg-btn ${s.speed === 'fast' ? 'is-active' : ''}" data-action="set-speed" data-speed="fast" aria-pressed="${s.speed === 'fast'}">${t(lang, 'title.speed_fast')}</button>
                         </div>
                       </div>
                     </div>`
              }
            </div>

            ${
              this.onlineError
                ? `<div class="online-error-msg" role="alert">${this.escapeHtml(this.onlineError)}</div>`
                : ''
            }

            <div class="title-primary-action">
              ${
                this.onlineEntryTab === 'create'
                  ? `<button class="btn btn-gold title-play-cta" data-action="online-create" ${this.onlineConnecting ? 'disabled' : ''}>${
                      this.onlineConnecting ? t(lang, 'online.btn_connecting') : t(lang, 'online.btn_create')
                    }</button>`
                  : `<button class="btn btn-primary title-play-cta" data-action="online-join" ${this.onlineConnecting ? 'disabled' : ''}>${
                      this.onlineConnecting ? t(lang, 'online.btn_connecting') : t(lang, 'online.btn_join')
                    }</button>`
              }
            </div>
          </div>
        `;

    return `
      <main class="title-screen title-open-stage">
        <section class="title-center-stage">
          <div class="title-hero">
            <h1 class="title-logo">KABUL</h1>
            <p class="title-subtitle">${t(lang, 'app.subtitle')}</p>
          </div>

          <div class="title-card-fan" aria-hidden="true">
            ${demoCards
              .map(
                (dc) => `
                  <div class="showcase-card" style="--fan-rot: ${dc.rot}; --fan-y: ${dc.y}; --float-delay: ${dc.delay}">
                    <div class="card-inner">${dc.html}</div>
                  </div>
                `
              )
              .join('')}
          </div>

          <div class="title-mode-tabs seg-control">
            <button class="seg-btn ${!isOnlineEntry ? 'is-active' : ''}" data-action="set-app-mode" data-mode="solo">${t(lang, 'title.mode_solo')}</button>
            <button class="seg-btn ${isOnlineEntry ? 'is-active' : ''}" data-action="set-app-mode" data-mode="online">${t(lang, 'title.mode_online')}</button>
          </div>

          ${modeBodyHtml}
        </section>

        <footer class="title-bottom-dock">
          <div class="title-corner-left">
            ${
              !isOnlineEntry
                ? `
                  <div class="corner-eyebrow">${t(lang, 'title.opponents_label')}</div>
                  <div class="corner-bots-list">
                    ${activeBots
                      .map((b) => {
                        const info = getBotDescription(lang, b.personality);
                        return `
                          <div class="corner-bot-item" title="${info.desc}">
                            ${renderAvatarSvg(b.id, 'calm', b.personality)}
                            <div class="corner-bot-meta">
                              <div class="corner-bot-name">${b.name} <span>· ${info.tag}</span></div>
                              <div class="corner-bot-desc">${info.desc}</div>
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>`
                : `<div class="online-corner-note">${t(lang, 'online.human_only_note')}</div>`
            }
          </div>

          <div class="title-corner-right">
            <div class="corner-eyebrow">${t(lang, isOnlineEntry ? 'title.stats_online_label' : 'title.stats_solo_label')}</div>
            <div class="ticker-stats-row">
              <div class="ticker-stat"><span class="ticker-val">${st.roundsPlayed}</span><span class="ticker-lbl">${t(lang, 'title.stats_rounds')}</span></div>
              <div class="ticker-stat"><span class="ticker-val">${st.humanWins}</span><span class="ticker-lbl">${t(lang, 'title.stats_wins')}</span></div>
              <div class="ticker-stat"><span class="ticker-val">${st.kabulSuccesses}/${st.kabulCalls}</span><span class="ticker-lbl">${t(lang, 'title.stats_kabul')}</span></div>
              <div class="ticker-stat"><span class="ticker-val">${st.successfulSlams}</span><span class="ticker-lbl">${t(lang, 'title.stats_slams')}</span></div>
              <div class="ticker-stat"><span class="ticker-val">${st.bestScore ?? '-'}</span><span class="ticker-lbl">${t(lang, 'title.stats_best')}</span></div>
            </div>
          </div>
        </footer>
      </main>
    `;
  }

  private renderOnlineLobby(lang: GameState['settings']['language']): string {
    const lobby = this.onlineLobby!;
    const isHost = this.onlineLocalPlayerId === lobby.hostId;
    const canStart = isHost && lobby.members.length >= 2;

    const slotsHtml: string[] = [];
    for (let i = 0; i < lobby.maxPlayers; i++) {
      const m = lobby.members[i];
      if (m) {
        const isMe = m.id === this.onlineLocalPlayerId;
        slotsHtml.push(`
          <div class="lobby-seat-item ${isMe ? 'is-me' : ''}">
            <div class="lobby-seat-avatar">
              ${renderAvatarSvg(m.id, m.wins > 0 ? 'smirk' : 'calm', undefined)}
            </div>
            <div class="lobby-seat-info">
              <div class="lobby-seat-name">
                ${this.escapeHtml(m.name)}
                ${m.isHost ? `<span class="mini-badge mini-badge-gold">${t(lang, 'online.host_badge')}</span>` : ''}
              </div>
              <div class="lobby-seat-stats">${m.score} ${t(lang, 'showdown.pts')} · ${m.wins}W</div>
            </div>
          </div>
        `);
      } else {
        slotsHtml.push(`
          <div class="lobby-seat-empty">
            <span>${t(lang, 'online.waiting_seat')}</span>
          </div>
        `);
      }
    }

    const hostControlsHtml = isHost
      ? `
          <div class="title-setup-row">
            <div class="title-pill-group">
              <span class="title-pill-label">${t(lang, 'title.players_short')}</span>
              <div class="seg-control">
                ${([2, 3, 4] as const)
                  .map(
                    (n) =>
                      `<button class="seg-btn ${lobby.maxPlayers === n ? 'is-active' : ''}" data-action="lobby-set-players" data-count="${n}" ${
                        n < lobby.members.length ? 'disabled' : ''
                      }>${n}P</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="title-pill-divider" aria-hidden="true"></div>
            <div class="title-pill-group">
              <span class="title-pill-label">${t(lang, 'title.speed')}</span>
              <div class="seg-control">
                <button class="seg-btn ${lobby.speed === 'normal' ? 'is-active' : ''}" data-action="lobby-set-speed" data-speed="normal">${t(lang, 'title.speed_normal')}</button>
                <button class="seg-btn ${lobby.speed === 'fast' ? 'is-active' : ''}" data-action="lobby-set-speed" data-speed="fast">${t(lang, 'title.speed_fast')}</button>
              </div>
            </div>
          </div>
        `
      : '';

    return `
      <main class="online-lobby-stage">
        <div class="lobby-eyebrow">${t(lang, 'online.lobby_title')}</div>

        <div class="room-code-hero">
          <div class="room-code-label">${t(lang, 'online.code_label')}</div>
          <div class="room-code-row">
            <span class="room-code-value">${this.escapeHtml(lobby.code)}</span>
            <button class="btn btn-sm btn-gold" data-action="lobby-copy-code">
              ${this.copiedCode ? t(lang, 'online.copied_code') : t(lang, 'online.copy_code')}
            </button>
          </div>
          <div class="online-human-sub">${t(lang, 'online.human_only_note')}</div>
        </div>

        ${
          this.onlineNotice
            ? `<div class="status-cue">${this.escapeHtml(this.onlineNotice)}</div>`
            : ''
        }

        <div class="lobby-seats-grid">
          ${slotsHtml.join('')}
        </div>

        ${hostControlsHtml}

        ${
          this.onlineError
            ? `<div class="online-error-msg" role="alert">${this.escapeHtml(this.onlineError)}</div>`
            : ''
        }

        <div class="lobby-actions">
          ${
            isHost
              ? `<button class="btn btn-primary title-play-cta" data-action="lobby-start" ${canStart ? '' : 'disabled'}>${t(lang, 'online.btn_start_round')}</button>`
              : `<div class="action-hint">${t(lang, 'online.waiting_host_start')}</div>`
          }
          ${
            isHost && lobby.members.length < 2
              ? `<div class="action-hint">${t(lang, 'online.need_two_hint')}</div>`
              : ''
          }
          <button class="btn btn-sm" data-action="lobby-leave">${t(lang, 'online.btn_leave_lobby')}</button>
        </div>
      </main>
    `;
  }

  private renderTable(lang: GameState['settings']['language']): string {
    const localId = this.getLocalPlayerId();
    const rawIdx = this.state.players.findIndex((p) => p.id === localId);
    const localIdx = rawIdx >= 0 ? rawIdx : 0;
    const total = this.state.players.length;

    const localPlayer = this.state.players[localIdx]!;
    const opponents: Array<{ player: Player; realIdx: number }> = [];
    for (let offset = 1; offset < total; offset++) {
      const idx = (localIdx + offset) % total;
      opponents.push({ player: this.state.players[idx]!, realIdx: idx });
    }

    const isTwoPlayer = opponents.length === 1;
    const inhale = this.state.anticipation?.kind === 'kabul';
    const seatPositions: Array<'top' | 'left' | 'right'> =
      opponents.length === 1
        ? ['top']
        : opponents.length === 2
        ? ['left', 'right']
        : ['left', 'top', 'right'];

    const oppsHtml = opponents
      .map((entry, idx) =>
        this.renderOpponentSeat(
          entry.player,
          entry.realIdx,
          isTwoPlayer,
          seatPositions[idx] ?? 'top',
          lang,
          idx === 0
        )
      )
      .join('');

    return `
      <main class="play-stage players-${total} ${inhale ? 'stage-kabul-inhale' : ''}">
        <section class="opponents-bar opps-${opponents.length}">
          ${oppsHtml}
        </section>

        ${this.renderMiddleArena(lang)}

        <section class="bottom-human">
          <div class="bottom-left-chip">
            ${this.renderPlayerChip(localPlayer, lang)}
          </div>
          <div data-tutorial-target="human-hand">
            ${this.renderHandRow(localPlayer, localIdx, true, isTwoPlayer, lang)}
          </div>
          <div class="bottom-right-spacer">
            ${this.renderEmoteDock(lang)}
          </div>
        </section>
      </main>
    `;
  }

  private renderEmoteDock(lang: GameState['settings']['language']): string {
    if (this.state.phase === 'TITLE') return '';
    const pickerHtml = this.showEmotePicker
      ? `<div class="emote-picker-pop" role="menu">
           ${QUICK_EMOTES.map(
             (q) =>
               `<button class="emote-choice-btn" type="button" data-action="send-emote" data-emote="${q.id}" aria-label="${q.id}">${q.icon}</button>`
           ).join('')}
         </div>`
      : '';
    return `
      <div class="emote-dock">
        ${pickerHtml}
        <button class="emote-trigger-btn ${this.showEmotePicker ? 'is-open' : ''}" type="button" data-action="toggle-emote-picker" aria-label="${t(lang, 'emote.open_label')}" aria-expanded="${this.showEmotePicker}" title="${t(lang, 'emote.open_label')}">😊</button>
      </div>
    `;
  }

  private renderPlayerChip(player: Player, lang: GameState['settings']['language']): string {
    const activePlayer = this.state.players[this.state.currentPlayerIndex];
    const isActive =
      activePlayer?.id === player.id &&
      this.state.phase !== 'FIRST_TURN_TOSS' &&
      this.state.phase !== 'DEALING' &&
      this.state.phase !== 'INITIAL_PEEK' &&
      this.state.phase !== 'SHOWDOWN';
    const isCaller = this.state.kabulCallerId === player.id;

    const inShowdown = this.state.phase === 'SHOWDOWN';
    const liveScore = this.state.showdownLiveScores[player.id] ?? 0;
    const isCounting =
      inShowdown &&
      (this.state.anticipation?.actorId === player.id ||
        Boolean(this.state.showdownLatestKey?.startsWith(`${player.id}:`)));
    const summary = this.state.showdownResult?.summaries.find((s) => s.playerId === player.id);
    const totalTableCards = this.state.players.reduce((sum, p) => sum + p.hand.length, 0);
    const allRevealed =
      inShowdown &&
      (this.state.showdownModalReady ||
        this.state.showdownRevealedKeys.length >= totalTableCards);
    const isWinnerLive = Boolean(allRevealed && summary?.isWinner);

    const subLine = inShowdown
      ? `<div class="chip-live-score ${isCounting ? 'is-counting' : ''} ${
          isWinnerLive ? 'is-winner-live' : ''
        }">${liveScore} ${t(lang, 'showdown.pts')}</div>`
      : `<div class="chip-sub">${player.score} ${t(lang, 'showdown.pts')} · ${player.wins}W</div>`;

    return `
      <div class="player-chip ${isActive ? 'is-active' : ''} ${
        isCaller ? 'is-caller' : ''
      }" data-player-box="${player.id}">
        <div class="avatar-wrap">
          ${renderAvatarSvg(
            player.id,
            player.lastEmote,
            player.personality,
            player.isHesitating,
            player.isShufflerPenalty,
            player.gazeTarget
          )}
        </div>
        <div class="chip-name">
          <span>${this.escapeHtml(player.name)}</span>
          ${isCaller ? `<span class="mini-badge mini-badge-red">KABUL</span>` : ''}
          ${
            player.isShufflerPenalty
              ? `<span class="mini-badge mini-badge-gold">${t(lang, 'badge.shuffler')}</span>`
              : ''
          }
        </div>
        ${subLine}
      </div>
    `;
  }

  private renderOpponentSeat(
    bot: Player,
    playerIdx: number,
    isTwoPlayer: boolean,
    seatPos: 'top' | 'left' | 'right',
    lang: GameState['settings']['language'],
    tutorialTarget: boolean
  ): string {
    const isLeaning = this.state.anticipation?.actorId === bot.id;
    const isHoldingDraw =
      this.state.phase === 'DRAWN_DECISION' &&
      this.state.players[this.state.currentPlayerIndex]?.id === bot.id;
    const heldDrawHtml = isHoldingDraw
      ? `<div class="opp-drawn-hold" data-zone="opp-drawn" data-drawn-owner="${bot.id}">
           <div class="card-slot opp-drawn-card">
             <div class="card-inner">${renderCardBackHtml(false, 'default', this.state.settings.cardBackColor)}</div>
           </div>
           <span class="opp-drawn-tag" aria-hidden="true">?</span>
         </div>`
      : '';

    return `
      <div class="seat-open seat-pos-${seatPos} ${isLeaning ? 'seat-lean' : ''}" ${
        tutorialTarget ? 'data-tutorial-target="bot-seat"' : ''
      }>
        ${this.renderPlayerChip(bot, lang)}
        ${this.renderHandRow(bot, playerIdx, false, isTwoPlayer, lang)}
        ${heldDrawHtml}
      </div>
    `;
  }

  private renderHandRow(
    player: Player,
    playerIdx: number,
    isHumanSeat: boolean,
    isTwoPlayer: boolean,
    lang: GameState['settings']['language']
  ): string {
    const penaltyClass =
      player.hand.length >= 7
        ? 'has-heavy-penalty'
        : player.hand.length >= 5
        ? 'has-penalty'
        : '';

    return `
      <div class="hand-row ${isHumanSeat ? 'human-row' : ''} ${penaltyClass}">
        ${player.hand
          .map((card, idx) =>
            this.renderCardSlot(player, playerIdx, card, idx, isHumanSeat, isTwoPlayer, lang)
          )
          .join('')}
      </div>
    `;
  }

  private isCardVisibleToHuman(playerId: string, slotIndex: number): boolean {
    const localId = this.getLocalPlayerId();
    if (this.state.phase === 'SHOWDOWN') {
      return this.state.showdownRevealedKeys.includes(`${playerId}:${slotIndex}`);
    }
    if (this.state.peekReveal && this.state.peekReveal.viewerId === localId) {
      const hit = this.state.peekReveal.targets.some(
        (trg) => trg.playerId === playerId && trg.slotIndex === slotIndex
      );
      if (hit) return true;
    }
    return this.state.highlights.some(
      (h) => h.playerId === playerId && h.slotIndex === slotIndex && h.style === 'slam_fail'
    );
  }

  private isSlotClickableForHuman(
    playerId: string,
    slotIndex: number
  ): {
    clickable: boolean;
    isSlam: boolean;
  } {
    const p = this.state.phase;
    const localId = this.getLocalPlayerId();
    const isLocalTurn = this.state.players[this.state.currentPlayerIndex]?.id === localId;

    if (p === 'INITIAL_PEEK' && playerId === localId && !this.state.localInitialPeekReady) {
      const chosen = this.state.localInitialPeekSlots ?? [];
      if (chosen.length < 2 && !chosen.includes(slotIndex)) {
        return { clickable: true, isSlam: false };
      }
      return { clickable: false, isSlam: false };
    }

    if (p === 'SLAM_WINDOW' && playerId === localId && this.state.lastDiscardSlammable) {
      return { clickable: true, isSlam: true };
    }

    if (!isLocalTurn) return { clickable: false, isSlam: false };

    if (p === 'DRAWN_DECISION' && playerId === localId) {
      return { clickable: true, isSlam: false };
    }
    if (
      (p === 'SKILL_PEEK_SELF' || p === 'SKILL_J_SELF' || p === 'SKILL_Q_SELF') &&
      playerId === localId
    ) {
      return { clickable: true, isSlam: false };
    }
    if (
      (p === 'SKILL_SPY_OTHER' || p === 'SKILL_J_OTHER' || p === 'SKILL_Q_OTHER') &&
      playerId !== localId
    ) {
      return { clickable: true, isSlam: false };
    }
    return { clickable: false, isSlam: false };
  }

  private renderCardSlot(
    player: Player,
    playerIdx: number,
    card: Card,
    slotIndex: number,
    isHumanSeat: boolean,
    isTwoPlayer: boolean,
    lang: GameState['settings']['language']
  ): string {
    const playerCount = this.state.players.length;
    const dealOrder = slotIndex * playerCount + playerIdx;
    const isDealt =
      this.state.phase !== 'DEALING' || dealOrder < this.state.dealtSlotsCount;
    const justDealt =
      this.state.phase === 'DEALING' && dealOrder === this.state.dealtSlotsCount - 1;

    const visible = this.isCardVisibleToHuman(player.id, slotIndex) && !card.hidden;
    const { clickable, isSlam } = this.isSlotClickableForHuman(player.id, slotIndex);
    const highlight = this.state.highlights.find(
      (h) => h.playerId === player.id && h.slotIndex === slotIndex
    );

    const ant = this.state.anticipation;
    const isAnticipateCard =
      ant &&
      (ant.kind === 'swap' || ant.kind === 'skill') &&
      ant.targetCards?.some((tc) => tc.playerId === player.id && tc.slotIndex === slotIndex);
    const isSlamWindup =
      ant?.kind === 'slam' &&
      ant.targetCards?.some((tc) => tc.playerId === player.id && tc.slotIndex === slotIndex);
    const isRevealWindup =
      ant?.kind === 'reveal' &&
      (ant.targetCards
        ? ant.targetCards.some((tc) => tc.playerId === player.id && tc.slotIndex === slotIndex)
        : ant.actorId === player.id);
    const isJustRevealed =
      this.state.phase === 'SHOWDOWN' &&
      this.state.showdownLatestKey === `${player.id}:${slotIndex}`;

    const mid = (player.hand.length - 1) / 2;
    const offset = slotIndex - mid;
    const fanRot = isHumanSeat ? (offset * 2.0).toFixed(2) : '0';
    const fanY = isHumanSeat ? (Math.abs(offset) * 2.2).toFixed(1) : '0';

    const sizeClass = isHumanSeat
      ? 'human-card'
      : isTwoPlayer
      ? 'opp-2p-card'
      : 'opp-multi-card';

    const classes = [
      'card-slot',
      sizeClass,
      !isDealt ? 'not-dealt' : '',
      justDealt ? 'just-dealt' : '',
      clickable ? 'clickable' : '',
      isSlam ? 'slam-target' : '',
      isAnticipateCard ? 'card-anticipate' : '',
      isSlamWindup ? 'card-slam-windup' : '',
      isRevealWindup ? 'card-reveal-windup' : '',
      isJustRevealed ? 'card-just-revealed' : '',
      highlight ? `highlight-${highlight.style}` : ''
    ]
      .filter(Boolean)
      .join(' ');

    const showKnownDot = isHumanSeat && !visible && card.humanKnown;
    const slamChip = isSlam
      ? `<span class="slam-hover-chip">${t(lang, 'badge.slam_ready')}</span>`
      : '';

    const compactFace = !isHumanSeat && !isTwoPlayer;
    const cardContent = visible
      ? renderCardFaceHtml(card, compactFace)
      : renderCardBackHtml(showKnownDot, 'default', this.state.settings.cardBackColor);

    return `
      <div class="card-wrap-col">
        <div
          class="${classes}"
          style="--fan-rot: ${fanRot}deg; --fan-y: ${fanY}px"
          data-card-key="${player.id}:${slotIndex}"
          ${clickable ? `data-action="card-click" data-owner-id="${player.id}" data-slot-index="${slotIndex}"` : ''}
        >
          ${slamChip}
          <div class="card-inner">${cardContent}</div>
        </div>
        ${isHumanSeat ? `<span class="slot-num">#${slotIndex + 1}</span>` : ''}
      </div>
    `;
  }

  private renderMiddleArena(lang: GameState['settings']['language']): string {
    const statusText = t(lang, this.state.statusMessageKey, this.state.statusMessageParams);
    const topDiscard = this.state.discardPile[this.state.discardPile.length - 1];
    const localId = this.getLocalPlayerId();
    const isLocalTurn = this.state.players[this.state.currentPlayerIndex]?.id === localId;
    const backColor = this.state.settings.cardBackColor;

    const canClickDeck =
      isLocalTurn && this.state.phase === 'TURN_CHOOSE' && !this.state.anticipation;

    const deckAnticipating = this.state.anticipation?.kind === 'draw';

    // Center Pile / Drawn Spotlight / Skill Peek Preview
    let centerVisualHtml = '';
    if (
      this.state.phase === 'DRAWN_DECISION' &&
      isLocalTurn &&
      this.state.drawnCard &&
      !this.state.drawnCard.hidden
    ) {
      centerVisualHtml = `
        <div class="drawn-spotlight" data-zone="drawn" data-tutorial-target="drawn-box">
          <span class="mini-badge mini-badge-gold">${t(lang, 'badge.drawn_card')}</span>
          <div class="card-slot pile-card">
            <div class="card-inner">${renderCardFaceHtml(this.state.drawnCard, false)}</div>
          </div>
        </div>
      `;
    } else if (
      (this.state.phase === 'SKILL_J_VIEW' || this.state.phase === 'SKILL_Q_DECIDE') &&
      this.state.peekReveal &&
      this.state.peekReveal.viewerId === localId
    ) {
      const isQueenDecide = this.state.phase === 'SKILL_Q_DECIDE';
      const targetItems = this.state.peekReveal.targets.map((trg) => {
        const ownerName =
          this.state.players.find((pl) => pl.id === trg.playerId)?.name ?? '';
        return `
          <div class="peek-item">
            <div class="peek-owner-lbl">${ownerName} (#${trg.slotIndex + 1})</div>
            <div class="card-slot pile-card">
              <div class="card-inner">${renderCardFaceHtml(trg.card, false)}</div>
            </div>
          </div>
        `;
      });
      const compareHtml =
        isQueenDecide && targetItems.length === 2
          ? `${targetItems[0]}<div class="queen-swap-bridge" aria-hidden="true">&#8644;</div>${targetItems[1]}`
          : targetItems.join('');

      centerVisualHtml = `
        <div class="peek-compare-box">
          <div class="peek-compare-cards">
            ${compareHtml}
          </div>
        </div>
      `;
    } else {
      centerVisualHtml = `
        <div class="pile-col" data-tutorial-target="discard-pile">
          ${
            topDiscard
              ? `<div class="card-slot pile-card ${this.animateDiscardLand ? 'discard-land-pop' : ''}" data-zone="discard">
                  <div class="card-inner">${renderCardFaceHtml(topDiscard, false)}</div>
                </div>`
              : `<div class="pile-empty" data-zone="discard">-</div>`
          }
          <div class="pile-caption">${t(lang, 'hud.discard')} (${this.state.discardPile.length})</div>
        </div>
      `;
    }

    const skillBannerHtml = this.renderSkillBanner(lang);
    const isCompareView =
      (this.state.phase === 'SKILL_J_VIEW' || this.state.phase === 'SKILL_Q_DECIDE') &&
      this.state.peekReveal?.viewerId === localId;

    return `
      <section class="middle-arena ${isCompareView ? 'has-compare-view' : ''}" data-tutorial-target="deck-discard">
        <div class="arena-status-bar">
          ${skillBannerHtml}
          <div class="status-cue">${statusText}</div>
        </div>

        <div class="arena-left">
          <div class="pile-col">
            <div class="card-slot pile-card deck-stack deck-stack-hover ${
              canClickDeck ? 'clickable' : ''
            } ${deckAnticipating ? 'deck-anticipation' : ''}" data-zone="deck" ${
              canClickDeck ? 'data-action="draw-deck"' : ''
            }>
              <div class="card-inner">${renderCardBackHtml(false, 'deck', backColor)}</div>
            </div>
            <div class="pile-caption">${t(lang, 'hud.deck')} (${this.state.drawPileCount})</div>
          </div>
        </div>

        <div class="arena-center">
          ${centerVisualHtml}
        </div>

        <div class="arena-right">
          ${this.renderActionHub(lang)}
        </div>
      </section>
    `;
  }

  private renderSkillBanner(lang: GameState['settings']['language']): string {
    const p = this.state.phase;
    const localId = this.getLocalPlayerId();
    const isLocalTurn = this.state.players[this.state.currentPlayerIndex]?.id === localId;

    if (
      p === 'DRAWN_DECISION' &&
      isLocalTurn &&
      this.state.drawnCard &&
      !this.state.drawnCard.hidden
    ) {
      const rank = this.state.drawnCard.rank;
      if (rank === 'JOKER') {
        return `<div class="skill-cue-pill pill-joker">${t(lang, 'skill.badge_joker')}</div>`;
      }
      if (rank === 'K') {
        return `<div class="skill-cue-pill pill-zero">${t(lang, 'skill.badge_k')}</div>`;
      }
      const skill = getCardSkill(rank);
      if (skill === 'PEEK_SELF') {
        return `<div class="skill-cue-pill pill-peek">${t(lang, 'skill.badge_peek_self')}</div>`;
      }
      if (skill === 'SPY_OTHER') {
        return `<div class="skill-cue-pill pill-spy">${t(lang, 'skill.badge_spy_other')}</div>`;
      }
      if (skill === 'PEEK_BOTH') {
        return `<div class="skill-cue-pill pill-both">${t(lang, 'skill.badge_j')}</div>`;
      }
      if (skill === 'PEEK_BOTH_AND_SWAP') {
        return `<div class="skill-cue-pill pill-swap">${t(lang, 'skill.badge_q')}</div>`;
      }
      return '';
    }

    if (p === 'SKILL_PEEK_SELF') {
      return `<div class="skill-cue-pill pill-peek">${t(lang, 'skill.badge_peek_self')}</div>`;
    }
    if (p === 'SKILL_SPY_OTHER') {
      return `<div class="skill-cue-pill pill-spy">${t(lang, 'skill.badge_spy_other')}</div>`;
    }
    if (p === 'SKILL_J_SELF' || p === 'SKILL_J_OTHER') {
      return `<div class="skill-cue-pill pill-both">${t(lang, 'skill.badge_j')}</div>`;
    }
    if (p === 'SKILL_J_VIEW') {
      const rank = this.state.activeSkillRank ?? this.state.peekReveal?.sourceRank ?? null;
      const activeSkill = rank ? getCardSkill(rank) : 'NONE';
      if (activeSkill === 'PEEK_SELF') {
        return `<div class="skill-cue-pill pill-peek">${t(lang, 'skill.badge_peek_self')}</div>`;
      }
      if (activeSkill === 'SPY_OTHER') {
        return `<div class="skill-cue-pill pill-spy">${t(lang, 'skill.badge_spy_other')}</div>`;
      }
      if (activeSkill === 'PEEK_BOTH') {
        return `<div class="skill-cue-pill pill-both">${t(lang, 'skill.badge_j')}</div>`;
      }
      if (activeSkill === 'PEEK_BOTH_AND_SWAP') {
        return `<div class="skill-cue-pill pill-swap">${t(lang, 'skill.badge_q')}</div>`;
      }
      return '';
    }
    if (p === 'SKILL_Q_SELF' || p === 'SKILL_Q_OTHER' || p === 'SKILL_Q_DECIDE') {
      return `<div class="skill-cue-pill pill-swap">${t(lang, 'skill.badge_q')}</div>`;
    }

    return '';
  }

  /**
   * Uses the right-side open space consistently for turn progression & game flow
   * controls (Jakob's Law: predictable primary action zone on the right).
   */
  private renderActionHub(lang: GameState['settings']['language']): string {
    const p = this.state.phase;
    const localId = this.getLocalPlayerId();
    const isLocalTurn = this.state.players[this.state.currentPlayerIndex]?.id === localId;
    const showTimer =
      (p === 'INITIAL_PEEK' && this.state.initialPeekDurationMs > 0) || p === 'SLAM_WINDOW';
    const timerInfo = showTimer ? this.getLocalTimerState() : { ratio: 0, remainingMs: 0 };
    const timerUnit = lang === 'en' ? 's' : 'd';

    const timerHtml = showTimer
      ? `<div class="timer-row">
           <div class="timer-bar-wrap"><div class="timer-bar-fill ${
             p === 'SLAM_WINDOW' ? 'slam-bar' : ''
           }" style="transform: scaleX(${timerInfo.ratio.toFixed(4)})" data-timer-fill></div></div>
           <span class="timer-secs" data-timer-secs>${Math.ceil(timerInfo.remainingMs / 1000)}${timerUnit}</span>
         </div>`
      : '';

    let controls = '';
    if (p === 'INITIAL_PEEK') {
      const chosenCount = (this.state.localInitialPeekSlots ?? []).length;
      if (this.appMode === 'online' && this.state.localInitialPeekReady) {
        controls = `<span class="action-hint">${t(lang, 'online.waiting_peek', {
          ready: this.state.initialPeekReadyCount ?? 1,
          total: this.state.initialPeekTotalCount ?? this.state.players.length
        })}</span>`;
      } else if (chosenCount < 2) {
        controls = `<span class="action-hint">${t(lang, 'hint.initial_peek_pick', {
          done: chosenCount
        })}</span>`;
      } else {
        controls = `<button class="btn btn-gold btn-lg" data-action="ready-peek">${t(lang, 'btn.ready_peek')}</button>`;
      }
    } else if (p === 'TURN_CHOOSE' && isLocalTurn && !this.state.anticipation) {
      controls = `
        ${
          this.state.kabulCallerId === null
            ? `<button class="btn btn-gold btn-kabul-gold btn-lg" data-action="call-kabul" data-tutorial-target="kabul-btn">${t(lang, 'btn.call_kabul')}</button>`
            : ''
        }
        <span class="action-hint">${t(lang, 'hint.click_piles')}</span>
      `;
    } else if (
      p === 'DRAWN_DECISION' &&
      isLocalTurn &&
      this.state.drawnCard &&
      !this.state.drawnCard.hidden
    ) {
      const skill = getCardSkill(this.state.drawnCard.rank);
      const discardLabel =
        skill === 'NONE' ? t(lang, 'btn.discard_only') : t(lang, 'btn.discard_use_skill');
      controls = `
        <button class="btn btn-primary btn-lg" data-action="discard-drawn">${discardLabel}</button>
        <span class="action-hint">${t(lang, 'hint.click_swap')}</span>
      `;
    } else if (p === 'SKILL_J_VIEW' && isLocalTurn) {
      controls = `<button class="btn btn-cyan btn-lg" data-action="close-skill-peek">${t(lang, 'btn.close_peek')}</button>`;
    } else if (p === 'SKILL_Q_DECIDE' && isLocalTurn) {
      controls = `
        <button class="btn btn-gold btn-lg" data-action="queen-swap">${t(lang, 'btn.queen_swap')}</button>
        <button class="btn" data-action="queen-keep">${t(lang, 'btn.queen_keep')}</button>
      `;
    } else if (p === 'SLAM_WINDOW') {
      const slamSkipped = this.appMode === 'online' && Boolean(this.state.localSlamSkipped);
      const skipLabel = slamSkipped
        ? t(lang, 'online.waiting_slam', {
            count: this.state.slamSkipCount ?? 1,
            total: this.state.players.length
          })
        : t(lang, 'btn.skip_slam');
      controls = `
        <span class="action-hint">${t(lang, 'hint.slam_click')}</span>
        <button class="btn btn-sm" data-action="skip-slam" ${slamSkipped ? 'disabled' : ''}>${skipLabel}</button>
      `;
    } else if (p === 'SHOWDOWN' && !this.state.showdownModalReady && this.appMode === 'solo') {
      controls = `<button class="btn btn-sm" data-action="skip-showdown">${t(lang, 'btn.skip_reveal')}</button>`;
    }

    return `<div class="action-hub">${timerHtml}${controls}</div>`;
  }

  private renderPauseMenuModal(lang: GameState['settings']['language']): string {
    const s = this.state.settings;
    const inOnlineLobby = this.appMode === 'online' && Boolean(this.onlineLobby) && !this.onlineLobby?.inGame;
    const inGame = this.state.phase !== 'TITLE' && !inOnlineLobby;
    const animClass = this.drawerAnimatedIn ? '' : 'drawer-entering';

    return `
      <div class="settings-drawer-backdrop" data-action="close-menu">
        <aside class="settings-drawer ${animClass}" data-action="noop" role="dialog" aria-modal="true" aria-label="${t(lang, 'menu.title')}">
          <header class="drawer-header">
            <div class="drawer-heading-group">
              <div class="drawer-title-row">
                <h2 class="drawer-title">${t(lang, 'menu.title')}</h2>
                <span class="saved-pill ${this.showSavedBadge ? 'is-visible' : ''}">${t(lang, 'menu.saved')}</span>
              </div>
              <p class="drawer-subtitle">${t(lang, inGame ? 'menu.subtitle_paused' : 'menu.subtitle_title')}</p>
            </div>
          </header>

          <div class="drawer-body">
            <section class="drawer-section">
              <div class="drawer-section-title">${t(lang, 'menu.section_display')}</div>

              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${t(lang, 'menu.card_back')}</div>
                  <div class="setting-desc">${t(lang, 'menu.card_back_desc')}</div>
                </div>
                <div class="swatch-group">
                  <button class="back-swatch ${s.cardBackColor === 'red' ? 'is-active' : ''}" data-action="set-card-back" data-color="red" aria-pressed="${s.cardBackColor === 'red'}">
                    <span class="swatch-mini swatch-red"></span>
                    <span>${t(lang, 'menu.back_red')}</span>
                  </button>
                  <button class="back-swatch ${s.cardBackColor === 'blue' ? 'is-active' : ''}" data-action="set-card-back" data-color="blue" aria-pressed="${s.cardBackColor === 'blue'}">
                    <span class="swatch-mini swatch-blue"></span>
                    <span>${t(lang, 'menu.back_blue')}</span>
                  </button>
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${t(lang, 'menu.crt')}</div>
                  <div class="setting-desc">${t(lang, 'menu.crt_desc')}</div>
                </div>
                <button class="switch-btn ${s.crtEnabled ? 'is-on' : ''}" role="switch" aria-checked="${s.crtEnabled}" data-action="toggle-crt">
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                  <span class="switch-state">${t(lang, s.crtEnabled ? 'menu.on' : 'menu.off')}</span>
                </button>
              </div>
            </section>

            <section class="drawer-section">
              <div class="drawer-section-title">${t(lang, 'menu.section_audio')}</div>

              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${t(lang, 'menu.sound')}</div>
                  <div class="setting-desc">${t(lang, 'menu.sound_desc')}</div>
                </div>
                <button class="switch-btn ${!s.muted ? 'is-on' : ''}" role="switch" aria-checked="${!s.muted}" data-action="toggle-mute">
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                  <span class="switch-state">${t(lang, !s.muted ? 'menu.on' : 'menu.off')}</span>
                </button>
              </div>

              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${t(lang, 'menu.music')}</div>
                  <div class="setting-desc">${t(lang, 'menu.music_desc')}</div>
                </div>
                <button class="switch-btn ${s.musicEnabled ? 'is-on' : ''}" role="switch" aria-checked="${s.musicEnabled}" data-action="toggle-music">
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                  <span class="switch-state">${t(lang, s.musicEnabled ? 'menu.on' : 'menu.off')}</span>
                </button>
              </div>

              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${t(lang, 'menu.language')}</div>
                  <div class="setting-desc">${t(lang, 'menu.language_desc')}</div>
                </div>
                <div class="seg-control">
                  <button class="seg-btn ${s.language === 'id' ? 'is-active' : ''}" data-action="set-lang" data-lang="id" aria-pressed="${s.language === 'id'}">ID</button>
                  <button class="seg-btn ${s.language === 'en' ? 'is-active' : ''}" data-action="set-lang" data-lang="en" aria-pressed="${s.language === 'en'}">EN</button>
                </div>
              </div>
            </section>
          </div>

          <footer class="drawer-footer">
            <button class="btn btn-gold drawer-primary-btn" data-action="close-menu">
              ${t(lang, inGame ? 'menu.resume' : 'menu.close')}
            </button>
            ${
              inGame
                ? `<button class="btn ${this.confirmQuit ? 'btn-danger-confirm' : 'drawer-quit-btn'}" data-action="request-quit">
                     ${t(lang, this.confirmQuit ? 'menu.quit_confirm' : 'menu.quit')}
                   </button>
                   ${this.confirmQuit ? `<div class="quit-note">${t(lang, this.appMode === 'online' ? 'menu.quit_note_online' : 'menu.quit_note')}</div>` : ''}`
                : ''
            }
          </footer>
        </aside>
      </div>
    `;
  }

  private renderCoinTossModal(lang: GameState['settings']['language']): string {
    const toss = this.state.firstTurnToss!;
    const isLanded = toss.stage === 'landed';
    const winner = isLanded ? this.state.players.find((p) => p.id === toss.winnerId) : undefined;

    const visualHtml = isLanded && winner
      ? `
          <div class="coin-disc is-landed">
            <div class="coin-avatar-wrap">
              ${renderAvatarSvg(winner.id, 'smirk', winner.personality)}
            </div>
          </div>
          <div class="coin-winner-row">
            <span class="coin-winner-name">${this.escapeHtml(toss.winnerName)}</span>
            <span class="mini-badge mini-badge-gold">${t(lang, 'coin.first_turn_badge')}</span>
          </div>
          <p class="coin-caption">${t(lang, 'status.coin_toss_result', { name: toss.winnerName })}</p>
        `
      : `
          <div class="coin-disc is-flipping">
            <span class="coin-glyph">K</span>
          </div>
          <p class="coin-caption">${t(lang, 'coin.flipping')}</p>
        `;

    return `
      <div class="modal-backdrop">
        <div class="modal-panel coin-toss-panel">
          <h2 class="modal-title">${t(lang, 'coin.title')}</h2>
          <div class="coin-stage">
            ${visualHtml}
          </div>
        </div>
      </div>
    `;
  }

  private renderShuffleModal(lang: GameState['settings']['language']): string {
    const shuffler = this.state.players.find((p) => p.id === this.state.shufflerId);
    const localId = this.getLocalPlayerId();
    const isLocalShuffler = shuffler?.id === localId;
    const done = this.state.shuffleClicksDone;
    const req = this.state.shuffleClicksRequired;
    const backColor = this.state.settings.cardBackColor;

    let btnHtml = '';
    if (isLocalShuffler) {
      if (done === 0) {
        btnHtml = `<button class="btn btn-gold" data-action="shuffle-click">${t(lang, 'btn.shuffle_cards', { done, req })}</button>`;
      } else if (done < req) {
        btnHtml = `
          <button class="btn btn-gold" data-action="shuffle-click">${t(lang, 'btn.shuffle_again', { done, req })}</button>
          <button class="btn btn-green" data-action="deal-cards">${t(lang, 'btn.shuffle_stop_deal')}</button>
        `;
      } else {
        btnHtml = `<button class="btn btn-green" data-action="deal-cards">${t(lang, 'btn.deal_cards')}</button>`;
      }
    }

    const riffleClass =
      done > 0 ? (this.shuffleAnimNonce % 2 === 1 ? 'riffle-run-a' : 'riffle-run-b') : '';

    return `
      <div class="modal-backdrop">
        <div class="modal-panel shuffle-modal-panel">
          <h2 class="modal-title">${t(lang, 'shuffle.title')}</h2>
          <p style="margin:0;text-align:center;color:#d8d3c5;font-size:14px">
            ${isLocalShuffler ? t(lang, 'shuffle.desc_human') : t(lang, 'shuffle.desc_bot', { name: shuffler?.name ?? '' })}
          </p>
          <div class="shuffle-deck-stage ${riffleClass}">
            <div class="shuffle-card sc-l0">${renderCardBackHtml(false, 'deck', backColor)}</div>
            <div class="shuffle-card sc-l1">${renderCardBackHtml(false, 'deck', backColor)}</div>
            <div class="shuffle-card sc-l2">${renderCardBackHtml(false, 'deck', backColor)}</div>
            <div class="shuffle-card sc-r0">${renderCardBackHtml(false, 'deck', backColor)}</div>
            <div class="shuffle-card sc-r1">${renderCardBackHtml(false, 'deck', backColor)}</div>
            <div class="shuffle-card sc-r2">${renderCardBackHtml(false, 'deck', backColor)}</div>
          </div>
          <div class="shuffle-count-pill">${t(lang, 'shuffle.count_pill', { done, req })}</div>
          <div class="action-strip">${btnHtml}</div>
        </div>
      </div>
    `;
  }

  private getShowdownActionsSignature(): string {
    const readyIds = this.state.nextRoundReadyIds ?? [];
    const localId = this.getLocalPlayerId();
    const someoneReady = readyIds.length > 0;
    const localReady = readyIds.includes(localId);
    const allReady = readyIds.length >= this.state.players.length;
    return `${allReady}|${localReady}|${someoneReady}|${readyIds.length}|${this.state.players.length}`;
  }

  private renderShowdownActionsHtml(lang: GameState['settings']['language']): string {
    const isOnlineHost =
      this.appMode === 'online' &&
      Boolean(this.onlineLobby) &&
      this.onlineLocalPlayerId === this.onlineLobby?.hostId;

    const readyIds = this.state.nextRoundReadyIds ?? [];
    const localId = this.getLocalPlayerId();
    const someoneReady = readyIds.length > 0;
    const localReady = readyIds.includes(localId);
    const allReady = readyIds.length >= this.state.players.length;

    const primaryNextBtnHtml = allReady
      ? `<button class="btn btn-gold btn-loading-ready" disabled><span class="btn-spinner" aria-hidden="true"></span><span class="btn-ready-label">${t(lang, 'showdown.all_ready')}</span></button>`
      : localReady
      ? `<button class="btn btn-gold btn-loading-ready" disabled><span class="btn-spinner" aria-hidden="true"></span><span class="btn-ready-label">${t(
          lang,
          'showdown.waiting_others',
          { ready: readyIds.length, total: this.state.players.length }
        )}</span></button>`
      : `<button class="btn btn-primary" data-action="next-round">${
          someoneReady ? `👍 ${t(lang, 'btn.ready_next')}` : t(lang, 'btn.next_round')
        }</button>`;

    if (this.appMode === 'online') {
      return isOnlineHost
        ? `
            ${primaryNextBtnHtml}
            <button class="btn" data-action="return-lobby">${t(lang, 'online.btn_back_lobby')}</button>
            <button class="btn" data-action="return-title">${t(lang, 'online.btn_leave_lobby')}</button>
          `
        : `
            ${primaryNextBtnHtml}
            <button class="btn" data-action="return-title">${t(lang, 'online.btn_leave_lobby')}</button>
          `;
    }
    return `
      ${primaryNextBtnHtml}
      <button class="btn" data-action="return-title">${t(lang, 'btn.back_title')}</button>
    `;
  }

  private patchShowdownReadyState(lang: GameState['settings']['language']): void {
    const panel = this.modalSlot.querySelector('.showdown-modal-panel');
    if (!panel) return;

    const readyIds = this.state.nextRoundReadyIds ?? [];
    const localId = this.getLocalPlayerId();
    const someoneReady = readyIds.length > 0;
    const localReady = readyIds.includes(localId);
    const allReady = readyIds.length >= this.state.players.length;

    const nextSig = this.getShowdownActionsSignature();
    if (nextSig !== this.showdownActionsSignature) {
      this.showdownActionsSignature = nextSig;
      const actionStrip = panel.querySelector('.action-strip');
      const existingLoadingLabel = actionStrip?.querySelector('.btn-loading-ready .btn-ready-label');
      if ((allReady || localReady) && existingLoadingLabel) {
        existingLoadingLabel.textContent = allReady
          ? t(lang, 'showdown.all_ready')
          : t(lang, 'showdown.waiting_others', {
              ready: readyIds.length,
              total: this.state.players.length
            });
      } else if (actionStrip) {
        actionStrip.innerHTML = this.renderShowdownActionsHtml(lang);
      }
    }

    for (const player of this.state.players) {
      const isReady = readyIds.includes(player.id);
      const wasReady = this.showdownReadySeen.has(player.id);
      const rowEl = panel.querySelector(`[data-showdown-row="${player.id}"]`);
      if (!rowEl) continue;

      const avatarEl = rowEl.querySelector(`[data-showdown-player="${player.id}"]`);
      const badgesEl = rowEl.querySelector('.showdown-player-badges');

      if (isReady && !wasReady) {
        this.showdownReadySeen.add(player.id);
        avatarEl?.querySelector('.ready-wait-dot')?.remove();
        badgesEl?.querySelector('.showdown-wait-tag')?.remove();

        if (avatarEl && !avatarEl.querySelector('.ready-thumb-badge')) {
          avatarEl.insertAdjacentHTML(
            'beforeend',
            `<span class="ready-thumb-badge is-swiping" aria-label="${t(lang, 'showdown.ready_badge')}">👍</span>`
          );
          avatarEl.classList.add('is-ready-swipe');
        }
        if (badgesEl && !badgesEl.querySelector('.mini-badge-ready')) {
          badgesEl.insertAdjacentHTML(
            'beforeend',
            `<span class="mini-badge mini-badge-ready is-swiping">👍 ${t(lang, 'showdown.ready_badge')}</span>`
          );
        }
      } else if (!isReady && someoneReady) {
        if (avatarEl && !avatarEl.querySelector('.ready-wait-dot') && !avatarEl.querySelector('.ready-thumb-badge')) {
          avatarEl.insertAdjacentHTML('beforeend', `<span class="ready-wait-dot" aria-hidden="true"></span>`);
        }
        if (badgesEl && !badgesEl.querySelector('.showdown-wait-tag') && !badgesEl.querySelector('.mini-badge-ready')) {
          badgesEl.insertAdjacentHTML(
            'beforeend',
            `<span class="showdown-wait-tag">${t(lang, 'showdown.waiting_player')}</span>`
          );
        }
      }
    }
  }

  private renderShowdownModal(lang: GameState['settings']['language']): string {
    const res = this.state.showdownResult!;
    const localId = this.getLocalPlayerId();
    const localWon = res.winnerIds.includes(localId);
    const callerName = this.state.players.find((p) => p.id === res.callerId)?.name ?? '';

    let reasonText = '';
    if (res.reason === 'empty_hand') {
      reasonText = t(lang, 'showdown.empty_hand');
    } else if (res.reason === 'deck_exhausted') {
      reasonText = t(lang, 'showdown.deck_exhausted');
    } else if (res.callerSucceeded) {
      reasonText = t(lang, 'showdown.kabul_ok', { name: callerName });
    } else {
      reasonText = t(lang, 'showdown.kabul_fail', { name: callerName });
    }

    const sortedSummaries = [...res.summaries].sort((a, b) => {
      if (a.totalScore !== b.totalScore) return a.totalScore - b.totalScore;
      if (a.isWinner !== b.isWinner) return a.isWinner ? -1 : 1;
      if (a.isNewShuffler !== b.isNewShuffler) return a.isNewShuffler ? 1 : -1;
      return 0;
    });

    const readyIds = this.state.nextRoundReadyIds ?? [];
    const someoneReady = readyIds.length > 0;
    const actionsHtml = this.renderShowdownActionsHtml(lang);

    return `
      <div class="modal-backdrop">
        <div class="modal-panel modal-panel-wide showdown-modal-panel">
          <h2 class="modal-title">${localWon ? t(lang, 'showdown.title_win') : t(lang, 'showdown.title_lose')}</h2>
          <p class="showdown-reason-line">${reasonText}</p>
          <div class="showdown-list">
            ${sortedSummaries
              .map((s, rankIdx) => {
                const player = this.state.players.find((p) => p.id === s.playerId)!;
                const rowClass = [
                  'showdown-row',
                  'showdown-row-wide',
                  s.isWinner ? 'is-winner' : '',
                  s.isNewShuffler ? 'is-shuffler' : ''
                ]
                  .filter(Boolean)
                  .join(' ');

                const cardsHtml =
                  player.hand.length === 0
                    ? `<span class="mini-badge mini-badge-green">${t(lang, 'showdown.no_cards')}</span>`
                    : player.hand
                        .map((c) => {
                          const pts = getCardValue(c.rank);
                          return `
                            <div class="showdown-card-item">
                              <div class="card-slot showdown-real-card">
                                <div class="card-inner">${renderCardFaceHtml(c, false)}</div>
                              </div>
                              <span class="showdown-card-pts ${
                                pts < 0 ? 'is-neg' : pts === 0 ? 'is-zero' : ''
                              }">${pts}</span>
                            </div>
                          `;
                        })
                        .join('');

                const isPlayerReady = readyIds.includes(s.playerId);
                const readyAvatarOverlay = isPlayerReady
                  ? `<span class="ready-thumb-badge" aria-label="${t(lang, 'showdown.ready_badge')}">👍</span>`
                  : someoneReady
                  ? `<span class="ready-wait-dot" aria-hidden="true"></span>`
                  : '';
                const readyInlineBadge = isPlayerReady
                  ? `<span class="mini-badge mini-badge-ready">👍 ${t(lang, 'showdown.ready_badge')}</span>`
                  : someoneReady
                  ? `<span class="showdown-wait-tag">${t(lang, 'showdown.waiting_player')}</span>`
                  : '';

                return `
                  <div class="${rowClass}" data-showdown-row="${player.id}">
                    <div class="showdown-player-meta">
                      <span class="showdown-rank-num ${s.isWinner ? 'is-top' : ''}">#${rankIdx + 1}</span>
                      <div class="showdown-avatar-mini" data-showdown-player="${player.id}">
                        ${renderAvatarSvg(player.id, player.lastEmote, player.personality, false, s.isNewShuffler)}
                        ${readyAvatarOverlay}
                      </div>
                      <div class="showdown-player-labels">
                        <div class="showdown-player-name">${this.escapeHtml(s.name)}</div>
                        <div class="showdown-player-badges">
                          ${s.isCaller ? `<span class="mini-badge mini-badge-red">${t(lang, 'badge.caller')}</span>` : ''}
                          ${s.isWinner ? `<span class="mini-badge mini-badge-green">${t(lang, 'badge.winner')}</span>` : ''}
                          ${s.isNewShuffler ? `<span class="mini-badge mini-badge-gold">${t(lang, 'badge.shuffler')}</span>` : ''}
                          ${readyInlineBadge}
                        </div>
                      </div>
                    </div>
                    <div class="showdown-real-cards ${player.hand.length >= 5 ? 'has-many-cards' : ''}">
                      ${cardsHtml}
                    </div>
                    <div class="showdown-score">
                      <div class="showdown-score-main">${s.totalScore} ${t(lang, 'showdown.pts')}</div>
                      <div class="showdown-score-sub">${t(lang, 'showdown.total_sub', { score: player.score, wins: player.wins })}</div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
          <div class="action-strip">
            ${actionsHtml}
          </div>
        </div>
      </div>
    `;
  }

  private renderRulesModal(lang: GameState['settings']['language']): string {
    const tutorialBtnLabel =
      this.state.phase === 'TITLE' || !this.state.settings.tutorialCompleted
        ? t(lang, 'info.btn_tutorial_start')
        : t(lang, 'menu.tutorial');

    const tutorialBlock =
      this.appMode === 'solo'
        ? `
          <div class="info-tutorial-box">
            <div class="info-tutorial-copy">
              <div class="option-label" style="margin-bottom:4px">${t(lang, 'info.tutorial_title')}</div>
              <p class="info-tutorial-desc">${t(lang, 'info.tutorial_desc')}</p>
            </div>
            <button class="btn btn-gold" data-action="replay-tutorial">${tutorialBtnLabel}</button>
          </div>
        `
        : '';

    return `
      <div class="modal-backdrop" data-action="close-rules">
        <div class="modal-panel" data-action="noop">
          <h2 class="modal-title">${t(lang, 'info.title')}</h2>
          ${tutorialBlock}

          <p style="margin:0;font-weight:700;color:#f5d378;font-size:14px">${t(lang, 'rules.goal')}</p>
          <div>
            <div class="option-label">${t(lang, 'rules.values_title')}</div>
            <ul class="rules-list">
              <li>${t(lang, 'rules.val_joker')}</li>
              <li>${t(lang, 'rules.val_k')}</li>
              <li>${t(lang, 'rules.val_a')}</li>
              <li>${t(lang, 'rules.val_low')}</li>
              <li>${t(lang, 'rules.val_78')}</li>
              <li>${t(lang, 'rules.val_910')}</li>
              <li>${t(lang, 'rules.val_j')}</li>
              <li>${t(lang, 'rules.val_q')}</li>
            </ul>
          </div>
          <div>
            <div class="option-label">${t(lang, 'rules.flow_title')}</div>
            <ul class="rules-list">
              <li>${t(lang, 'rules.flow_1')}</li>
              <li>${t(lang, 'rules.flow_2')}</li>
              <li>${t(lang, 'rules.flow_3')}</li>
              <li>${t(lang, 'rules.flow_4')}</li>
            </ul>
          </div>
          <div class="action-strip">
            <button class="btn" data-action="close-rules">${t(lang, 'rules.close')}</button>
          </div>
        </div>
      </div>
    `;
  }
}
