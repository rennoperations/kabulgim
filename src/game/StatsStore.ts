import type { MatchStats, PlayerStatEvent } from './types.ts';

export const SOLO_STATS_STORAGE_KEY = 'kabul_arcade_stats_v1';
export const ONLINE_STATS_STORAGE_KEY = 'kabul_arcade_online_stats_v1';

export type StatsBucket = 'solo' | 'online';

function getStorageKey(bucket: StatsBucket): string {
  return bucket === 'online' ? ONLINE_STATS_STORAGE_KEY : SOLO_STATS_STORAGE_KEY;
}

export function createEmptyStats(): MatchStats {
  return {
    roundsPlayed: 0,
    humanWins: 0,
    kabulCalls: 0,
    kabulSuccesses: 0,
    successfulSlams: 0,
    failedSlams: 0,
    bestScore: null
  };
}

export function loadStats(bucket: StatsBucket): MatchStats {
  const fallback = createEmptyStats();
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(getStorageKey(bucket));
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<MatchStats>) };
  } catch {
    return fallback;
  }
}

export function saveStats(bucket: StatsBucket, stats: MatchStats): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getStorageKey(bucket), JSON.stringify(stats));
  } catch {
    // Ignore storage failures in incognito/sandboxed contexts.
  }
}

export function applyStatDelta(stats: MatchStats, delta: PlayerStatEvent): MatchStats {
  switch (delta.kind) {
    case 'kabul_call':
      return { ...stats, kabulCalls: stats.kabulCalls + 1 };
    case 'slam_success':
      return { ...stats, successfulSlams: stats.successfulSlams + 1 };
    case 'slam_fail':
      return { ...stats, failedSlams: stats.failedSlams + 1 };
    case 'round_finish':
      return {
        ...stats,
        roundsPlayed: stats.roundsPlayed + 1,
        humanWins: stats.humanWins + (delta.won ? 1 : 0),
        kabulSuccesses: stats.kabulSuccesses + (delta.kabulSucceeded ? 1 : 0),
        bestScore:
          stats.bestScore === null || delta.totalScore < stats.bestScore
            ? delta.totalScore
            : stats.bestScore
      };
  }
}
