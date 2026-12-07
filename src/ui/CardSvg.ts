import { getSuitSymbol, isRedSuit } from '../game/rules.ts';
import type { Card, CardBackColor, Rank, Suit } from '../game/types.ts';

function renderSuitShape(suit: Suit): string {
  switch (suit) {
    case 'diamonds':
      return '<path d="M0 -8.5 C2.2 -4.2 4.3 -2.1 7.6 0 C4.3 2.1 2.2 4.2 0 8.5 C-2.2 4.2 -4.3 2.1 -7.6 0 C-4.3 -2.1 -2.2 -4.2 0 -8.5 Z"/>';
    case 'hearts':
      return '<path d="M0 8.1 C-4.6 4.2 -8 0.5 -8 -3 C-8 -5.8 -5.7 -7.8 -3.2 -7.8 C-1.4 -7.8 -0.3 -6.7 0 -5.3 C0.3 -6.7 1.4 -7.8 3.2 -7.8 C5.7 -7.8 8 -5.8 8 -3 C8 0.5 4.6 4.2 0 8.1 Z"/>';
    case 'spades':
      return '<path d="M0 -8.5 C2.5 -4.4 7.6 -1.4 7.6 2.4 C7.6 4.9 5.5 6.4 3.4 6.4 C1.8 6.4 0.9 5.5 0.6 4.7 C0.8 6.4 1.6 7.8 3 8.5 H-3 C-1.6 7.8 -0.8 6.4 -0.6 4.7 C-0.9 5.5 -1.8 6.4 -3.4 6.4 C-5.5 6.4 -7.6 4.9 -7.6 2.4 C-7.6 -1.4 -2.5 -4.4 0 -8.5 Z"/>';
    case 'clubs':
      return '<circle cx="0" cy="-4.6" r="3.4"/><circle cx="-4.3" cy="1.1" r="3.4"/><circle cx="4.3" cy="1.1" r="3.4"/><path d="M-1.2 1.2 H1.2 C1.1 5.2 1.9 7.3 3.2 8.5 H-3.2 C-1.9 7.3 -1.1 5.2 -1.2 1.2 Z"/>';
  }
}

type PipCoord = readonly [x: number, y: number, invert: boolean];
type NumericPipRank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10';

const PIP_LAYOUTS: Record<NumericPipRank, { scale: number; coords: readonly PipCoord[] }> = {
  '2': {
    scale: 1.02,
    coords: [
      [50, 24, false],
      [50, 116, true]
    ]
  },
  '3': {
    scale: 1.02,
    coords: [
      [50, 24, false],
      [50, 70, false],
      [50, 116, true]
    ]
  },
  '4': {
    scale: 1.02,
    coords: [
      [34, 24, false],
      [66, 24, false],
      [34, 116, true],
      [66, 116, true]
    ]
  },
  '5': {
    scale: 1.02,
    coords: [
      [34, 24, false],
      [66, 24, false],
      [50, 70, false],
      [34, 116, true],
      [66, 116, true]
    ]
  },
  '6': {
    scale: 1.0,
    coords: [
      [34, 24, false],
      [66, 24, false],
      [34, 70, false],
      [66, 70, false],
      [34, 116, true],
      [66, 116, true]
    ]
  },
  '7': {
    scale: 0.98,
    coords: [
      [34, 24, false],
      [66, 24, false],
      [50, 47, false],
      [34, 70, false],
      [66, 70, false],
      [34, 116, true],
      [66, 116, true]
    ]
  },
  '8': {
    scale: 0.98,
    coords: [
      [34, 24, false],
      [66, 24, false],
      [50, 47, false],
      [34, 70, false],
      [66, 70, false],
      [50, 93, true],
      [34, 116, true],
      [66, 116, true]
    ]
  },
  '9': {
    scale: 0.92,
    coords: [
      [34, 23, false],
      [66, 23, false],
      [34, 54.3, false],
      [66, 54.3, false],
      [50, 70, false],
      [34, 85.7, true],
      [66, 85.7, true],
      [34, 117, true],
      [66, 117, true]
    ]
  },
  '10': {
    scale: 0.92,
    coords: [
      [34, 23, false],
      [66, 23, false],
      [50, 38.7, false],
      [34, 54.3, false],
      [66, 54.3, false],
      [34, 85.7, true],
      [66, 85.7, true],
      [50, 101.3, true],
      [34, 117, true],
      [66, 117, true]
    ]
  }
};

