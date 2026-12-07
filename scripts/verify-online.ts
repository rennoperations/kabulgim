import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createKabulServer } from '../server/index.ts';
import { applyStatDelta, createEmptyStats } from '../src/game/StatsStore.ts';
import type { EngineEvent, GameState } from '../src/game/types.ts';
import type { ClientMessage, RoomLobbyState, ServerMessage } from '../src/net/protocol.ts';

function assertOk(cond: unknown, label: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${label}`);
  }
}

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed (${label}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

class TestClient {
  ws: WebSocket;
  playerId: string | null = null;
  lobby: RoomLobbyState | null = null;
  state: GameState | null = null;
  events: EngineEvent[] = [];
  errors: string[] = [];
  private listeners: Array<() => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      if (msg.type === 'room_joined') {
        this.playerId = msg.playerId;
        this.lobby = msg.lobby;
      } else if (msg.type === 'lobby_update') {
        this.lobby = msg.lobby;
      } else if (msg.type === 'game_state') {
        this.state = msg.state;
      } else if (msg.type === 'game_event') {
        this.events.push(msg.event);
      } else if (msg.type === 'error') {
        this.errors.push(msg.code);
      }
      this.notify();
    });
  }

  private notify(): void {
    const cbs = [...this.listeners];
    for (const cb of cbs) cb();
  }

  async waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (err) => reject(err));
    });
  }

  send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  async waitUntil(predicate: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
    if (predicate()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners = this.listeners.filter((fn) => fn !== check);
        reject(new Error(`Timeout waiting for: ${label}`));
      }, timeoutMs);

      const check = () => {
        if (predicate()) {
          clearTimeout(timer);
          this.listeners = this.listeners.filter((fn) => fn !== check);
          resolve();
        }
      };
      this.listeners.push(check);
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function run(): Promise<void> {
  const handle = createKabulServer({ instantTimers: false });
  await new Promise<void>((resolve) => {
    handle.server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = handle.server.address() as AddressInfo;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  const alice = new TestClient(wsUrl);
  const bob = new TestClient(wsUrl);

  try {
    await Promise.all([alice.waitOpen(), bob.waitOpen()]);

    // 1. Create room with 3 max players; verify cannot start with 1 player (no bots allowed).
    alice.send({ type: 'create_room', playerName: 'Alice', maxPlayers: 3, speed: 'fast' });
    await alice.waitUntil(() => alice.lobby !== null && alice.playerId === 'p1', 'alice joined room');
    const code = alice.lobby!.code;
    assertEqual(code.length, 5, '5-char room code');

    alice.send({ type: 'start_match' });
    await alice.waitUntil(() => alice.errors.includes('need_two_players'), 'blocked 1-player start');

    // 2. Bob joins by room code.
    bob.send({ type: 'join_room', roomCode: code, playerName: 'Bob' });
    await bob.waitUntil(() => bob.lobby !== null && bob.playerId === 'p2', 'bob joined room');
    await alice.waitUntil(() => alice.lobby!.members.length === 2, 'alice sees 2 members');
    assertEqual(alice.lobby!.members.every((m) => !m.name.includes('Bot')), true, 'human-only roster');

    // 3. Host adjusts room size to 2P and starts match.
    alice.send({ type: 'update_room', maxPlayers: 2, speed: 'fast' });
    await bob.waitUntil(() => bob.lobby!.maxPlayers === 2, 'lobby resized to 2P');
    alice.send({ type: 'start_match' });

    await Promise.all([
      alice.waitUntil(() => alice.state?.phase === 'FIRST_TURN_TOSS', 'alice coin toss', 3000),
      bob.waitUntil(() => bob.state?.phase === 'FIRST_TURN_TOSS', 'bob coin toss', 3000)
    ]);
    assertEqual(
      alice.state!.firstTurnToss?.winnerId ?? '',
      '',
      'toss winner stays hidden while coin flips'
    );

    await Promise.all([
      alice.waitUntil(() => alice.state?.phase === 'INITIAL_PEEK', 'alice initial peek', 6000),
      bob.waitUntil(() => bob.state?.phase === 'INITIAL_PEEK', 'bob initial peek', 6000)
    ]);

    const alicePeek = alice.state!;
    const bobPeek = bob.state!;
    assertEqual(alicePeek.players.length, 2, '2 players in game');
    assertOk(alicePeek.players.every((p) => p.isHuman), 'all players strictly human');
    assertEqual(alicePeek.discardPile.length, 0, 'online round 1 starts with empty discard pile');
    assertEqual(alicePeek.drawPileCount, 48, '56-card deck minus 8 dealt cards leaves 48');

    // 4. Anti-cheat check: before picking 2 cards all slots remain hidden; afterwards ONLY own 2 chosen slots reveal.
    assertOk(
      alicePeek.players.every((p) => p.hand.every((c) => c.hidden === true)),
      'all cards start hidden before picking 2 cards for alice'
    );
    assertOk(
      bobPeek.players.every((p) => p.hand.every((c) => c.hidden === true)),
      'all cards start hidden before picking 2 cards for bob'
    );
    alice.send({ type: 'game_action', action: { kind: 'ready_peek' } });
    await new Promise((r) => setTimeout(r, 80));
    assertEqual(Boolean(alice.state?.localInitialPeekReady), false, 'cannot finish peek before picking 2');

    // Alice freely chooses slots 0 & 3; Bob freely chooses slots 1 & 2.
    alice.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 0 } });
    alice.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 3 } });
    bob.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 1 } });
    bob.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 2 } });

    await Promise.all([
      alice.waitUntil(() => (alice.state?.localInitialPeekSlots?.length ?? 0) === 2, 'alice picked 2'),
      bob.waitUntil(() => (bob.state?.localInitialPeekSlots?.length ?? 0) === 2, 'bob picked 2')
    ]);

    const aP1 = alice.state!.players.find((p) => p.id === 'p1')!;
    const aP2 = alice.state!.players.find((p) => p.id === 'p2')!;
    assertEqual(Boolean(aP1.hand[0]?.hidden), false, 'alice sees own chosen slot 0');
    assertEqual(Boolean(aP1.hand[1]?.hidden), true, 'alice unchosen slot 1 stays hidden');
    assertEqual(Boolean(aP1.hand[2]?.hidden), true, 'alice unchosen slot 2 stays hidden');
    assertEqual(Boolean(aP1.hand[3]?.hidden), false, 'alice sees own chosen slot 3');
    assertOk(aP2.hand.every((c) => c.hidden === true), 'alice cannot inspect any bob card');

    const bP1 = bob.state!.players.find((p) => p.id === 'p1')!;
    const bP2 = bob.state!.players.find((p) => p.id === 'p2')!;
    assertOk(bP1.hand.every((c) => c.hidden === true), 'bob cannot inspect any alice card');
    assertEqual(Boolean(bP2.hand[0]?.hidden), true, 'bob unchosen slot 0 stays hidden');
    assertEqual(Boolean(bP2.hand[1]?.hidden), false, 'bob sees own chosen slot 1');
    assertEqual(Boolean(bP2.hand[2]?.hidden), false, 'bob sees own chosen slot 2');
    assertEqual(Boolean(bP2.hand[3]?.hidden), true, 'bob unchosen slot 3 stays hidden');

    // 5. Simultaneous ready peek -> TURN_CHOOSE for coin toss winner.
    alice.send({ type: 'game_action', action: { kind: 'ready_peek' } });
    await alice.waitUntil(() => alice.state?.localInitialPeekReady === true, 'alice ready');
    assertEqual(alice.state!.phase, 'INITIAL_PEEK', 'waits until bob is ready');

    bob.send({ type: 'game_action', action: { kind: 'ready_peek' } });
    await Promise.all([
      alice.waitUntil(() => alice.state?.phase === 'TURN_CHOOSE', 'turn choose alice'),
      bob.waitUntil(() => bob.state?.phase === 'TURN_CHOOSE', 'turn choose bob')
    ]);

    const firstPlayerId = alice.state!.players[alice.state!.currentPlayerIndex]!.id;
    const secondPlayerId = firstPlayerId === 'p1' ? 'p2' : 'p1';
    const firstClient = firstPlayerId === 'p1' ? alice : bob;
    const secondClient = firstPlayerId === 'p1' ? bob : alice;

    // 6. First player draws from Deck -> Second player MUST NOT see drawnCard or card flight face.
    secondClient.events = [];
    firstClient.send({ type: 'game_action', action: { kind: 'draw_deck' } });
    await Promise.all([
      firstClient.waitUntil(() => firstClient.state?.phase === 'DRAWN_DECISION', 'first drawn'),
      secondClient.waitUntil(() => secondClient.state?.phase === 'DRAWN_DECISION', 'second sees thinking')
    ]);
    assertOk(firstClient.state!.drawnCard !== null, 'first player sees own drawn card');
    assertEqual(secondClient.state!.drawnCard, null, 'other player never receives drawnCard');
    assertEqual(
      secondClient.state!.statusMessageKey,
      'status.online_player_thinking',
      'other player sees redacted thinking cue'
    );
    const drawFlightToOther = secondClient.events.find(
      (ev) => ev.type === 'card_flight' && ev.flight.toZone.type === 'drawn'
    );
    assertOk(
      drawFlightToOther &&
        drawFlightToOther.type === 'card_flight' &&
        !drawFlightToOther.flight.faceUp &&
        drawFlightToOther.flight.card.hidden === true,
      'other player draw card_flight hides face and card identity'
    );

    // Swap drawn card cleanly to skip skill branches & trigger Slam Window.
    firstClient.send({ type: 'game_action', action: { kind: 'swap_slot', slotIndex: 2 } });
    await Promise.all([
      alice.waitUntil(() => alice.state?.phase === 'SLAM_WINDOW', 'slam after swap alice'),
      bob.waitUntil(() => bob.state?.phase === 'SLAM_WINDOW', 'slam after swap bob')
    ]);

    // Both skip slam -> Second player's turn.
    alice.send({ type: 'game_action', action: { kind: 'skip_slam' } });
    bob.send({ type: 'game_action', action: { kind: 'skip_slam' } });
    await secondClient.waitUntil(
      () =>
        secondClient.state?.phase === 'TURN_CHOOSE' &&
        secondClient.state.players[secondClient.state.currentPlayerIndex]?.id === secondPlayerId,
      'second players turn'
    );

    // 7. Second player calls KABUL -> First player takes final turn -> Showdown -> Climax -> Ready!
    secondClient.send({ type: 'game_action', action: { kind: 'call_kabul' } });
    await firstClient.waitUntil(
      () =>
        firstClient.state?.phase === 'TURN_CHOOSE' &&
        firstClient.state.players[firstClient.state.currentPlayerIndex]?.id === firstPlayerId &&
        firstClient.state.kabulCallerId === secondPlayerId,
      'first player final turn after kabul'
    );

    firstClient.send({ type: 'game_action', action: { kind: 'draw_deck' } });
    await firstClient.waitUntil(() => firstClient.state?.phase === 'DRAWN_DECISION', 'final draw');
    firstClient.send({ type: 'game_action', action: { kind: 'swap_slot', slotIndex: 3 } });
    await alice.waitUntil(() => alice.state?.phase === 'SLAM_WINDOW', 'final slam window');
    alice.send({ type: 'game_action', action: { kind: 'skip_slam' } });
    bob.send({ type: 'game_action', action: { kind: 'skip_slam' } });

    await Promise.all([
      alice.waitUntil(() => alice.state?.showdownModalReady === true, 'alice showdown ready', 10000),
      bob.waitUntil(() => bob.state?.showdownModalReady === true, 'bob showdown ready', 10000)
    ]);

    assertOk(alice.state!.showdownResult !== null, 'alice got showdown result');
    assertOk(
      alice.events.some((ev) => ev.type === 'showdown_climax'),
      'alice received showdown_climax event'
    );
    assertOk(
      bob.events.some((ev) => ev.type === 'showdown_climax'),
      'bob received showdown_climax event'
    );
    assertOk(
      alice.state!.players.every((p) => p.hand.every((c) => !c.hidden)),
      'all cards unredacted after showdown reveal'
    );

    // Verify viewer-filtered authoritative stat_record events match Showdown outcome cleanly.
    const aliceStatEvents = alice.events.filter(
      (ev): ev is Extract<EngineEvent, { type: 'stat_record' }> => ev.type === 'stat_record'
    );
    const bobStatEvents = bob.events.filter(
      (ev): ev is Extract<EngineEvent, { type: 'stat_record' }> => ev.type === 'stat_record'
    );
    assertOk(
      aliceStatEvents.every((ev) => ev.stat.playerId === 'p1'),
      'alice only receives her own stat_record events'
    );
    assertOk(
      bobStatEvents.every((ev) => ev.stat.playerId === 'p2'),
      'bob only receives his own stat_record events'
    );
    assertEqual(
      aliceStatEvents.filter((ev) => ev.stat.kind === 'round_finish').length,
      1,
      'alice receives exactly one round_finish stat event'
    );
    assertEqual(
      bobStatEvents.filter((ev) => ev.stat.kind === 'round_finish').length,
      1,
      'bob receives exactly one round_finish stat event'
    );
    const firstStats = firstPlayerId === 'p1' ? aliceStatEvents : bobStatEvents;
    const secondStats = secondPlayerId === 'p1' ? aliceStatEvents : bobStatEvents;
    assertEqual(
      secondStats.filter((ev) => ev.stat.kind === 'kabul_call').length,
      1,
      'caller receives kabul_call stat event'
    );
    assertEqual(
      firstStats.filter((ev) => ev.stat.kind === 'kabul_call').length,
      0,
      'non-caller did not record kabul_call'
    );

    let aliceComputed = createEmptyStats();
    for (const ev of aliceStatEvents) aliceComputed = applyStatDelta(aliceComputed, ev.stat);
    let bobComputed = createEmptyStats();
    for (const ev of bobStatEvents) bobComputed = applyStatDelta(bobComputed, ev.stat);

    const sd = alice.state!.showdownResult!;
    const round1WinnerId = sd.winnerIds[0]!;
    const aliceSummary = sd.summaries.find((s) => s.playerId === 'p1')!;
    const bobSummary = sd.summaries.find((s) => s.playerId === 'p2')!;

    assertEqual(aliceComputed.roundsPlayed, 1, 'alice tracked 1 online round');
    assertEqual(aliceComputed.humanWins, aliceSummary.isWinner ? 1 : 0, 'alice online win matches showdown');
    assertEqual(aliceComputed.bestScore, aliceSummary.totalScore, 'alice online bestScore matches showdown');

    assertEqual(bobComputed.roundsPlayed, 1, 'bob tracked 1 online round');
    assertEqual(bobComputed.humanWins, bobSummary.isWinner ? 1 : 0, 'bob online win matches showdown');
    assertEqual(
      aliceComputed.kabulSuccesses,
      sd.callerId === 'p1' && sd.callerSucceeded ? 1 : 0,
      'alice online kabulSuccesses matches showdown'
    );
    assertEqual(
      bobComputed.kabulSuccesses,
      sd.callerId === 'p2' && sd.callerSucceeded ? 1 : 0,
      'bob online kabulSuccesses matches showdown'
    );
    assertEqual(bobComputed.bestScore, bobSummary.totalScore, 'bob online bestScore matches showdown');

    // 7b. Quick emote broadcasts to every connected viewer cleanly.
    alice.events = [];
    bob.events = [];
    alice.send({ type: 'game_action', action: { kind: 'quick_emote', emote: 'fire' } });
    await Promise.all([
      alice.waitUntil(
        () => alice.events.some((ev) => ev.type === 'quick_emote' && ev.emote === 'fire'),
        'alice receives own quick_emote'
      ),
      bob.waitUntil(
        () => bob.events.some((ev) => ev.type === 'quick_emote' && ev.emote === 'fire'),
        'bob receives alice quick_emote'
      )
    ]);

    // 8. Both players confirm ready for round 2 -> loading wait then start cleanly without coin toss!
    alice.send({ type: 'game_action', action: { kind: 'next_round' } });
    await Promise.all([
      alice.waitUntil(() => (alice.state?.nextRoundReadyIds ?? []).includes('p1'), 'alice marked ready'),
      bob.waitUntil(() => (bob.state?.nextRoundReadyIds ?? []).includes('p1'), 'bob sees alice ready')
    ]);
    assertEqual(alice.state!.phase, 'SHOWDOWN', 'round 2 waits for bob ready confirmation');

    bob.send({ type: 'game_action', action: { kind: 'next_round' } });
    await Promise.all([
      alice.waitUntil(
        () =>
          alice.state?.phase === 'SHUFFLE_PENALTY' ||
          alice.state?.phase === 'INITIAL_PEEK' ||
          alice.state?.phase === 'DEALING',
        'next round started for alice'
      ),
      bob.waitUntil(
        () =>
          bob.state?.phase === 'SHUFFLE_PENALTY' ||
          bob.state?.phase === 'INITIAL_PEEK' ||
          bob.state?.phase === 'DEALING',
        'next round started for bob'
      )
    ]);

    assertOk(alice.state!.phase !== 'FIRST_TURN_TOSS', 'round 2 does not repeat coin toss');

    if (alice.state?.phase === 'SHUFFLE_PENALTY' || bob.state?.phase === 'SHUFFLE_PENALTY') {
      const shufflerId = alice.state!.shufflerId!;
      assertEqual(shufflerId, secondPlayerId, 'failed caller gets shuffle penalty');
      secondClient.send({ type: 'game_action', action: { kind: 'shuffle_click' } });
      secondClient.send({ type: 'game_action', action: { kind: 'shuffle_click' } });
      secondClient.send({ type: 'game_action', action: { kind: 'shuffle_click' } });
      await secondClient.waitUntil(() => secondClient.state?.shuffleClicksDone === 3, 'shuffled 3 times');
      secondClient.send({ type: 'game_action', action: { kind: 'deal_cards' } });
    }

    await Promise.all([
      alice.waitUntil(() => alice.state?.phase === 'INITIAL_PEEK', 'round 2 peek alice', 5000),
      bob.waitUntil(() => bob.state?.phase === 'INITIAL_PEEK', 'round 2 peek bob', 5000)
    ]);
    assertEqual(alice.state!.discardPile.length, 0, 'round 2 discard pile starts empty');

    alice.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 1 } });
    alice.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 2 } });
    bob.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 0 } });
    bob.send({ type: 'game_action', action: { kind: 'pick_initial_peek', slotIndex: 3 } });
    await Promise.all([
      alice.waitUntil(() => (alice.state?.localInitialPeekSlots?.length ?? 0) === 2, 'r2 alice picked 2'),
      bob.waitUntil(() => (bob.state?.localInitialPeekSlots?.length ?? 0) === 2, 'r2 bob picked 2')
    ]);
    alice.send({ type: 'game_action', action: { kind: 'ready_peek' } });
    bob.send({ type: 'game_action', action: { kind: 'ready_peek' } });

    await alice.waitUntil(() => alice.state?.phase === 'TURN_CHOOSE', 'round 2 turn choose', 3000);
    assertEqual(
      alice.state!.players[alice.state!.currentPlayerIndex]?.id,
      round1WinnerId,
      'round 2 first turn belongs to round 1 winner'
    );

    console.log('ALL KABUL ONLINE MULTIPLAYER VERIFICATIONS PASSED');
  } finally {
    alice.close();
    bob.close();
    await handle.close();
  }
}

void run();
