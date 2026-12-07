import { getCardSkill, getCardValue } from './rules.ts';
import type { BehaviorSignal, BotPersonality, Card, EmoteType, Player } from './types.ts';

interface MemorySlot {
  estimatedValue: number;
  knownRank: Card['rank'] | null;
  confidence: number; // 0.0 to 1.0
  source: 'peeked' | 'behavior_signal' | 'unknown';
  updatedAt: number;
}

export interface BotProfile {
  id: string;
  name: string;
  personality: BotPersonality;
  slamDelayRangeMs: [number, number];
  trustSignalsWeight: number;
  bluffRate: number;
  unknownAssumedValue: number;
}

export const BOT_PROFILES: readonly BotProfile[] = [
  {
    id: 'bot-bimo',
    name: 'Bimo',
    personality: 'naive',
    slamDelayRangeMs: [1200, 1850],
    trustSignalsWeight: 0.85,
    bluffRate: 0.12,
    unknownAssumedValue: 6.5
  },
  {
    id: 'bot-raka',
    name: 'Raka',
    personality: 'bluffer',
    slamDelayRangeMs: [1000, 1650],
    trustSignalsWeight: 0.25,
    bluffRate: 0.65,
    unknownAssumedValue: 6.8
  },
  {
    id: 'bot-nadia',
    name: 'Nadia',
    personality: 'pokerface',
    slamDelayRangeMs: [880, 1380],
    trustSignalsWeight: 0.15,
    bluffRate: 0.06,
    unknownAssumedValue: 6.2
  }
];

/**
 * Fair memory-based Bot AI:
 * Bots ONLY know cards they legitimately saw during initial peek (left 2 cards: slots 0 & 1),
 * cards they drew/swapped themselves, or cards they spied via 7/8/9/10/J/Q.
 * They also read opponents' natural behavior cues (fast swap, hesitation sweat, slam reactions).
 */
export class BotBrain {
  readonly profile: BotProfile;
  private slotMemory = new Map<string, MemorySlot>();

  constructor(profile: BotProfile) {
    this.profile = profile;
  }

  reset(): void {
    this.slotMemory.clear();
  }

  private key(ownerId: string, slotIndex: number): string {
    return `${ownerId}:${slotIndex}`;
  }

  recordExactCard(ownerId: string, slotIndex: number, card: Card, now = Date.now()): void {
    this.slotMemory.set(this.key(ownerId, slotIndex), {
      estimatedValue: getCardValue(card.rank),
      knownRank: card.rank,
      confidence: 1.0,
      source: 'peeked',
      updatedAt: now
    });
  }

  invalidateSlot(ownerId: string, slotIndex: number): void {
    this.slotMemory.delete(this.key(ownerId, slotIndex));
  }

  handleSlotRemoved(ownerId: string, removedSlot: number, oldHandLength: number): void {
    this.slotMemory.delete(this.key(ownerId, removedSlot));
    for (let i = removedSlot + 1; i < oldHandLength; i++) {
      const mem = this.slotMemory.get(this.key(ownerId, i));
      this.slotMemory.delete(this.key(ownerId, i));
      if (mem) {
        this.slotMemory.set(this.key(ownerId, i - 1), mem);
      }
    }
  }

  handleSwapObserved(
    p1Id: string,
    slot1: number,
    p2Id: string,
    slot2: number,
    actorId: string,
    card1?: Card,
    card2?: Card
  ): void {
    const k1 = this.key(p1Id, slot1);
    const k2 = this.key(p2Id, slot2);
    if (actorId === this.profile.id && card1 && card2) {
      this.recordExactCard(p1Id, slot1, card2);
      this.recordExactCard(p2Id, slot2, card1);
      return;
    }
    const m1 = this.slotMemory.get(k1);
    const m2 = this.slotMemory.get(k2);
    this.slotMemory.delete(k1);
    this.slotMemory.delete(k2);
    if (m2 && m2.source === 'peeked') {
      this.slotMemory.set(k1, { ...m2, confidence: Math.max(0.75, m2.confidence - 0.1) });
    }
    if (m1 && m1.source === 'peeked') {
      this.slotMemory.set(k2, { ...m1, confidence: Math.max(0.75, m1.confidence - 0.1) });
    }
  }