function isNumericPipRank(rank: Rank): rank is NumericPipRank {
  return Object.prototype.hasOwnProperty.call(PIP_LAYOUTS, rank);
}

function renderCornerIndexSvg(
  rank: NumericPipRank,
  shape: string,
  x: number,
  rankY: number,
  suitY: number,
  fontSize: number,
  suitScale: number
): string {
  const rankNode =
    rank === '10'
      ? `<text x="0" y="0" transform="translate(${x} ${rankY}) scale(0.72 1)" font-size="${fontSize}" font-weight="900" text-anchor="middle" font-family="Trebuchet MS, Segoe UI, system-ui, sans-serif">10</text>`
      : `<text x="${x}" y="${rankY}" font-size="${fontSize}" font-weight="900" text-anchor="middle" font-family="Trebuchet MS, Segoe UI, system-ui, sans-serif">${rank}</text>`;

  return `${rankNode}<g class="card-corner-pip" transform="translate(${x} ${suitY}) scale(${suitScale})">${shape}</g>`;
}

function renderNumericCardFaceSvg(rank: NumericPipRank, suit: Suit, compact: boolean): string {
  const spec = PIP_LAYOUTS[rank];
  const shape = renderSuitShape(suit);
  const pips = spec.coords
    .map(([x, y, invert]) => {
      const rot = invert ? ' rotate(180)' : '';
      return `<g class="card-pip" transform="translate(${x} ${y})${rot} scale(${spec.scale})">${shape}</g>`;
    })
    .join('');

  if (compact) {
    const corner = renderCornerIndexSvg(rank, shape, 14, 25, 34, 26, 0.5);
    return `<svg class="card-num-svg" viewBox="0 0 100 140" fill="currentColor" aria-hidden="true">${corner}<g transform="translate(5 5) scale(0.9)">${pips}</g></svg>`;
  }

  const topLeftCorner = renderCornerIndexSvg(rank, shape, 12, 23, 31, 22, 0.46);
  const bottomRightCorner = `<g transform="rotate(180 50 70)">${topLeftCorner}</g>`;
  return `<svg class="card-num-svg" viewBox="0 0 100 140" fill="currentColor" aria-hidden="true">${topLeftCorner}${bottomRightCorner}${pips}</svg>`;
}

function renderPipGridArt(rank: NumericPipRank, suit: Suit): string {
  const spec = PIP_LAYOUTS[rank];
  const shape = renderSuitShape(suit);
  const pips = spec.coords
    .map(([x, y, invert]) => {
      const rot = invert ? ' rotate(180)' : '';
      return `<g class="card-pip" transform="translate(${x} ${y})${rot} scale(${spec.scale})">${shape}</g>`;
    })
    .join('');

  return `<svg class="card-art-svg" viewBox="0 0 100 140" fill="currentColor" aria-hidden="true">${pips}</svg>`;
}

function renderAceArt(suit: Suit, red: boolean): string {
  const shape = renderSuitShape(suit);
  const frameStroke = red ? '#e11d48' : '#1e293b';
  return `
    <svg class="card-art-svg card-ace-art" viewBox="0 0 60 100" fill="currentColor" aria-hidden="true">
      <rect x="6" y="10" width="48" height="80" rx="6" fill="none" stroke="${frameStroke}" stroke-opacity="0.2" stroke-width="1.4"/>
      <polygon points="30,18 50,50 30,82 10,50" fill="none" stroke="#d97706" stroke-opacity="0.35" stroke-width="1.2"/>
      <circle cx="30" cy="24" r="1.8" fill="#d97706" opacity="0.65"/>
      <circle cx="30" cy="76" r="1.8" fill="#d97706" opacity="0.65"/>
      <g transform="translate(30 50) scale(2.15)">${shape}</g>
    </svg>
  `;
}

