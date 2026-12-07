import type {
  Card,
  Player,
  Rank,
  ShowdownPlayerSummary,
  ShowdownResult,
  SkillType,
  Suit
} from './types.ts';

export const SUITS: readonly Suit[] = ['spades', 'hearts', 'diamonds', 'clubs'];
export const RANKS: readonly Rank[] = [
  'A',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  'J',
  'Q',
  'K'
];

export const MAX_HAND_SIZE = 8;

/**
 * Returns the Kabul point value for a card rank using the user's exact rules:
 * K = 0, A = 1, 2-10 = face value, J = 11, Q = 12.
 */
export function getCardValue(rank: Rank): number {
  switch (rank) {
    case 'JOKER':
      return -1;
    case 'K':
      return 0;
    case 'A':
      return 1;
    case 'J':
      return 11;
    case 'Q':
      return 12;
    default:
      return Number(rank);
  }
}

/**
 * Returns the skill unlocked when a drawn card is discarded directly:
 * 7/8 = peek own, 9/10 = spy opponent, J = peek own + opponent, Q = peek own + opponent & optional swap.
 */
export function getCardSkill(rank: Rank): SkillType {
  if (rank === '7' || rank === '8') return 'PEEK_SELF';
  if (rank === '9' || rank === '10') return 'SPY_OTHER';
  if (rank === 'J') return 'PEEK_BOTH';
  if (rank === 'Q') return 'PEEK_BOTH_AND_SWAP';
  return 'NONE';
}

export function isRedSuit(suit: Suit): boolean {
  return suit === 'hearts' || suit === 'diamonds';
}

export function getSuitSymbol(suit: Suit): string {
  switch (suit) {
    case 'spades':
      return '♠';
    case 'hearts':
      return '♥';
    case 'diamonds':
      return '♦';
    case 'clubs':
      return '♣';
  }
}

export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({
        id: `${suit}-${rank}`,
        suit,
        rank,
        humanKnown: false
      });
    }
  }
  // 56-card deck: 52 standard cards + 4 Jokers (2 red, 2 black), -1 point each.
  deck.push(
    {
      id: 'joker-red-1',
      suit: 'hearts',
      rank: 'JOKER',
      humanKnown: false
    },
    {
      id: 'joker-red-2',
      suit: 'diamonds',
      rank: 'JOKER',
      humanKnown: false
    },
    {
      id: 'joker-black-1',
      suit: 'spades',
      rank: 'JOKER',
      humanKnown: false
    },
    {
      id: 'joker-black-2',
      suit: 'clubs',
      rank: 'JOKER',
      humanKnown: false
    }
  );
  return deck;
}

export function shuffleDeck<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export function calculateHandScore(cards: readonly Card[]): number {
  let total = 0;
  for (const card of cards) {
    total += getCardValue(card.rank);
  }
  return total;
}

export function canSlamCard(card: Card, topDiscard: Card | undefined): boolean {
  if (!topDiscard) return false;
  return card.rank === topDiscard.rank;
}

/**
 * Evaluates Showdown results:
 * - If Kabul was called, caller MUST be strictly lower than every other player (`callerScore < minOtherScore`).
 * - If caller ties or loses, Kabul fails and `shufflerId` becomes `callerId` (must reshuffle & deal next game).
 * - Otherwise no shuffler penalty is assigned.
 */
export function evaluateKabulShowdown(
  players: readonly Player[],
  callerId: string | null,
  reason: 'kabul' | 'empty_hand' | 'deck_exhausted'
): ShowdownResult {
  const scores = players.map((p) => ({
    player: p,
    totalScore: calculateHandScore(p.hand),
    cardScores: p.hand.map((c) => getCardValue(c.rank))
  }));

  let callerSucceeded: boolean | null = null;
  let shufflerId: string | null = null;
  let winnerIds: string[] = [];

  if (callerId) {
    const callerEntry = scores.find((s) => s.player.id === callerId);
    const others = scores.filter((s) => s.player.id !== callerId);
    const minOtherScore = others.length > 0 ? Math.min(...others.map((o) => o.totalScore)) : Infinity;

    if (callerEntry && callerEntry.totalScore < minOtherScore) {
      callerSucceeded = true;
      winnerIds = [callerId];
      shufflerId = null;
    } else {
      callerSucceeded = false;
      shufflerId = callerId;
      // Lowest score among non-callers wins the round (tie breaks by fewer cards, else shared win).
      const bestNonCaller = others.filter((o) => o.totalScore === minOtherScore);
      const minCards = Math.min(...bestNonCaller.map((o) => o.player.hand.length));
      winnerIds = bestNonCaller
        .filter((o) => o.player.hand.length === minCards)
        .map((o) => o.player.id);
    }
  } else {
    const minScore = Math.min(...scores.map((s) => s.totalScore));
    const lowest = scores.filter((s) => s.totalScore === minScore);
    const minCards = Math.min(...lowest.map((o) => o.player.hand.length));
    winnerIds = lowest
      .filter((o) => o.player.hand.length === minCards)
      .map((o) => o.player.id);
  }

  const summaries: ShowdownPlayerSummary[] = scores.map((entry) => ({
    playerId: entry.player.id,
    name: entry.player.name,
    totalScore: entry.totalScore,
    cardScores: entry.cardScores,
    isCaller: entry.player.id === callerId,
    isWinner: winnerIds.includes(entry.player.id),
    isNewShuffler: entry.player.id === shufflerId
  }));

  return {
    callerId,
    callerSucceeded,
    winnerIds,
    shufflerId,
    reason,
    summaries
  };
}
