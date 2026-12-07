import type { BotPersonality, EmoteType, Player } from '../game/types.ts';

function getPalette(id: string, personality?: BotPersonality): {
  bg: string;
  accent: string;
  trim: string;
} {
  if (id === 'human') {
    return { bg: '#1b2a38', accent: '#38bdf8', trim: '#e5be67' };
  }
  switch (personality) {
    case 'naive':
      return { bg: '#1e3528', accent: '#34d399', trim: '#e5be67' };
    case 'bluffer':
      return { bg: '#3c1b28', accent: '#fb7185', trim: '#e5be67' };
    case 'pokerface':
      return { bg: '#25213c', accent: '#c4b5fd', trim: '#e5be67' };
    default:
      return { bg: '#222631', accent: '#94a3b8', trim: '#e5be67' };
  }
}

function getGazeOffset(gaze: Player['gazeTarget']): { dx: number; dy: number } {
  switch (gaze) {
    case 'deck':
      return { dx: -2.2, dy: 1.0 };
    case 'discard':
      return { dx: 2.2, dy: 1.0 };
    case 'hand':
      return { dx: 0, dy: 2.2 };
    case 'opponent':
      return { dx: 0, dy: -1.8 };
    default:
      return { dx: 0, dy: 0 };
  }
}

function getFaceParts(emote: EmoteType, isHuman: boolean, gaze: Player['gazeTarget']): string {
  const { dx, dy } = getGazeOffset(gaze);
  const pupilGroupAttr = isHuman
    ? 'class="human-pupils"'
    : `transform="translate(${dx}, ${dy})"`;

  switch (emote) {
    case 'smirk':
      return `
        <path d="M20 25 Q26 22 32 25" stroke="#0f172a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
        <path d="M40 25 Q46 22 52 25" stroke="#0f172a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
        <g ${pupilGroupAttr}>
          <circle cx="26" cy="31" r="2.9" fill="#0f172a"/>
          <circle cx="46" cy="31" r="2.9" fill="#0f172a"/>
        </g>
        <path d="M27 45 Q38 49 47 41" stroke="#0f172a" stroke-width="2.7" fill="none" stroke-linecap="round"/>
      `;
    case 'triumph':
      return `
        <path d="M21 31 Q26 26 31 31" stroke="#0f172a" stroke-width="3" fill="none" stroke-linecap="round"/>
        <path d="M41 31 Q46 26 51 31" stroke="#0f172a" stroke-width="3" fill="none" stroke-linecap="round"/>
        <path d="M24 42 Q36 52 48 42" stroke="#0f172a" stroke-width="3" fill="none" stroke-linecap="round"/>
        <circle cx="21" cy="38" r="3" fill="#fb7185" opacity="0.5"/>
        <circle cx="51" cy="38" r="3" fill="#fb7185" opacity="0.5"/>
      `;
    case 'sweat':
      return `
        <path d="M20 26 L31 23" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <path d="M41 23 L52 26" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <circle cx="26" cy="32" r="3.8" fill="#fff" stroke="#0f172a" stroke-width="1.8"/>
        <circle cx="46" cy="32" r="3.8" fill="#fff" stroke="#0f172a" stroke-width="1.8"/>
        <g ${pupilGroupAttr}>
          <circle cx="26" cy="32" r="2.1" fill="#0f172a"/>
          <circle cx="46" cy="32" r="2.1" fill="#0f172a"/>
        </g>
        <path d="M26 45 Q31 42 36 45 T46 44" stroke="#0f172a" stroke-width="2.6" fill="none" stroke-linecap="round"/>
        <path d="M56 22 C56 22 61 29 59 33 C58 35 54 35 53 33 C51 29 56 22 56 22 Z" fill="#38bdf8" stroke="#0f172a" stroke-width="1.3"/>
      `;
    case 'shock':
      return `
        <line x1="20" y1="21" x2="31" y2="24" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <line x1="52" y1="21" x2="41" y2="24" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <circle cx="26" cy="31" r="4.5" fill="#fff" stroke="#0f172a" stroke-width="2"/>
        <circle cx="46" cy="31" r="4.5" fill="#fff" stroke="#0f172a" stroke-width="2"/>
        <g ${pupilGroupAttr}>
          <circle cx="26" cy="31" r="1.8" fill="#0f172a"/>
          <circle cx="46" cy="31" r="1.8" fill="#0f172a"/>
        </g>
        <ellipse cx="36" cy="46" rx="5.2" ry="6" fill="#0f172a"/>
      `;
    case 'glare':
      return `
        <line x1="20" y1="23" x2="32" y2="27" stroke="#0f172a" stroke-width="2.8" stroke-linecap="round"/>
        <line x1="52" y1="23" x2="40" y2="27" stroke="#0f172a" stroke-width="2.8" stroke-linecap="round"/>
        <rect x="21" y="29" width="10" height="5" rx="2.5" fill="#0f172a"/>
        <rect x="41" y="29" width="10" height="5" rx="2.5" fill="#0f172a"/>
        <line x1="28" y1="45" x2="44" y2="44" stroke="#0f172a" stroke-width="2.8" stroke-linecap="round"/>
      `;
    case 'focused':
      return `
        <line x1="20" y1="25" x2="32" y2="27" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <line x1="52" y1="25" x2="40" y2="27" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
        <g ${pupilGroupAttr}>
          <circle cx="26" cy="32" r="2.6" fill="#0f172a"/>
          <circle cx="46" cy="32" r="2.6" fill="#0f172a"/>
        </g>
        <line x1="29" y1="45" x2="43" y2="45" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
      `;
    default: // calm poker face
      return `
        <line x1="20" y1="25" x2="31" y2="25" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/>
        <line x1="41" y1="25" x2="52" y2="25" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round"/>
        <g ${pupilGroupAttr}>
          <circle cx="26" cy="32" r="2.8" fill="#0f172a"/>
          <circle cx="46" cy="32" r="2.8" fill="#0f172a"/>
        </g>
        <line x1="28" y1="45" x2="44" y2="45" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
      `;
  }
}

export function renderAvatarSvg(
  id: string,
  emote: EmoteType,
  personality?: BotPersonality,
  isHesitating = false,
  isShuffler = false,
  gaze: Player['gazeTarget'] = 'table'
): string {
  const pal = getPalette(id, personality);
  const resolvedEmote: EmoteType = isHesitating && emote === 'calm' ? 'sweat' : emote;
  const face = getFaceParts(resolvedEmote, id === 'human', gaze);
  const shufflerHat = isShuffler
    ? '<polygon points="22,12 36,2 50,12" fill="#e11d48" stroke="#0f172a" stroke-width="2"/>'
    : '';

  return `
    <svg class="avatar-svg" viewBox="0 0 72 64" aria-hidden="true">
      <rect x="6" y="8" width="60" height="50" rx="14" fill="${pal.bg}" stroke="${pal.trim}" stroke-width="2.4"/>
      <rect x="13" y="14" width="46" height="39" rx="11" fill="#f6efe2" stroke="${pal.accent}" stroke-width="1.8"/>
      ${shufflerHat}
      ${face}
    </svg>
  `;
}