function renderJackArt(suit: Suit, red: boolean): string {
  const shape = renderSuitShape(suit);
  const primary = red ? '#be123c' : '#1e293b';
  const secondary = red ? '#9f1239' : '#0f172a';
  const backdrop = red ? '#fff1f2' : '#f1f5f9';
  const accent = red ? '#f59e0b' : '#38bdf8';

  return `
    <svg class="card-art-svg card-court-art" viewBox="0 0 60 100" aria-hidden="true">
      <rect x="3" y="4" width="54" height="92" rx="6" fill="${backdrop}" stroke="#b45309" stroke-width="1.5"/>
      <rect x="6" y="7" width="48" height="86" rx="4" fill="none" stroke="${primary}" stroke-opacity="0.28" stroke-width="1"/>
      <path d="M6 70 Q30 62 54 70 V93 H6 Z" fill="${secondary}" opacity="0.1"/>

      <!-- Halberd staff beside the knight -->
      <line x1="11" y1="22" x2="11" y2="90" stroke="#78350f" stroke-width="2" stroke-linecap="round"/>
      <path d="M11 22 L7 15 L15 19 L11 29 Z" fill="#94a3b8" stroke="#334155" stroke-width="0.9"/>

      <!-- Cavalier shoulders & tunic -->
      <path d="M13 91 C14 73 20 66 30 66 C40 66 46 73 47 91 Z" fill="${primary}"/>
      <path d="M18 91 L42 69 L45 73 L23 91 Z" fill="${accent}"/>
      <path d="M23 66 L30 76 L37 66 Z" fill="#fef3c7"/>

      <!-- Neck & confident face -->
      <rect x="26" y="57" width="8" height="10" rx="3" fill="#f3c6a0"/>
      <ellipse cx="30" cy="46" rx="11.5" ry="13.5" fill="#fbd7b9" stroke="#78350f" stroke-width="1.2"/>
      <path d="M19 42 C18 35 22 29 30 29 C38 29 42 35 41 42 Z" fill="#3f2718"/>
      <path d="M23 43 L27 44.5 M33 44.5 L37 43" stroke="#1e293b" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="25.5" cy="46.5" r="1.4" fill="#111827"/>
      <circle cx="34.5" cy="46.5" r="1.4" fill="#111827"/>
      <path d="M26.5 53 Q30.5 55.5 34.5 52" fill="none" stroke="#9a3412" stroke-width="1.4" stroke-linecap="round"/>

      <!-- Feathered cavalier cap -->
      <path d="M17 36 Q30 27 44 35 L42 39 Q30 34 18 39 Z" fill="${secondary}" stroke="#b45309" stroke-width="1"/>
      <path d="M20 33 L24 20 L34 21 L39 33 Z" fill="${primary}"/>
      <path d="M35 22 C43 16 49 18 46 26 C44 30 39 29 36 27 Z" fill="${accent}"/>

      <!-- Corner suit crest -->
      <g transform="translate(47 16) scale(0.55)" fill="${primary}">${shape}</g>
    </svg>
  `;
}

