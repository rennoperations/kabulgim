import type { GameEngine } from '../game/GameEngine.ts';
import type { GameState } from '../game/types.ts';
import { t } from '../i18n/strings.ts';

interface TutorialStepSpec {
  id: string;
  stepNum: number;
  titleKey: string;
  bodyKey: string;
  targetSelector: string;
}

const STEPS: readonly TutorialStepSpec[] = [
  {
    id: 's1',
    stepNum: 1,
    titleKey: 'tutorial.s1.title',
    bodyKey: 'tutorial.s1.body',
    targetSelector: '[data-tutorial-target="human-hand"]'
  },
  {
    id: 's2',
    stepNum: 2,
    titleKey: 'tutorial.s2.title',
    bodyKey: 'tutorial.s2.body',
    targetSelector: '[data-zone="deck"]'
  },
  {
    id: 's3',
    stepNum: 3,
    titleKey: 'tutorial.s3.title',
    bodyKey: 'tutorial.s3.body',
    targetSelector: '[data-tutorial-target="drawn-box"]'
  },
  {
    id: 's4',
    stepNum: 4,
    titleKey: 'tutorial.s4.title',
    bodyKey: 'tutorial.s4.body',
    targetSelector: '[data-tutorial-target="human-hand"]'
  },
  {
    id: 's5',
    stepNum: 5,
    titleKey: 'tutorial.s5.title',
    bodyKey: 'tutorial.s5.body',
    targetSelector: '[data-tutorial-target="bot-seat"]'
  },
  {
    id: 's6',
    stepNum: 6,
    titleKey: 'tutorial.s6.title',
    bodyKey: 'tutorial.s6.body',
    targetSelector: '[data-tutorial-target="kabul-btn"]'
  }
];

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Step-by-step contextual tutorial with accurate multi-element spotlight framing
 * and clean PAHAM / LEWATI TUTORIAL controls. Automatically freezes GameEngine
 * timers while each step is being read.
 */
