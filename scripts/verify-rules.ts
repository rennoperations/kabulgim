import { BOT_PROFILES, BotBrain } from '../src/game/BotAI.ts';
import { GameEngine } from '../src/game/GameEngine.ts';
import { applyStatDelta, createEmptyStats } from '../src/game/StatsStore.ts';
import {
  calculateHandScore,
  canSlamCard,
  createDeck,
  evaluateKabulShowdown,
  getCardSkill,
  getCardValue,
  isRedSuit
} from '../src/game/rules.ts';
import type { Player, Rank } from '../src/game/types.ts';
import { renderCardBackHtml, renderCardFaceHtml } from '../src/ui/CardSvg.ts';

function assertEqual<T>(actual: T, expected: T, label?: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed${label ? ` (${label})` : ''}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, label?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`Assertion failed${label ? ` (${label})` : ''}: expected ${e}, got ${a}`);
  }
}

function assertOk(cond: unknown, label: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${label}`);
  }
}

function makePlayer(id: string, ranks: Rank[]): Player {
  return {
    id,
    name: id,
    isHuman: id === 'human',
    hand: ranks.map((rank, i) => ({
      id: `${id}-${i}-${rank}`,
      suit: 'spades',
      rank,
      humanKnown: false
    })),
    score: 0,
    wins: 0,
    lastEmote: 'calm',
    lastEmoteAt: 0,
    gazeTarget: 'table',
    isHesitating: false,
    isShufflerPenalty: false
  };
}

function testCardValuesAndSkills(): void {
  assertEqual(getCardValue('JOKER'), -1, 'JOKER value');
  assertEqual(getCardValue('K'), 0, 'K value');
  assertEqual(getCardValue('A'), 1, 'A value');
  assertEqual(getCardValue('2'), 2, '2 value');
  assertEqual(getCardValue('6'), 6, '6 value');
  assertEqual(getCardValue('7'), 7, '7 value');
  assertEqual(getCardValue('8'), 8, '8 value');
  assertEqual(getCardValue('9'), 9, '9 value');
  assertEqual(getCardValue('10'), 10, '10 value');
  assertEqual(getCardValue('J'), 11, 'J value');
  assertEqual(getCardValue('Q'), 12, 'Q value');

  assertEqual(getCardSkill('JOKER'), 'NONE', 'JOKER skill');
  assertEqual(getCardSkill('K'), 'NONE', 'K skill');
  assertEqual(getCardSkill('A'), 'NONE', 'A skill');
  assertEqual(getCardSkill('2'), 'NONE', '2 skill');
  assertEqual(getCardSkill('6'), 'NONE', '6 skill');
  assertEqual(getCardSkill('7'), 'PEEK_SELF', '7 skill');
  assertEqual(getCardSkill('8'), 'PEEK_SELF', '8 skill');
  assertEqual(getCardSkill('9'), 'SPY_OTHER', '9 skill');
  assertEqual(getCardSkill('10'), 'SPY_OTHER', '10 skill');
  assertEqual(getCardSkill('J'), 'PEEK_BOTH', 'J skill');
  assertEqual(getCardSkill('Q'), 'PEEK_BOTH_AND_SWAP', 'Q skill');

  const deck = createDeck();
  assertEqual(deck.length, 56, 'deck length with 4 Jokers');
  assertEqual(new Set(deck.map((c) => c.id)).size, 56, 'unique deck cards');
  const jokers = deck.filter((c) => c.rank === 'JOKER');
  assertEqual(jokers.length, 4, 'deck includes 4 Jokers');
  assertEqual(jokers.filter((c) => isRedSuit(c.suit)).length, 2, 'deck includes 2 red Jokers');
  assertEqual(jokers.filter((c) => !isRedSuit(c.suit)).length, 2, 'deck includes 2 black Jokers');
  assertEqual(calculateHandScore(makePlayer('x', ['K', 'A', 'Q', 'J']).hand), 24, 'hand score');
  assertEqual(calculateHandScore(makePlayer('j', ['JOKER', 'K', 'A']).hand), 0, 'hand score with -1 Joker');
}

function testShowdownEvaluation(): void {
  const p1 = makePlayer('human', ['K', 'A', '2']);
  const p2 = makePlayer('bot-1', ['4', '5']);
  const p3 = makePlayer('bot-2', ['Q', 'K']);
  const resWin = evaluateKabulShowdown([p1, p2, p3], 'human', 'kabul');
  assertEqual(resWin.callerSucceeded, true, 'strict lowest wins');
  assertDeepEqual(resWin.winnerIds, ['human'], 'winnerIds');
  assertEqual(resWin.shufflerId, null, 'no shuffler');

  const pTie1 = makePlayer('human', ['K', '4']);
  const pTie2 = makePlayer('bot-1', ['A', '3']);
  const pTie3 = makePlayer('bot-2', ['9', '2']);
  const resTie = evaluateKabulShowdown([pTie1, pTie2, pTie3], 'human', 'kabul');
  assertEqual(resTie.callerSucceeded, false, 'tie fails kabul');
  assertEqual(resTie.shufflerId, 'human', 'caller becomes shuffler on tie');
  assertDeepEqual(resTie.winnerIds, ['bot-1'], 'other tied player wins');

  const resLose = evaluateKabulShowdown(
    [makePlayer('human', ['10']), makePlayer('bot-1', ['K', '2'])],
    'human',
    'kabul'
  );
  assertEqual(resLose.callerSucceeded, false, 'higher score fails');
  assertEqual(resLose.shufflerId, 'human', 'caller becomes shuffler on loss');
  assertDeepEqual(resLose.winnerIds, ['bot-1'], 'bot wins');
}

function testSlamPredicate(): void {
  const discardTop = makePlayer('d', ['7']).hand[0]!;
  const sameRank = makePlayer('a', ['7']).hand[0]!;
  const diffRank = makePlayer('b', ['8']).hand[0]!;
  assertEqual(canSlamCard(sameRank, discardTop), true, 'same rank slams');
  assertEqual(canSlamCard(diffRank, discardTop), false, 'diff rank fails');
  assertEqual(canSlamCard(sameRank, undefined), false, 'empty discard fails');
  assertEqual(
    canSlamCard(
      { id: 'joker-red', suit: 'hearts', rank: 'JOKER', humanKnown: true },
      { id: 'joker-black', suit: 'spades', rank: 'JOKER', humanKnown: true }
    ),
    true,
    'Jokers slam each other'
  );
}

const waitTick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

function testBotNeverTakesDiscard(): void {
  const brain = new BotBrain(BOT_PROFILES[0]!);
  const bot = makePlayer('bot-1', ['Q', 'Q', 'Q', 'Q']);
  const opp = makePlayer('human', ['A', '2', '3', '4']);
  const action = brain.chooseTurnAction(bot, [opp], false);
  assertEqual(action.action, 'draw_deck', 'bot never takes from discard pile');
}

async function testInitialPeekAndTutorialPause(): Promise<void> {
  const realEngine = new GameEngine({ instantTimers: false });
  assertEqual(realEngine.getState().settings.playerCount, 2, 'default player count is 2P');
  assertEqual(realEngine.getState().settings.cardBackColor, 'red', 'default card back is red');
  assertEqual(realEngine.getState().settings.crtEnabled, false, 'default CRT is disabled');
  realEngine.updateSettings({ cardBackColor: 'blue' });
  assertEqual(realEngine.getState().settings.cardBackColor, 'blue', 'card back updated to blue');

  realEngine.updateSettings({ speed: 'normal', playerCount: 4 });
  realEngine.startNewMatch(4);
  assertEqual(realEngine.getState().phase, 'FIRST_TURN_TOSS', 'new match starts with coin toss');

  // Pause via independent pause reasons: tutorial and menu do not overwrite each other.
  realEngine.setTutorialPaused(true);
  realEngine.setPauseReason('menu', true);
  await waitTick(180);
  assertEqual(realEngine.getState().tutorialPaused, true, 'paused by tutorial + menu');
  assertEqual(realEngine.getState().phase, 'FIRST_TURN_TOSS', 'coin toss frozen while paused');

  realEngine.setPauseReason('menu', false);
  assertEqual(realEngine.getState().tutorialPaused, true, 'still paused by tutorial after menu closes');
  realEngine.setTutorialPaused(false);
  assertEqual(realEngine.getState().tutorialPaused, false, 'resumed after both cleared');
  realEngine.returnToTitle();

  // Check coin toss -> dealing (empty discard) -> free pick any 2 of #1-#4 -> 10s peek timer!
  let tossWinnerId = '';
  let sawInitialPeekReady = false;
  let sawInitialDuration = 0;
  const engine = new GameEngine({
    instantTimers: false,
    onStateChange: (st) => {
      if (st.phase === 'FIRST_TURN_TOSS' && st.firstTurnToss?.stage === 'landed') {
        tossWinnerId = st.firstTurnToss.winnerId;
      }
      if (
        st.phase === 'INITIAL_PEEK' &&
        (st.localInitialPeekSlots?.length ?? 0) === 2 &&
        !sawInitialPeekReady
      ) {
        sawInitialPeekReady = true;
        sawInitialDuration = st.initialPeekDurationMs;
        engine.setTutorialPaused(true);
      }
    }
  });
  engine.updateSettings({ speed: 'fast' });
  engine.startNewMatch(4);

  let checks = 0;
  while (engine.getState().phase !== 'INITIAL_PEEK' && checks < 140) {
    await waitTick(35);
    checks++;
  }
  const peekStart = engine.getState();
  assertEqual(peekStart.phase, 'INITIAL_PEEK', 'entered INITIAL_PEEK after coin toss and dealing');
  assertOk(tossWinnerId.length > 0, 'coin toss picked first player winner');
  assertEqual(peekStart.discardPile.length, 0, 'round starts with empty discard pile');
  assertEqual(peekStart.drawPileCount, 40, '56-card deck minus 16 dealt cards leaves 40');
  assertDeepEqual(peekStart.localInitialPeekSlots ?? [], [], 'no cards forced open before selection');
  assertEqual(peekStart.initialPeekDurationMs, 0, 'peek timer waits until 2 cards chosen');

  // Cannot finish initial peek before picking 2 cards.
  engine.finishInitialPeek();
  assertEqual(engine.getState().phase, 'INITIAL_PEEK', 'cannot finish peek before selecting 2 cards');

  // Freely pick cards #2 (slot 1) and #4 (slot 3).
  engine.pickInitialPeekCard(1);
  assertEqual(engine.getState().initialPeekDurationMs, 0, 'timer waits after 1st chosen card');
  engine.pickInitialPeekCard(3);

  const afterPick = engine.getState();
  assertDeepEqual(
    (afterPick.peekReveal?.targets ?? []).map((t) => t.slotIndex),
    [1, 3],
    'freely picked slots [1, 3] opened for initial peek'
  );
  assertOk(sawInitialDuration >= 6500, `initial peek duration sufficient (${sawInitialDuration}ms)`);
  assertEqual(afterPick.tutorialPaused, true, 'paused during peek');

  await waitTick(100);
  assertEqual(engine.getState().phase, 'INITIAL_PEEK', 'still in INITIAL_PEEK while tutorial paused');
  engine.setTutorialPaused(false);
  engine.finishInitialPeek();
  const afterPeek = engine.getState();
  assertEqual(afterPeek.phase, 'TURN_CHOOSE', 'resumed and transitioned cleanly');
  assertEqual(
    afterPeek.players[afterPeek.currentPlayerIndex]?.id,
    tossWinnerId,
    'round 1 starts with coin toss winner'
  );
  engine.returnToTitle();
}

async function testFullEngineLifecycleAndNaturalExpressions(): Promise<void> {
  const engine = new GameEngine({ instantTimers: true });
  engine.startNewMatch(4);

  let waitStart = 0;
  while (engine.getState().phase !== 'INITIAL_PEEK' && waitStart < 80) {
    await waitTick(10);
    waitStart++;
  }

  let state = engine.getState();
  assertEqual(state.phase, 'INITIAL_PEEK', 'instant match reached INITIAL_PEEK after toss and deal');
  assertEqual(state.discardPile.length, 0, 'discard pile empty at round start');
  assertEqual(state.players.length, 4, 'player count');
  for (const p of state.players) {
    assertEqual(p.hand.length, 4, 'initial hand length');
  }

  let guard = 0;
  while (engine.getState().phase !== 'SHOWDOWN' && guard < 180) {
    guard++;
    state = engine.getState();
    const cur = state.players[state.currentPlayerIndex];

    if (state.phase === 'INITIAL_PEEK') {
      engine.pickInitialPeekCard(0);
      engine.pickInitialPeekCard(2);
      engine.finishInitialPeek();
    } else if (state.phase === 'SLAM_WINDOW') {
      const human = state.players[0]!;
      const top = state.discardPile[state.discardPile.length - 1];
      const matchIdx = top ? human.hand.findIndex((c) => c.rank === top.rank) : -1;
      if (matchIdx !== -1) {
        const beforeLen = human.hand.length;
        const res = engine.attemptSlam('human', matchIdx);
        assertEqual(res.success, true, 'valid slam');
        assertEqual(engine.getState().players[0]!.hand.length, beforeLen - 1, 'hand shrank');
        assertEqual(engine.getState().players[0]!.lastEmote, 'triumph', 'natural triumph emote on slam');
      } else {
        engine.skipSlamWindow();
      }
    } else if (cur?.isHuman) {
      if (state.phase === 'TURN_CHOOSE') {
        if (guard > 20 && state.kabulCallerId === null) {
          engine.humanCallKabul();
        } else {
          engine.humanDrawFromDeck();
        }
      } else if (state.phase === 'DRAWN_DECISION') {
        if (guard === 3) {
          // Fast swap triggers natural 'smirk' poker-face!
          engine.humanSwapDrawnWithSlot(2);
          assertEqual(engine.getState().players[0]!.lastEmote, 'smirk', 'fast swap triggers natural smirk');
        } else {
          engine.humanDiscardDrawn();
        }
      } else if (
        state.phase === 'SKILL_PEEK_SELF' ||
        state.phase === 'SKILL_J_SELF' ||
        state.phase === 'SKILL_Q_SELF'
      ) {
        engine.humanSelectCardForSkill('human', 0);
      } else if (
        state.phase === 'SKILL_SPY_OTHER' ||
        state.phase === 'SKILL_J_OTHER' ||
        state.phase === 'SKILL_Q_OTHER'
      ) {
        const targetBot = state.players.find((p) => !p.isHuman && p.hand.length > 0)!;
        engine.humanSelectCardForSkill(targetBot.id, 0);
      } else if (state.phase === 'SKILL_J_VIEW') {
        engine.humanCloseSkillPeek();
      } else if (state.phase === 'SKILL_Q_DECIDE') {
        engine.humanChooseQueenSwap(true);
      }
    }
    await waitTick(15);
  }

  state = engine.getState();
  assertEqual(state.phase, 'SHOWDOWN', 'reached showdown');
  assertOk(state.showdownResult !== null, 'showdown result present');
  const round1WinnerId = state.showdownResult!.winnerIds[0]!;

  let sawTossInRound2 = false;
  engine.startNextRound();
  await waitTick(80);

  if (engine.getState().phase === 'FIRST_TURN_TOSS') {
    sawTossInRound2 = true;
  }

  if (engine.getState().phase === 'SHUFFLE_PENALTY') {
    assertEqual(engine.getState().kabulCallerId, null, 'shuffle penalty clears stale kabulCallerId');
    assertEqual(engine.getState().finalTurnsRemaining, 0, 'shuffle penalty clears finalTurnsRemaining');
    if (engine.getState().shufflerId === 'human') {
      engine.performShuffleClick();
      engine.performShuffleClick();
      engine.performShuffleClick();
      engine.finishShuffleAndDeal();
    }
    await waitTick(80);
  }

  let r2Wait = 0;
  while (engine.getState().phase !== 'INITIAL_PEEK' && r2Wait < 40) {
    if (engine.getState().phase === 'FIRST_TURN_TOSS') sawTossInRound2 = true;
    await waitTick(10);
    r2Wait++;
  }
  assertEqual(sawTossInRound2, false, 'round 2 skips coin toss');
  assertEqual(engine.getState().discardPile.length, 0, 'round 2 starts with empty discard pile');

  if (engine.getState().phase === 'INITIAL_PEEK') {
    engine.pickInitialPeekCard(1);
    engine.pickInitialPeekCard(2);
    engine.finishInitialPeek();
  }
  const r2Turn = engine.getState();
  if (r2Turn.phase === 'TURN_CHOOSE') {
    assertEqual(
      r2Turn.players[r2Turn.currentPlayerIndex]?.id,
      round1WinnerId,
      'round 2 starts with previous round winner'
    );
  }
  await waitTick(15);
  const stBeforeWrongSlam = engine.getState();
  if (
    stBeforeWrongSlam.phase === 'TURN_CHOOSE' &&
    stBeforeWrongSlam.players[stBeforeWrongSlam.currentPlayerIndex]?.isHuman
  ) {
    engine.humanDrawFromDeck();
    await waitTick(10);
    if (engine.getState().phase === 'DRAWN_DECISION') {
      engine.humanSwapDrawnWithSlot(0);
      await waitTick(10);
    }
  }
  const slamState = engine.getState();
  if (slamState.phase === 'SLAM_WINDOW') {
    const human = slamState.players[0]!;
    const top = slamState.discardPile[slamState.discardPile.length - 1]!;
    const wrongIdx = human.hand.findIndex((c) => c.rank !== top.rank);
    if (wrongIdx !== -1) {
      const lenBefore = human.hand.length;
      const slamRes = engine.attemptSlam('human', wrongIdx);
      assertEqual(slamRes.success, false, 'wrong slam fails');
      assertEqual(engine.getState().players[0]!.hand.length, lenBefore + 1, 'penalty card added');
      assertEqual(engine.getState().players[0]!.lastEmote, 'shock', 'natural shock emote on missed slam');
    }
  }

  engine.returnToTitle();
}

function testCardVisualPipCountsAndCourtArt(): void {
  const numRanks = ['2', '3', '4', '5', '6', '7', '8', '9', '10'] as const;
  for (const rank of numRanks) {
    const html = renderCardFaceHtml({
      id: `test-${rank}`,
      suit: 'diamonds',
      rank,
      humanKnown: true
    });
    const pipMatches = html.match(/class="card-pip"/g) ?? [];
    const cornerMatches = html.match(/class="card-corner-pip"/g) ?? [];
    assertEqual(pipMatches.length, Number(rank), `pip count for rank ${rank}`);
    assertEqual(cornerMatches.length, 2, `corner pip count for standard ${rank}`);
    assertOk(html.includes('class="card-num-svg" viewBox="0 0 100 140"'), `classic svg viewBox for ${rank}`);

    const compactHtml = renderCardFaceHtml(
      {
        id: `test-compact-${rank}`,
        suit: 'spades',
        rank,
        humanKnown: false
      },
      true
    );
    const compactPipMatches = compactHtml.match(/class="card-pip"/g) ?? [];
    const compactCornerMatches = compactHtml.match(/class="card-corner-pip"/g) ?? [];
    assertEqual(compactPipMatches.length, Number(rank), `compact pip count for rank ${rank}`);
    assertEqual(compactCornerMatches.length, 1, `compact corner pip count for ${rank}`);
  }

  for (const rank of ['J', 'Q', 'K'] as const) {
    const html = renderCardFaceHtml({
      id: `test-${rank}`,
      suit: 'spades',
      rank,
      humanKnown: true
    });
    assertOk(html.includes('card-court-art'), `court art rendered for ${rank}`);
  }

  const kingHtml = renderCardFaceHtml({
    id: 'test-king',
    suit: 'hearts',
    rank: 'K',
    humanKnown: true
  });
  assertOk(kingHtml.includes('>0</text>'), 'King includes integrated 0 royal chest seal');
  assertOk(!kingHtml.includes('skill-ribbon'), 'King keeps card face free of internal text ribbon');

  const queenHtml = renderCardFaceHtml({
    id: 'test-queen',
    suit: 'hearts',
    rank: 'Q',
    humanKnown: true
  });
  assertOk(!queenHtml.includes('skill-ribbon'), 'Queen keeps card face free of internal text ribbon');

  const jokerHtml = renderCardFaceHtml({
    id: 'joker-red',
    suit: 'hearts',
    rank: 'JOKER',
    humanKnown: true
  });
  assertOk(jokerHtml.includes('card-joker-art'), 'Joker renders bespoke jester SVG artwork');
  assertOk(jokerHtml.includes('>-1</text>'), 'Joker includes integrated -1 seal medallion');
  assertOk(jokerHtml.includes('card-joker-neg'), 'Joker includes negative-point card styling class');
}

async function testLanguageSyncAndWrongSlashEvent(): Promise<void> {
  const events: string[] = [];
  const engine = new GameEngine({
    instantTimers: true,
    onEvent: (ev) => {
      events.push(ev.type);
    }
  });
  engine.updateSettings({ language: 'en' });
  assertEqual(engine.getState().players[0]?.name, 'You', 'EN mode names human You');
  engine.updateSettings({ language: 'id' });
  assertEqual(engine.getState().players[0]?.name, 'Kamu', 'ID mode names human Kamu');

  engine.startNewMatch(2);
  let guard = 0;
  while (engine.getState().phase !== 'TURN_CHOOSE' && guard < 80) {
    guard++;
    if (engine.getState().phase === 'INITIAL_PEEK') {
      engine.pickInitialPeekCard(0);
      engine.pickInitialPeekCard(1);
      engine.finishInitialPeek();
    }
    await waitTick(10);
  }
  const st = engine.getState();
  if (st.phase === 'TURN_CHOOSE' && st.players[st.currentPlayerIndex]?.isHuman) {
    engine.humanDrawFromDeck();
    await waitTick(10);
    if (engine.getState().phase === 'DRAWN_DECISION') {
      engine.humanSwapDrawnWithSlot(0);
      await waitTick(10);
    }
  }
  const slamState = engine.getState();
  if (slamState.phase === 'SLAM_WINDOW') {
    const human = slamState.players[0]!;
    const top = slamState.discardPile[slamState.discardPile.length - 1]!;
    const wrongIdx = human.hand.findIndex((c) => c.rank !== top.rank);
    if (wrongIdx !== -1) {
      engine.attemptSlam('human', wrongIdx);
      assertOk(events.includes('wrong_slash'), 'wrong slam emits wrong_slash visual event');
    }
  }
  engine.returnToTitle();
}

async function testCardByCardShowdownReveal(): Promise<void> {
  const seenSteps = new Set<number>();
  const engine = new GameEngine({
    instantTimers: true,
    onStateChange: (st) => {
      if (st.phase === 'SHOWDOWN') {
        seenSteps.add(st.showdownRevealStep);
      }
    }
  });
  engine.startNewMatch(2);

  let guard = 0;
  while (engine.getState().phase !== 'SHOWDOWN' && guard < 120) {
    guard++;
    const st = engine.getState();
    const cur = st.players[st.currentPlayerIndex];
    if (st.phase === 'INITIAL_PEEK') {
      engine.pickInitialPeekCard(0);
      engine.pickInitialPeekCard(1);
      engine.finishInitialPeek();
    } else if (st.phase === 'SLAM_WINDOW') {
      engine.skipSlamWindow();
    } else if (cur?.isHuman) {
      if (st.phase === 'TURN_CHOOSE') {
        engine.humanCallKabul();
      } else if (st.phase === 'DRAWN_DECISION') {
        engine.humanDiscardDrawn();
      } else if (st.phase === 'SKILL_PEEK_SELF' || st.phase === 'SKILL_J_SELF' || st.phase === 'SKILL_Q_SELF') {
        engine.humanSelectCardForSkill('human', 0);
      } else if (st.phase === 'SKILL_SPY_OTHER' || st.phase === 'SKILL_J_OTHER' || st.phase === 'SKILL_Q_OTHER') {
        const opp = st.players.find((p) => !p.isHuman && p.hand.length > 0)!;
        engine.humanSelectCardForSkill(opp.id, 0);
      } else if (st.phase === 'SKILL_J_VIEW') {
        engine.humanCloseSkillPeek();
      } else if (st.phase === 'SKILL_Q_DECIDE') {
        engine.humanChooseQueenSwap(false);
      }
    }
    await waitTick(10);
  }

  assertEqual(engine.getState().phase, 'SHOWDOWN', 'entered showdown for incremental reveal');
  let ticks = 0;
  while (!engine.getState().showdownModalReady && ticks < 120) {
    await waitTick(20);
    ticks++;
  }

  const finalState = engine.getState();
  assertEqual(finalState.showdownModalReady, true, 'showdown modal became ready after card reveals');
  const totalCards = finalState.players.reduce((sum, p) => sum + p.hand.length, 0);
  assertEqual(finalState.showdownRevealedKeys.length, totalCards, 'all table cards revealed card-by-card');
  assertOk(seenSteps.size >= totalCards, `observed incremental reveal ticks (${seenSteps.size}/${totalCards})`);

  for (const summary of finalState.showdownResult!.summaries) {
    assertEqual(
      finalState.showdownLiveScores[summary.playerId],
      summary.totalScore,
      `live tally matches total for ${summary.playerId}`
    );
  }

  // Verify skipShowdownReveal() finishes mid-reveal cleanly.
  const skipEngine = new GameEngine({
    instantTimers: true,
    onStateChange: (st) => {
      if (st.phase === 'SHOWDOWN' && !st.showdownModalReady) {
        skipEngine.skipShowdownReveal();
      }
    }
  });
  skipEngine.startNewMatch(2);
  let skipGuard = 0;
  while (skipEngine.getState().phase !== 'SHOWDOWN' && skipGuard < 100) {
    skipGuard++;
    const st = skipEngine.getState();
    const cur = st.players[st.currentPlayerIndex];
    if (st.phase === 'INITIAL_PEEK') {
      skipEngine.pickInitialPeekCard(0);
      skipEngine.pickInitialPeekCard(1);
      skipEngine.finishInitialPeek();
    } else if (st.phase === 'SLAM_WINDOW') skipEngine.skipSlamWindow();
    else if (cur?.isHuman && st.phase === 'TURN_CHOOSE') skipEngine.humanCallKabul();
    await waitTick(10);
  }
  const skipped = skipEngine.getState();
  assertEqual(skipped.phase, 'SHOWDOWN', 'skip test reached showdown');
  assertEqual(skipped.showdownModalReady, true, 'skipShowdownReveal immediately readied modal');
  const skipCards = skipped.players.reduce((sum, p) => sum + p.hand.length, 0);
  assertEqual(skipped.showdownRevealedKeys.length, skipCards, 'skipShowdownReveal exposed every card');

  engine.returnToTitle();
  skipEngine.returnToTitle();
}

function testStatsStoreAccumulation(): void {
  let stats = createEmptyStats();
  stats = applyStatDelta(stats, { kind: 'kabul_call', playerId: 'p1' });
  stats = applyStatDelta(stats, { kind: 'slam_success', playerId: 'p1' });
  stats = applyStatDelta(stats, { kind: 'slam_fail', playerId: 'p1' });
  stats = applyStatDelta(stats, {
    kind: 'round_finish',
    playerId: 'p1',
    won: true,
    kabulSucceeded: true,
    totalScore: 4
  });
  assertEqual(stats.roundsPlayed, 1, 'stats roundsPlayed');
  assertEqual(stats.humanWins, 1, 'stats humanWins');
  assertEqual(stats.kabulCalls, 1, 'stats kabulCalls');
  assertEqual(stats.kabulSuccesses, 1, 'stats kabulSuccesses');
  assertEqual(stats.successfulSlams, 1, 'stats successfulSlams');
  assertEqual(stats.failedSlams, 1, 'stats failedSlams');
  assertEqual(stats.bestScore, 4, 'stats first bestScore');

  // Negative Joker hand score (-2) must beat +4 bestScore.
  stats = applyStatDelta(stats, {
    kind: 'round_finish',
    playerId: 'p1',
    won: true,
    kabulSucceeded: false,
    totalScore: -2
  });
  assertEqual(stats.bestScore, -2, 'negative Joker bestScore overrides positive');

  stats = applyStatDelta(stats, {
    kind: 'round_finish',
    playerId: 'p1',
    won: false,
    kabulSucceeded: false,
    totalScore: 8
  });
  assertEqual(stats.roundsPlayed, 3, 'stats total roundsPlayed');
  assertEqual(stats.humanWins, 2, 'stats wins preserved after loss');
  assertEqual(stats.bestScore, -2, 'stats bestScore preserved after higher score');
}

function testCrtDefaultMigrationAndUnifiedCardBack(): void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  store.set(
    'kabul_arcade_settings_v2',
    JSON.stringify({
      crtEnabled: true,
      cardBackColor: 'blue',
      language: 'en'
    })
  );

  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    }
  } as Storage;

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: mockStorage
  });

  try {
    const migratedEngine = new GameEngine({ instantTimers: true });
    const migrated = migratedEngine.getState().settings;
    assertEqual(migrated.crtEnabled, false, 'legacy v2 crtEnabled forced off on migration');
    assertEqual(migrated.cardBackColor, 'blue', 'legacy v2 cardBackColor preserved');
    assertEqual(migrated.language, 'en', 'legacy v2 language preserved');

    const savedV3 = store.get('kabul_arcade_settings_v3');
    assertOk(typeof savedV3 === 'string', 'migrated settings written to v3 key');
    const parsedV3 = JSON.parse(savedV3!) as { crtEnabled?: boolean };
    assertEqual(parsedV3.crtEnabled, false, 'saved v3 enforces default CRT false');

    // Explicit user opt-in on v3 is remembered on future loads.
    migratedEngine.updateSettings({ crtEnabled: true });
    const optedInEngine = new GameEngine({ instantTimers: true });
    assertEqual(optedInEngine.getState().settings.crtEnabled, true, 'explicit CRT opt-in persists in v3');
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }

  const redBack = renderCardBackHtml(false, 'default', 'red');
  const blueDeckBack = renderCardBackHtml(false, 'deck', 'blue');
  assertOk(redBack.includes('class="card-back back-red '), 'red card back renders unified .card-back');
  assertOk(blueDeckBack.includes('class="card-back back-blue card-back-deck"'), 'blue deck back renders unified .card-back');
  assertOk(!redBack.includes('card-back-frame') && !redBack.includes('card-back-lattice'), 'red back omits fixed-px wrappers');
  assertOk(!blueDeckBack.includes('card-back-frame') && !blueDeckBack.includes('card-back-lattice'), 'blue back omits fixed-px wrappers');
}

async function testBotDrawnCardAndSkillHiddenFromHuman(): Promise<void> {
  let sawBotDrawnDecision = 0;
  let leakedBotDrawnCard = false;

  const engine = new GameEngine({
    instantTimers: false,
    onStateChange: (st) => {
      const cur = st.players[st.currentPlayerIndex];
      if (st.phase === 'DRAWN_DECISION' && cur && !cur.isHuman) {
        sawBotDrawnDecision++;
        if (st.drawnCard !== null) {
          leakedBotDrawnCard = true;
        }
        assertEqual(st.statusMessageKey, 'status.bot_thinking', 'bot draw uses generic thinking status');
      }
    }
  });
  engine.updateSettings({ speed: 'fast', playerCount: 4 });
  engine.startNewMatch(4);

  let guard = 0;
  while (sawBotDrawnDecision === 0 && guard < 240) {
    guard++;
    const st = engine.getState();
    const cur = st.players[st.currentPlayerIndex];
    if (st.phase === 'INITIAL_PEEK') {
      if ((st.localInitialPeekSlots?.length ?? 0) === 0) {
        engine.pickInitialPeekCard(0);
        engine.pickInitialPeekCard(1);
      }
      engine.finishInitialPeek();
    } else if (st.phase === 'TURN_CHOOSE' && cur?.isHuman) {
      engine.humanDrawFromDeck();
    } else if (st.phase === 'DRAWN_DECISION' && cur?.isHuman) {
      assertOk(st.drawnCard !== null, 'human still sees own drawnCard');
      engine.humanSwapDrawnWithSlot(0);
    } else if (st.phase === 'SLAM_WINDOW') {
      engine.skipSlamWindow();
    }
    await waitTick(45);
  }

  engine.returnToTitle();
  assertOk(sawBotDrawnDecision > 0, 'observed at least one bot DRAWN_DECISION state');
  assertEqual(leakedBotDrawnCard, false, 'bot drawnCard never leaked to Solo getState()');
}

async function testReadyCheckQuickEmoteAndSkillRankIntegrity(): Promise<void> {
  const events: string[] = [];
  const swapFlights: Array<{ from: string; to: string; faceUp: boolean }> = [];
  let earlyStopChecked = false;

  const engine = new GameEngine({
    instantTimers: true,
    onEvent: (ev) => {
      if (ev.type === 'quick_emote') {
        events.push(`${ev.playerId}:${ev.emote}`);
      } else if (ev.type === 'card_flight' && ev.flight.fromZone.playerId === 'human') {
        swapFlights.push({
          from: ev.flight.fromZone.type,
          to: ev.flight.toZone.type,
          faceUp: ev.flight.faceUp
        });
      }
    }
  });
  engine.startNewMatch(3);

  let waitStart = 0;
  while (engine.getState().phase !== 'INITIAL_PEEK' && waitStart < 80) {
    await waitTick(10);
    waitStart++;
  }

  // Quick emote works in-game and enforces 1200ms cooldown.
  const firstEmote = engine.triggerQuickEmote('human', 'laugh');
  const spamEmote = engine.triggerQuickEmote('human', 'fire');
  assertEqual(firstEmote, true, 'first quick emote accepted');
  assertEqual(spamEmote, false, 'rapid second quick emote blocked by cooldown');
  assertDeepEqual(events, ['human:laugh'], 'quick_emote event emitted once');

  // Verify swap emits both drawn -> hand AND hand -> discard flights.
  engine.pickInitialPeekCard(0);
  engine.pickInitialPeekCard(1);
  engine.finishInitialPeek();
  await waitTick(20);
  let swapWait = 0;
  while (engine.getState().players[engine.getState().currentPlayerIndex]?.id !== 'human' && swapWait < 60) {
    if (engine.getState().phase === 'SLAM_WINDOW') engine.skipSlamWindow();
    await waitTick(15);
    swapWait++;
  }
  if (engine.getState().phase === 'TURN_CHOOSE' && engine.getState().players[engine.getState().currentPlayerIndex]?.id === 'human') {
    swapFlights.length = 0;
    engine.humanDrawFromDeck();
    engine.humanSwapDrawnWithSlot(2);
    assertOk(
      swapFlights.some((f) => f.from === 'drawn' && f.to === 'hand' && !f.faceUp),
      'swap emits hidden drawn -> hand flight'
    );
    assertOk(
      swapFlights.some((f) => f.from === 'hand' && f.to === 'discard' && f.faceUp),
      'swap emits face-up hand -> discard flight'
    );
  }

  // Verify discarding 7/8/9/10 keeps exact activeSkillRank during SKILL_J_VIEW (never falsely 'J').
  const skillEngine = new GameEngine({ instantTimers: true });
  skillEngine.startNewMatch(2);

  let verifiedPeekSkillRank = false;
  let guard = 0;
  while ((!verifiedPeekSkillRank || !earlyStopChecked) && guard < 460) {
    guard++;
    const st = skillEngine.getState();
    const cur = st.players[st.currentPlayerIndex];
    if (st.phase === 'INITIAL_PEEK') {
      if ((st.localInitialPeekSlots?.length ?? 0) === 0) {
        skillEngine.pickInitialPeekCard(0);
        skillEngine.pickInitialPeekCard(1);
      }
      skillEngine.finishInitialPeek();
    } else if (st.phase === 'SLAM_WINDOW') {
      skillEngine.skipSlamWindow();
    } else if (st.phase === 'SHUFFLE_PENALTY') {
      if (st.shufflerId === 'human') {
        if (!earlyStopChecked) {
          // Cannot deal before 1 shuffle, CAN stop & deal cleanly after 1 shuffle (<3)!
          skillEngine.finishShuffleAndDeal();
          assertEqual(skillEngine.getState().phase, 'SHUFFLE_PENALTY', 'blocked dealing with 0 shuffles');
          skillEngine.performShuffleClick();
          assertEqual(skillEngine.getState().shuffleClicksDone, 1, '1 shuffle counted');
          skillEngine.finishShuffleAndDeal();
          assertOk(skillEngine.getState().phase !== 'SHUFFLE_PENALTY', 'allowed stopping shuffle early at 1/3');
          earlyStopChecked = true;
        } else {
          skillEngine.performShuffleClick();
          skillEngine.finishShuffleAndDeal();
        }
      }
    } else if (st.phase === 'SHOWDOWN') {
      if (!st.showdownModalReady) {
        skillEngine.skipShowdownReveal();
      } else {
        skillEngine.markNextRoundReady('human');
        await waitTick(35);
      }
    } else if (cur?.isHuman) {
      if (st.phase === 'TURN_CHOOSE') {
        skillEngine.humanDrawFromDeck();
      } else if (st.phase === 'DRAWN_DECISION') {
        const rank = st.drawnCard?.rank;
        if (!verifiedPeekSkillRank && (rank === '7' || rank === '8' || rank === '9' || rank === '10')) {
          skillEngine.humanDiscardDrawn();
          const afterDiscard = skillEngine.getState();
          if (afterDiscard.phase === 'SKILL_PEEK_SELF') {
            skillEngine.humanSelectCardForSkill('human', 0);
          } else if (afterDiscard.phase === 'SKILL_SPY_OTHER') {
            const bot = afterDiscard.players.find((p) => !p.isHuman && p.hand.length > 0)!;
            skillEngine.humanSelectCardForSkill(bot.id, 0);
          }
          const viewSt = skillEngine.getState();
          assertEqual(viewSt.phase, 'SKILL_J_VIEW', `rank ${rank} enters peek view`);
          assertEqual(viewSt.activeSkillRank, rank, `SKILL_J_VIEW preserves actual rank ${rank}`);
          assertEqual(viewSt.peekReveal?.sourceRank, rank, `peekReveal preserves sourceRank ${rank}`);
          verifiedPeekSkillRank = true;
          skillEngine.humanCloseSkillPeek();
        } else {
          skillEngine.humanDiscardDrawn();
        }
      } else if (st.phase === 'SKILL_PEEK_SELF' || st.phase === 'SKILL_J_SELF' || st.phase === 'SKILL_Q_SELF') {
        skillEngine.humanSelectCardForSkill('human', 0);
      } else if (st.phase === 'SKILL_SPY_OTHER' || st.phase === 'SKILL_J_OTHER' || st.phase === 'SKILL_Q_OTHER') {
        const bot = st.players.find((p) => !p.isHuman && p.hand.length > 0)!;
        skillEngine.humanSelectCardForSkill(bot.id, 0);
      } else if (st.phase === 'SKILL_J_VIEW') {
        skillEngine.humanCloseSkillPeek();
      } else if (st.phase === 'SKILL_Q_DECIDE') {
        skillEngine.humanChooseQueenSwap(false);
      }
    }
    await waitTick(10);
  }
  skillEngine.returnToTitle();

  // Direct test on Shuffle Penalty early stop (calling KABUL right away or forcing internal transition not needed if hit, guarantee via direct test loop if needed)
  if (!earlyStopChecked) {
    const shufEngine = new GameEngine({ instantTimers: true });
    let hitShuffle = false;
    for (let attempt = 0; attempt < 6 && !hitShuffle; attempt++) {
      shufEngine.startNewMatch(2);
      let sWait = 0;
      while (shufEngine.getState().phase !== 'SHOWDOWN' && sWait < 120) {
        sWait++;
        const st = shufEngine.getState();
        const cur = st.players[st.currentPlayerIndex];
        if (st.phase === 'INITIAL_PEEK') {
          if ((st.localInitialPeekSlots?.length ?? 0) === 0) {
            shufEngine.pickInitialPeekCard(0);
            shufEngine.pickInitialPeekCard(1);
          }
          shufEngine.finishInitialPeek();
        } else if (st.phase === 'SLAM_WINDOW') {
          shufEngine.skipSlamWindow();
        } else if (cur?.isHuman && st.phase === 'TURN_CHOOSE') {
          if (st.kabulCallerId === null) shufEngine.humanCallKabul();
          else shufEngine.humanDrawFromDeck();
        } else if (cur?.isHuman && st.phase === 'DRAWN_DECISION') {
          shufEngine.humanDiscardDrawn();
        }
        await waitTick(10);
      }
      if (shufEngine.getState().phase === 'SHOWDOWN') {
        shufEngine.markNextRoundReady('human');
        await waitTick(35);
        const r2 = shufEngine.getState();
        if (r2.phase === 'SHUFFLE_PENALTY' && r2.shufflerId === 'human') {
          shufEngine.finishShuffleAndDeal();
          assertEqual(shufEngine.getState().phase, 'SHUFFLE_PENALTY', 'blocked deal at 0 shuffles');
          shufEngine.performShuffleClick();
          shufEngine.finishShuffleAndDeal();
          assertOk(shufEngine.getState().phase !== 'SHUFFLE_PENALTY', 'allowed stop & deal after 1 shuffle');
          hitShuffle = true;
          earlyStopChecked = true;
        }
      }
    }
    shufEngine.returnToTitle();
  }

  // Test end-of-round markNextRoundReady explicitly via rapid Kabul.
  let sdGuard = 0;
  while (engine.getState().phase !== 'SHOWDOWN' && sdGuard < 140) {
    sdGuard++;
    const st = engine.getState();
    const cur = st.players[st.currentPlayerIndex];
    if (st.phase === 'INITIAL_PEEK') {
      if ((st.localInitialPeekSlots?.length ?? 0) === 0) {
        engine.pickInitialPeekCard(0);
        engine.pickInitialPeekCard(1);
      }
      engine.finishInitialPeek();
    } else if (st.phase === 'SLAM_WINDOW') {
      engine.skipSlamWindow();
    } else if (cur?.isHuman && st.phase === 'TURN_CHOOSE') {
      if (st.kabulCallerId === null) engine.humanCallKabul();
      else engine.humanDrawFromDeck();
    } else if (cur?.isHuman && st.phase === 'DRAWN_DECISION') {
      engine.humanSwapDrawnWithSlot(0);
    } else if (cur?.isHuman && st.phase === 'SKILL_J_VIEW') {
      engine.humanCloseSkillPeek();
    }
    await waitTick(12);
  }

  assertEqual(engine.getState().phase, 'SHOWDOWN', 'reached showdown to verify ready-check');
  assertDeepEqual(engine.getState().nextRoundReadyIds ?? [], [], 'no player marked ready initially');
  engine.markNextRoundReady('human');
  await waitTick(50);
  assertOk(engine.getState().phase !== 'SHOWDOWN', 'ready-check started round 2 after bots readied');

  engine.returnToTitle();
  assertOk(verifiedPeekSkillRank, 'verified 7/8/9/10 peek rank preserved in SKILL_J_VIEW');
}

async function run(): Promise<void> {
  testCardValuesAndSkills();
  testShowdownEvaluation();
  testSlamPredicate();
  testCardVisualPipCountsAndCourtArt();
  testStatsStoreAccumulation();
  testCrtDefaultMigrationAndUnifiedCardBack();
  testBotNeverTakesDiscard();
  await testBotDrawnCardAndSkillHiddenFromHuman();
  await testReadyCheckQuickEmoteAndSkillRankIntegrity();
  await testLanguageSyncAndWrongSlashEvent();
  await testInitialPeekAndTutorialPause();
  await testFullEngineLifecycleAndNaturalExpressions();
  await testCardByCardShowdownReveal();
  console.log('ALL KABUL RULE VERIFICATIONS PASSED');
}

void run();