function renderQueenArt(suit: Suit, red: boolean): string {
  const shape = renderSuitShape(suit);
  const primary = red ? '#be123c' : '#1e293b';
  const royal = red ? '#881337' : '#312e81';
  const backdrop = red ? '#fff5f5' : '#eef2ff';

  return `
    <svg class="card-art-svg card-court-art" viewBox="0 0 60 100" aria-hidden="true">
      <rect x="3" y="4" width="54" height="92" rx="6" fill="${backdrop}" stroke="#b45309" stroke-width="1.5"/>
      <rect x="6" y="7" width="48" height="86" rx="4" fill="none" stroke="#d97706" stroke-opacity="0.35" stroke-width="1"/>

      <!-- Flowing royal hair & veil -->
      <path d="M16 43 C14 54 15 68 18 74 H42 C45 68 46 54 44 43 C44 31 38 24 30 24 C22 24 16 31 16 43 Z" fill="#3b2314"/>

      <!-- Royal high-collared gown -->
      <path d="M12 91 C13 72 20 65 30 65 C40 65 47 72 48 91 Z" fill="${royal}"/>
      <path d="M22 65 L30 79 L38 65 Z" fill="${primary}"/>
      <circle cx="25" cy="67" r="1.4" fill="#fef9c3"/>
      <circle cx="30" cy="68.5" r="1.5" fill="#fef9c3"/>
      <circle cx="35" cy="67" r="1.4" fill="#fef9c3"/>

      <!-- Neck & poised face -->
      <rect x="26.5" y="56" width="7" height="10" rx="3" fill="#fce0c8"/>
      <ellipse cx="30" cy="45" rx="10.8" ry="12.8" fill="#fde3cb" stroke="#9a5c32" stroke-width="1.1"/>
      <path d="M20 39 Q25 32 30 35 Q35 32 40 39 C38 30 22 30 20 39 Z" fill="#3b2314"/>
      <circle cx="25.5" cy="45" r="1.4" fill="#111827"/>
      <circle cx="34.5" cy="45" r="1.4" fill="#111827"/>
      <path d="M26.5 52.5 Q30 54.5 33.5 52.5" fill="none" stroke="#be123c" stroke-width="1.5" stroke-linecap="round"/>

      <!-- Jeweled 3-point tiara -->
      <path d="M19 32 L21 20 L26 26 L30 16 L34 26 L39 20 L41 32 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.1" stroke-linejoin="round"/>
      <circle cx="30" cy="24" r="1.8" fill="${primary}"/>
      <circle cx="23.5" cy="28" r="1.2" fill="#fef08a"/>
      <circle cx="36.5" cy="28" r="1.2" fill="#fef08a"/>

      <!-- Suit medallion & rose accent -->
      <circle cx="13" cy="80" r="4.8" fill="${primary}" stroke="#fef3c7" stroke-width="1"/>
      <circle cx="13" cy="80" r="2.1" fill="#fbbf24"/>
      <g transform="translate(47 16) scale(0.55)" fill="${primary}">${shape}</g>
    </svg>
  `;
}

function renderKingArt(suit: Suit, red: boolean): string {
  const shape = renderSuitShape(suit);
  const primary = red ? '#b91c1c' : '#1e293b';
  const cloak = red ? '#9f1239' : '#0f172a';
  const backdrop = '#fffbeb';

  return `
    <svg class="card-art-svg card-court-art" viewBox="0 0 60 100" aria-hidden="true">
      <rect x="3" y="4" width="54" height="92" rx="6" fill="${backdrop}" stroke="#d97706" stroke-width="1.8"/>
      <rect x="6" y="7" width="48" height="86" rx="4" fill="none" stroke="#b45309" stroke-opacity="0.32" stroke-width="1"/>

      <!-- Royal cloak & ermine collar -->
      <path d="M11 91 C12 71 19 63 30 63 C41 63 48 71 49 91 Z" fill="${cloak}"/>
      <path d="M16 64 Q30 70 44 64 L41 72 Q30 76 19 72 Z" fill="#fef3c7" stroke="#b45309" stroke-width="0.9"/>

      <!-- Face & regal beard -->
      <ellipse cx="30" cy="43" rx="11.5" ry="13" fill="#fbd7b9" stroke="#78350f" stroke-width="1.2"/>
      <path d="M19 46 C19 58 24 64 30 64 C36 64 41 58 41 46 C38 51 34 52 30 52 C26 52 22 51 19 46 Z" fill="#e2e8f0" stroke="#475569" stroke-width="1"/>
      <path d="M23 51 Q30 48 37 51" fill="none" stroke="#475569" stroke-width="2" stroke-linecap="round"/>
      <path d="M23 39 H27 M33 39 H37" stroke="#334155" stroke-width="1.5" stroke-linecap="round"/>
      <circle cx="25.5" cy="43" r="1.4" fill="#111827"/>
      <circle cx="34.5" cy="43" r="1.4" fill="#111827"/>

      <!-- Grand 5-point crown -->
      <path d="M17 31 L19 16 L24.5 23 L30 12 L35.5 23 L41 16 L43 31 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.2" stroke-linejoin="round"/>
      <circle cx="30" cy="21" r="2" fill="${primary}"/>
      <circle cx="22.5" cy="26" r="1.4" fill="#fef08a"/>
      <circle cx="37.5" cy="26" r="1.4" fill="#fef08a"/>

      <!-- Royal scepter topped with card suit -->
      <line x1="12" y1="30" x2="12" y2="91" stroke="#b45309" stroke-width="2.2" stroke-linecap="round"/>
      <g transform="translate(12 24) scale(0.5)" fill="#b45309">${shape}</g>

      <!-- Signature "0" royal seal medallion on King's chest -->
      <circle cx="30" cy="81" r="7.5" fill="#f59e0b" stroke="#78350f" stroke-width="1.3"/>
      <text x="30" y="84.8" text-anchor="middle" font-size="10.5" font-weight="900" fill="#1c1306" font-family="Trebuchet MS, Segoe UI, sans-serif">0</text>

      <!-- Suit crest -->
      <g transform="translate(47 16) scale(0.55)" fill="${primary}">${shape}</g>
    </svg>
  `;
}