  /**
   * Observes natural behavioral cues (timing, hesitation sweat, smirk) from another player.
   * Naive Bimo trusts fast swaps as low cards; bluffer Raka suspects a trap.
   */
  observeBehavior(
    senderId: string,
    signal: BehaviorSignal,
    hintSlot: { ownerId: string; slotIndex: number } | null,
    now = Date.now()
  ): void {
    if (senderId === this.profile.id || !hintSlot) return;
    const k = this.key(hintSlot.ownerId, hintSlot.slotIndex);
    const existing = this.slotMemory.get(k);
    if (existing && existing.source === 'peeked' && existing.confidence >= 0.9) {
      return;
    }

    let guessedValue = this.profile.unknownAssumedValue;
    if (signal === 'fast_swap' || signal === 'peeked_low') {
      guessedValue = this.profile.personality === 'bluffer' ? 8.2 : 1.5;
    } else if (signal === 'hesitated' || signal === 'peeked_high') {
      guessedValue = this.profile.personality === 'bluffer' ? 2.5 : 9.8;
    } else if (signal === 'missed_slam') {
      guessedValue = 7.5;
    } else {
      return;
    }

    this.slotMemory.set(k, {
      estimatedValue: guessedValue,
      knownRank: null,
      confidence: 0.3 + this.profile.trustSignalsWeight * 0.45,
      source: 'behavior_signal',
      updatedAt: now
    });
  }

  private getSlotEstimate(ownerId: string, slotIndex: number): MemorySlot {
    return (
      this.slotMemory.get(this.key(ownerId, slotIndex)) ?? {
        estimatedValue: this.profile.unknownAssumedValue,
        knownRank: null,
        confidence: 0.1,
        source: 'unknown',
        updatedAt: 0
      }
    );
  }

  private estimateOwnScore(self: Player): { total: number; knownCount: number } {
    let total = 0;
    let knownCount = 0;
    for (let i = 0; i < self.hand.length; i++) {
      const mem = this.getSlotEstimate(self.id, i);
      total += mem.estimatedValue;
      if (mem.source === 'peeked' && mem.confidence >= 0.9) {
        knownCount++;
      }
    }
    return { total, knownCount };
  }

  shouldCallKabul(self: Player, opponents: readonly Player[], kabulAlreadyCalled: boolean): boolean {
    if (kabulAlreadyCalled) return false;
    if (self.hand.length === 0) return true;
    const { total, knownCount } = this.estimateOwnScore(self);
    const knownRatio = knownCount / self.hand.length;

    const minOpponentHand = Math.min(...opponents.map((o) => o.hand.length));
    if (minOpponentHand <= 1 && total > 3) return false;

    if (this.profile.personality === 'pokerface') {
      return knownRatio >= 0.75 && total <= 5.5;
    }
    if (this.profile.personality === 'bluffer') {
      return knownRatio >= 0.5 && total <= 7.5;
    }
    return knownRatio >= 0.75 && total <= 6.5;
  }

  chooseTurnAction(
    self: Player,
    opponents: readonly Player[],
    kabulAlreadyCalled: boolean
  ): { action: 'call_kabul' } | { action: 'draw_deck' } {
    if (this.shouldCallKabul(self, opponents, kabulAlreadyCalled)) {
      return { action: 'call_kabul' };
    }

    return { action: 'draw_deck' };
  }

  chooseDrawnCardAction(
    self: Player,
    drawnCard: Card
  ): { action: 'swap'; slotIndex: number } | { action: 'discard' } {
    const drawnVal = getCardValue(drawnCard.rank);
    const skill = getCardSkill(drawnCard.rank);

    let worstKnownSlot = -1;
    let worstKnownVal = -Infinity;
    let firstUnknownSlot = -1;

    for (let i = 0; i < self.hand.length; i++) {
      const mem = this.getSlotEstimate(self.id, i);
      if (mem.source === 'peeked') {
        if (mem.estimatedValue > worstKnownVal) {
          worstKnownVal = mem.estimatedValue;
          worstKnownSlot = i;
        }
      } else if (firstUnknownSlot === -1) {
        firstUnknownSlot = i;
      }
    }

    if (skill !== 'NONE' && drawnVal >= 7) {
      if (worstKnownSlot !== -1 && worstKnownVal - drawnVal >= 4) {
        return { action: 'swap', slotIndex: worstKnownSlot };
      }
      return { action: 'discard' };
    }

    if (worstKnownSlot !== -1 && worstKnownVal > drawnVal + 1) {
      return { action: 'swap', slotIndex: worstKnownSlot };
    }
    if (drawnVal <= 4 && firstUnknownSlot !== -1) {
      return { action: 'swap', slotIndex: firstUnknownSlot };
    }
    if (drawnVal <= 2 && self.hand.length > 0 && (worstKnownSlot === -1 || worstKnownVal > drawnVal)) {
      return { action: 'swap', slotIndex: worstKnownSlot !== -1 ? worstKnownSlot : 0 };
    }

    return { action: 'discard' };
  }

  pickSelfSlotToPeek(self: Player): number {
    for (let i = 0; i < self.hand.length; i++) {
      const mem = this.getSlotEstimate(self.id, i);
      if (mem.source !== 'peeked') return i;
    }
    return Math.floor(Math.random() * self.hand.length);
  }