export class TutorialOverlay {
  private container: HTMLElement;
  private engine: GameEngine;
  private onUiSound?: (name: string) => void;
  private seenSteps = new Set<string>();
  private activeStep: TutorialStepSpec | null = null;
  private humanTurnsSeen = 0;
  private lastTrackedPhase = '';
  private lastTrackedPlayerIdx = -1;
  private resyncTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    container: HTMLElement,
    engine: GameEngine,
    onUiSound?: (name: string) => void
  ) {
    this.container = container;
    this.engine = engine;
    this.onUiSound = onUiSound;

    this.container.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tut-action]');
      if (!btn) return;
      this.onUiSound?.('ui_click');
      const act = btn.dataset.tutAction;
      if (act === 'ack') this.acknowledgeStep();
      else if (act === 'skip') this.skipAll();
    });

    window.addEventListener('resize', this.handleResize);
  }

  private handleResize = (): void => {
    if (this.activeStep) {
      this.syncPosition();
    }
  };

  replay(): void {
    this.seenSteps.clear();
    this.activeStep = null;
    this.humanTurnsSeen = 0;
    this.lastTrackedPhase = '';
    this.lastTrackedPlayerIdx = -1;
    this.engine.updateSettings({ tutorialCompleted: false });
    this.evaluate(this.engine.getState());
  }

  resetTracking(): void {
    if (this.resyncTimer) {
      clearTimeout(this.resyncTimer);
      this.resyncTimer = null;
    }
    this.activeStep = null;
    this.humanTurnsSeen = 0;
    this.lastTrackedPhase = '';
    this.lastTrackedPlayerIdx = -1;
    this.engine.setTutorialPaused(false);
    this.container.innerHTML = '';
  }

  evaluate(state: GameState): void {
    if (state.phase === 'TITLE' || state.settings.tutorialCompleted) {
      if (this.activeStep) {
        this.activeStep = null;
        this.engine.setTutorialPaused(false);
      }
      this.container.innerHTML = '';
      return;
    }

    const curPlayer = state.players[state.currentPlayerIndex];
    if (
      state.phase === 'TURN_CHOOSE' &&
      curPlayer?.isHuman &&
      (this.lastTrackedPhase !== 'TURN_CHOOSE' ||
        this.lastTrackedPlayerIdx !== state.currentPlayerIndex)
    ) {
      this.humanTurnsSeen++;
    }
    this.lastTrackedPhase = state.phase;
    this.lastTrackedPlayerIdx = state.currentPlayerIndex;

    if (this.activeStep) {
      this.renderStep(state);
      return;
    }

    let nextStep: TutorialStepSpec | null = null;
    if (state.phase === 'INITIAL_PEEK' && !this.seenSteps.has('s1')) {
      nextStep = STEPS[0]!;
    } else if (
      state.phase === 'TURN_CHOOSE' &&
      curPlayer?.isHuman &&
      !this.seenSteps.has('s2')
    ) {
      nextStep = STEPS[1]!;
    } else if (
      state.phase === 'DRAWN_DECISION' &&
      curPlayer?.isHuman &&
      !this.seenSteps.has('s3')
    ) {
      nextStep = STEPS[2]!;
    } else if (state.phase === 'SLAM_WINDOW' && !this.seenSteps.has('s4')) {
      nextStep = STEPS[3]!;
    } else if (
      state.phase === 'TURN_CHOOSE' &&
      curPlayer &&
      !curPlayer.isHuman &&
      !this.seenSteps.has('s5')
    ) {
      nextStep = STEPS[4]!;
    } else if (
      state.phase === 'TURN_CHOOSE' &&
      curPlayer?.isHuman &&
      this.humanTurnsSeen >= 2 &&
      state.kabulCallerId === null &&
      !this.seenSteps.has('s6')
    ) {
      nextStep = STEPS[5]!;
    }

    if (nextStep) {
      this.activeStep = nextStep;
      this.engine.setTutorialPaused(true);
      requestAnimationFrame(() => {
        if (this.activeStep) {
          this.renderStep(this.engine.getState());
        }
      });
    } else {
      this.container.innerHTML = '';
    }
  }

  private acknowledgeStep(): void {
    if (!this.activeStep) return;
    this.seenSteps.add(this.activeStep.id);
    const finishedLast = this.activeStep.id === 's6' || this.seenSteps.size >= STEPS.length;
    this.activeStep = null;
    this.container.innerHTML = '';
    if (finishedLast) {
      this.engine.updateSettings({ tutorialCompleted: true });
    }
    this.engine.setTutorialPaused(false);
    this.evaluate(this.engine.getState());
  }

  private skipAll(): void {
    this.activeStep = null;
    this.container.innerHTML = '';
    this.engine.updateSettings({ tutorialCompleted: true });
    this.engine.setTutorialPaused(false);
  }

  private measureTargetRect(selector: string): RectBox | null {
    const els = Array.from(document.querySelectorAll<HTMLElement>(selector));
    if (els.length === 0) return null;

    let minLeft = Infinity;
    let minTop = Infinity;
    let maxRight = -Infinity;
    let maxBottom = -Infinity;

    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      minLeft = Math.min(minLeft, r.left);
      minTop = Math.min(minTop, r.top);
      maxRight = Math.max(maxRight, r.right);
      maxBottom = Math.max(maxBottom, r.bottom);
    }

    if (!Number.isFinite(minLeft)) return null;
    return {
      left: minLeft,
      top: minTop,
      width: maxRight - minLeft,
      height: maxBottom - minTop
    };
  }

  private syncPosition(): void {
    const step = this.activeStep;
    const spotEl = this.container.querySelector<HTMLElement>('.tutorial-spotlight');
    const cardEl = this.container.querySelector<HTMLElement>('.tutorial-card');
    if (!step || !spotEl || !cardEl) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;
    const rect = this.measureTargetRect(step.targetSelector);

    const spot: RectBox = rect
      ? {
          left: Math.max(8, rect.left - pad),
          top: Math.max(8, rect.top - pad),
          width: Math.min(vw - 16, rect.width + pad * 2),
          height: Math.min(vh - 16, rect.height + pad * 2)
        }
      : { left: vw * 0.25, top: vh * 0.35, width: vw * 0.5, height: 140 };

    spotEl.style.left = `${spot.left}px`;
    spotEl.style.top = `${spot.top}px`;
    spotEl.style.width = `${spot.width}px`;
    spotEl.style.height = `${spot.height}px`;

    const cardWidth = Math.min(390, vw - 24);
    const cardHeight = Math.max(160, cardEl.offsetHeight || 190);
    let cardLeft: number;
    let cardTop: number;

    if (spot.width < vw * 0.3 && spot.left + spot.width + cardWidth + 32 <= vw) {
      cardLeft = spot.left + spot.width + 18;
      cardTop = Math.max(
        12,
        Math.min(vh - cardHeight - 12, spot.top + spot.height / 2 - cardHeight / 2)
      );
    } else {
      const spaceAbove = spot.top - 16;
      const spaceBelow = vh - (spot.top + spot.height) - 16;
      const placeAbove = spaceAbove >= cardHeight + 12 || spaceAbove > spaceBelow;

      cardLeft = Math.max(
        12,
        Math.min(vw - cardWidth - 12, spot.left + spot.width / 2 - cardWidth / 2)
      );

      cardTop = placeAbove
        ? Math.max(12, spot.top - cardHeight - 14)
        : Math.min(vh - cardHeight - 12, spot.top + spot.height + 14);
    }

    cardEl.style.width = `${cardWidth}px`;
    cardEl.style.left = `${cardLeft}px`;
    cardEl.style.top = `${cardTop}px`;
  }

  private renderStep(state: GameState): void {
    const step = this.activeStep;
    if (!step || document.querySelector('.modal-backdrop, .settings-drawer-backdrop')) {
      this.container.innerHTML = '';
      return;
    }

    const lang = state.settings.language;
    const ackLabel =
      step.stepNum === STEPS.length
        ? t(lang, 'tutorial.btn_finish')
        : t(lang, 'tutorial.btn_got_it');

    this.container.innerHTML = `
      <div class="tutorial-root" role="dialog" aria-modal="true">
        <div class="tutorial-spotlight"></div>
        <div class="tutorial-card">
          <div class="tutorial-step-pill">${t(lang, 'tutorial.counter', {
            step: step.stepNum,
            total: STEPS.length
          })}</div>
          <h3 class="tutorial-title">${t(lang, step.titleKey)}</h3>
          <p class="tutorial-body">${t(lang, step.bodyKey)}</p>
          <div class="tutorial-actions">
            <button class="btn btn-gold" data-tut-action="ack">${ackLabel}</button>
            <button class="btn btn-sm" data-tut-action="skip">${t(lang, 'tutorial.btn_skip')}</button>
          </div>
        </div>
      </div>
    `;

    this.syncPosition();
    requestAnimationFrame(() => this.syncPosition());
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      if (this.activeStep) this.syncPosition();
    }, 240);
  }
}