function renderJokerArt(red: boolean): string {
  const coatPrimary = red ? '#be123c' : '#1e1b4b';
  const coatAccent = red ? '#f59e0b' : '#06b6d4';
  const bellGold = '#fbbf24';
  const backdrop = red ? '#fff1f2' : '#eef2ff';
  const border = red ? '#e11d48' : '#0891b2';
  const badgeBg = red ? '#e11d48' : '#0284c7';

  return `
    <svg class="card-art-svg card-court-art card-joker-art" viewBox="0 0 60 100" aria-hidden="true">
      <rect x="3" y="4" width="54" height="92" rx="6" fill="${backdrop}" stroke="${border}" stroke-width="1.8"/>
      <rect x="6" y="7" width="48" height="86" rx="4" fill="none" stroke="${coatAccent}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3 2"/>

      <!-- Cosmic sparkle halo -->
      <path d="M13 18 L14.2 21 L17 22 L14.2 23 L13 26 L11.8 23 L9 22 L11.8 21 Z" fill="${coatAccent}"/>
      <path d="M47 16 L48 18.4 L50.4 19.4 L48 20.4 L47 22.8 L46 20.4 L43.6 19.4 L46 18.4 Z" fill="${bellGold}"/>

      <!-- Jester motley collar & diamond tunic -->
      <path d="M10 91 C11 72 19 63 30 63 C41 63 49 72 50 91 Z" fill="${coatPrimary}"/>
      <path d="M16 64 L22 72 L30 65 L38 72 L44 64 L40 60 Q30 64 20 60 Z" fill="${coatAccent}" stroke="#1e293b" stroke-width="0.9"/>
      <circle cx="22" cy="72" r="1.7" fill="${bellGold}"/>
      <circle cx="38" cy="72" r="1.7" fill="${bellGold}"/>

      <!-- Face & playful grin -->
      <ellipse cx="30" cy="45" rx="11" ry="12.5" fill="#fde3cb" stroke="#334155" stroke-width="1.2"/>
      <path d="M23 42 L27 40 M37 42 L33 40" stroke="#1e293b" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="25.5" cy="45" r="1.4" fill="#0f172a"/>
      <circle cx="34.5" cy="45" r="1.4" fill="#0f172a"/>
      <polygon points="34.5,48.5 36.2,50 34.5,51.5 32.8,50" fill="${border}" opacity="0.75"/>
      <path d="M24.5 51.5 Q30 56 35.5 51.5" fill="none" stroke="${border}" stroke-width="1.6" stroke-linecap="round"/>

      <!-- 3-horn jester cap with golden bells -->
      <path d="M19 37 C14 25 11 19 15 16 C18 14 23 23 25 32 C26 20 29 11 30 11 C31 11 34 20 35 32 C37 23 42 14 45 16 C49 19 46 25 41 37 Q30 33 19 37 Z" fill="${coatPrimary}" stroke="#0f172a" stroke-width="1"/>
      <path d="M25 32 C26 20 29 11 30 11 C31 11 34 20 35 32 Z" fill="${coatAccent}"/>
      <circle cx="13.5" cy="17" r="2.3" fill="${bellGold}" stroke="#78350f" stroke-width="0.8"/>
      <circle cx="30" cy="10.5" r="2.5" fill="${bellGold}" stroke="#78350f" stroke-width="0.8"/>
      <circle cx="46.5" cy="17" r="2.3" fill="${bellGold}" stroke="#78350f" stroke-width="0.8"/>

      <!-- Signature "-1" medallion -->
      <circle cx="30" cy="81" r="8.2" fill="${badgeBg}" stroke="#fef3c7" stroke-width="1.4"/>
      <text x="30" y="84.8" text-anchor="middle" font-size="10.2" font-weight="900" fill="#ffffff" font-family="Trebuchet MS, Segoe UI, sans-serif">-1</text>
    </svg>
  `;
}