  pickOpponentTarget(
    opponents: readonly Player[],
    preferLowValue: boolean
  ): { playerId: string; slotIndex: number } {
    const validOpponents = opponents.filter((o) => o.hand.length > 0);
    if (validOpponents.length === 0) {
      return { playerId: opponents[0]?.id ?? '', slotIndex: 0 };
    }

    if (preferLowValue) {
      let bestTarget: { playerId: string; slotIndex: number; score: number } | null = null;
      for (const opp of validOpponents) {
        for (let i = 0; i < opp.hand.length; i++) {
          const mem = this.getSlotEstimate(opp.id, i);
          const score = mem.estimatedValue - mem.confidence * 2;
          if (!bestTarget || score < bestTarget.score) {
            bestTarget = { playerId: opp.id, slotIndex: i, score };
          }
        }
      }
      if (bestTarget && bestTarget.score <= 4.5) {
        return { playerId: bestTarget.playerId, slotIndex: bestTarget.slotIndex };
      }
    }

    const sortedOpps = [...validOpponents].sort((a, b) => a.hand.length - b.hand.length);
    for (const opp of sortedOpps) {
      for (let i = 0; i < opp.hand.length; i++) {
        const mem = this.getSlotEstimate(opp.id, i);
        if (mem.source !== 'peeked') {
          return { playerId: opp.id, slotIndex: i };
        }
      }
    }

    const fallbackOpp = sortedOpps[0]!;
    return {
      playerId: fallbackOpp.id,
      slotIndex: Math.floor(Math.random() * fallbackOpp.hand.length)
    };
  }

  pickSelfSlotForJOrQ(self: Player, willConsiderSwap: boolean): number {
    if (willConsiderSwap) {
      let worstSlot = -1;
      let worstVal = -Infinity;
      for (let i = 0; i < self.hand.length; i++) {
        const mem = this.getSlotEstimate(self.id, i);
        if (mem.source === 'peeked' && mem.estimatedValue > worstVal) {
          worstVal = mem.estimatedValue;
          worstSlot = i;
        }
      }
      if (worstSlot !== -1 && worstVal >= 7) return worstSlot;
    }
    return this.pickSelfSlotToPeek(self);
  }

  shouldQueenSwap(ownCard: Card, oppCard: Card): boolean {
    return getCardValue(oppCard.rank) < getCardValue(ownCard.rank);
  }

  findMatchingSlamSlot(self: Player, topDiscard: Card): { slotIndex: number; delayMs: number } | null {
    // Throwing away a -1 Joker only hurts the player's score unless it empties the hand.
    if (topDiscard.rank === 'JOKER' && self.hand.length > 1) {
      return null;
    }
    const candidates: number[] = [];
    for (let i = 0; i < self.hand.length; i++) {
      const mem = this.getSlotEstimate(self.id, i);
      if (mem.source === 'peeked' && mem.knownRank === topDiscard.rank) {
        candidates.push(i);
      }
    }
    if (candidates.length === 0) return null;
    const [minD, maxD] = this.profile.slamDelayRangeMs;
    const delayMs = minD + Math.random() * (maxD - minD);
    return { slotIndex: candidates[0]!, delayMs };
  }

  /**
   * Natural thinking cadence per bot personality:
   * Bimo hesitates visibly on high cards; Raka flips timing to bluff; Nadia stays steady.
   */
  getThinkDelayMs(cardValueSeen: number): number {
    if (this.profile.personality === 'pokerface') {
      return 880 + Math.random() * 240;
    }
    if (this.profile.personality === 'bluffer') {
      return cardValueSeen <= 3 ? 1350 + Math.random() * 450 : 720 + Math.random() * 280;
    }
    return cardValueSeen >= 9 ? 1350 + Math.random() * 450 : 700 + Math.random() * 260;
  }

  /** Natural poker-face reaction after seeing or deciding on a card. */
  pickNaturalReaction(cardValueSeen: number | null): EmoteType {
    const isBluff = Math.random() < this.profile.bluffRate;

    if (this.profile.personality === 'pokerface') {
      return Math.random() < 0.2 ? 'focused' : 'calm';
    }

    if (cardValueSeen === null) {
      return isBluff ? 'sweat' : 'focused';
    }

    if (cardValueSeen <= 2) {
      if (isBluff) return 'sweat';
      return Math.random() < 0.78 ? 'smirk' : 'calm';
    }

    if (cardValueSeen >= 9) {
      if (isBluff) return 'smirk';
      return Math.random() < 0.75 ? 'sweat' : 'focused';
    }

    return Math.random() < 0.35 ? 'focused' : 'calm';
  }
}