function renderCardCenterArtwork(rank: Rank, suit: Suit, red: boolean): string {
  switch (rank) {
    case 'JOKER':
      return renderJokerArt(red);
    case 'A':
      return renderAceArt(suit, red);
    case 'J':
      return renderJackArt(suit, red);
    case 'Q':
      return renderQueenArt(suit, red);
    case 'K':
      return renderKingArt(suit, red);
    default:
      return renderPipGridArt(rank, suit);
  }
}

export function renderCardFaceHtml(card: Card, compact = false): string {
  const red = isRedSuit(card.suit);
  const colorClass = red ? 'suit-red' : 'suit-dark';

  if (isNumericPipRank(card.rank)) {
    return `
      <div class="card-face ${colorClass} card-num-classic ${compact ? 'card-compact' : ''}">
        ${renderNumericCardFaceSvg(card.rank, card.suit, compact)}
        <div class="card-glare"></div>
      </div>
    `;
  }

  const symbol = getSuitSymbol(card.suit);
  const isJoker = card.rank === 'JOKER';
  const isKing = card.rank === 'K';
  const cornerRank = isJoker ? 'JK' : card.rank;
  const cornerSymbol = isJoker ? '★' : symbol;
  const kingClass = isKing ? 'card-king-zero' : '';
  const jokerClass = isJoker ? 'card-joker-neg' : '';

  const centerGraphic = renderCardCenterArtwork(card.rank, card.suit, red);

  return `
    <div class="card-face ${colorClass} ${kingClass} ${jokerClass} ${compact ? 'card-compact' : ''}">
      <div class="card-glare"></div>
      <div class="card-corner top-left">
        <span class="card-rank">${cornerRank}</span>
        <span class="card-suit">${cornerSymbol}</span>
      </div>
      <div class="card-art-zone">
        ${centerGraphic}
      </div>
      ${
        compact
          ? ''
          : `<div class="card-corner bottom-right">
               <span class="card-rank">${cornerRank}</span>
               <span class="card-suit">${cornerSymbol}</span>
             </div>`
      }
    </div>
  `;
}

export function renderCardBackHtml(
  knownDot = false,
  variant: 'default' | 'deck' = 'default',
  color: CardBackColor = 'red'
): string {
  const colorClass = color === 'blue' ? 'back-blue' : 'back-red';
  return `
    <div class="card-back ${colorClass} ${variant === 'deck' ? 'card-back-deck' : ''}">
      <div class="card-glare"></div>
      ${knownDot ? '<span class="known-dot" title="Sudah kamu intip"></span>' : ''}
    </div>
  `;
}
