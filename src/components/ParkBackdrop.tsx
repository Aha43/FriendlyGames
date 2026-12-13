// Original artwork for this project: the same park through the year. The hills, the path and
// the six trees stay where they are; the light, the ground and what the trees carry change.
// Decorative only; kept soft so the board stays the clearest thing on the page.
import type { Season } from '../shared/season';

/** Where the six trees stand, in every season. */
const TREES = [
  { x: 90, y: 470, s: 1.25 },
  { x: 260, y: 500, s: 0.9 },
  { x: 420, y: 455, s: 1.1 },
  { x: 800, y: 460, s: 1.05 },
  { x: 960, y: 505, s: 0.85 },
  { x: 1110, y: 465, s: 1.3 },
];

/** Small things on the grass: where, and how each is turned. */
const GROUND = [
  [120, 690, 20],
  [340, 720, -35],
  [520, 700, 60],
  [700, 735, 10],
  [880, 705, -50],
  [1050, 740, 30],
  [230, 760, 75],
  [960, 770, -15],
] as const;

const LEAF_PATH = 'M0 -9 C6 -6 7 2 0 9 C-7 2 -6 -6 0 -9 Z';
const PETAL_PATH = 'M0 -6 C5 -4 5 3 0 6 C-5 3 -5 -4 0 -6 Z';

interface Scene {
  sky: [string, string, string];
  sun: { cy: number; opacity: number; color: string };
  farHill: string;
  grass: [string, string];
  path: string;
  trunk: string;
  /** Three crown colours per tree. */
  crowns: [string, string, string][];
  /** Colours of the small things on the ground, and of what drifts down. */
  ground: string[];
}

const SCENES: Record<Season, Scene> = {
  winter: {
    sky: ['#c3d0db', '#e2e6e7', '#f2e4d2'],
    sun: { cy: 0.5, opacity: 0.75, color: '#fff6e0' },
    farHill: '#dbe3e8',
    grass: ['#f5f7f7', '#c9d3da'],
    path: '#bcc6cd',
    trunk: '#4f3a2c',
    crowns: Array(6).fill(['#eef2f4', '#e3eaee', '#f6f8f9']),
    ground: ['#ffffff'],
  },
  spring: {
    sky: ['#cbdfe6', '#e8edd4', '#f3e3b6'],
    sun: { cy: 0.4, opacity: 0.85, color: '#fff6d6' },
    farHill: '#b3c98a',
    grass: ['#a2c06a', '#66823f'],
    path: '#d8c29a',
    trunk: '#5b3a24',
    crowns: [
      ['#9cc46a', '#b6d67c', '#86b25a'],
      ['#f2bfd0', '#f8d9e2', '#e9a5bd'],
      ['#a9cf78', '#c2dd8c', '#8fbb62'],
      ['#8fbb62', '#a9cf78', '#b6d67c'],
      ['#f7e6ec', '#f2bfd0', '#fbf1f4'],
      ['#9cc46a', '#86b25a', '#b6d67c'],
    ],
    ground: ['#f6d24a', '#ffffff', '#b99ad6', '#f2bfd0'],
  },
  summer: {
    sky: ['#a8cee6', '#d2e6e4', '#f1e5ba'],
    sun: { cy: 0.3, opacity: 0.95, color: '#fff3c4' },
    farHill: '#8fb070',
    grass: ['#74a552', '#4f7a3a'],
    path: '#dcc9a0',
    trunk: '#5b3a24',
    crowns: [
      ['#4f8a45', '#63a052', '#3f7540'],
      ['#63a052', '#78b25e', '#4f8a45'],
      ['#3f7540', '#4f8a45', '#63a052'],
      ['#4f8a45', '#3f7540', '#63a052'],
      ['#78b25e', '#63a052', '#4f8a45'],
      ['#3f7540', '#356a3b', '#63a052'],
    ],
    ground: ['#ffffff', '#f6d24a', '#e0593f', '#ffffff'],
  },
  autumn: {
    sky: ['#c9d3cf', '#efd9b0', '#f2c98f'],
    sun: { cy: 0.42, opacity: 0.9, color: '#fff2cf' },
    farHill: '#a7ab78',
    grass: ['#8d9a5c', '#6b7a45'],
    path: '#d8c29a',
    trunk: '#5b3a24',
    crowns: [
      ['#c8792e', '#d9a23a', '#a9532a'],
      ['#d9a23a', '#e4bb54', '#b8762c'],
      ['#8f8a3c', '#b49a3e', '#c8792e'],
      ['#a9532a', '#c8792e', '#d9a23a'],
      ['#e4bb54', '#d9a23a', '#c8792e'],
      ['#c8792e', '#9c4a26', '#d9a23a'],
    ],
    ground: ['#c8792e', '#d9a23a', '#a9532a', '#e4bb54', '#c8792e', '#b8762c', '#d9a23a', '#a9532a'],
  },
};

const pick = (colors: string[], i: number) => colors[i % colors.length];

/** One small thing on the grass: a fallen leaf, a flower or a drift of snow. */
function GroundPiece({ season, color }: { season: Season; color: string }) {
  if (season === 'autumn') return <path d={LEAF_PATH} fill={color} opacity="0.9" />;
  if (season === 'winter') {
    return (
      <>
        <ellipse cx="2" cy="4" rx="36" ry="7" fill="#aebbc6" opacity="0.4" />
        <ellipse cx="0" cy="0" rx="34" ry="8" fill={color} opacity="0.95" />
        <ellipse cx="-8" cy="-4" rx="18" ry="6" fill={color} />
      </>
    );
  }
  // Spring and summer: a small flower seen from above.
  return (
    <>
      {[0, 72, 144, 216, 288].map((turn) => (
        <ellipse key={turn} cx="0" cy="-5" rx="3" ry="4.5" fill={color} transform={`rotate(${turn})`} />
      ))}
      <circle r="2.4" fill={color === '#f6d24a' ? '#d9902e' : '#f6d24a'} />
    </>
  );
}

/** What drifts down in front of the scene: leaves, snow, petals or seeds. */
function Drifting({ season, color }: { season: Season; color: string }) {
  if (season === 'autumn') return <path d={LEAF_PATH} fill={color} />;
  if (season === 'winter') return <circle r="4.5" fill="#ffffff" />;
  if (season === 'spring') return <path d={PETAL_PATH} fill={color} />;
  // Summer: a dandelion seed.
  return (
    <>
      <path d="M0 8 L0 -2 M0 -2 L-6 -7 M0 -2 L6 -7 M0 -2 L0 -9 M0 -2 L-3 -9 M0 -2 L3 -9" stroke="#ffffff" strokeWidth="1" strokeLinecap="round" fill="none" />
      <circle cy="8" r="1.2" fill="#c9b78a" />
    </>
  );
}

const DRIFT_COLORS: Record<Season, string[]> = {
  winter: ['#ffffff'],
  spring: ['#f2bfd0', '#fbf1f4', '#e9a5bd'],
  summer: ['#ffffff'],
  autumn: ['#c8792e', '#d9a23a', '#a9532a', '#e4bb54', '#b8762c'],
};

export default function ParkBackdrop({ season }: { season: Season }) {
  const scene = SCENES[season];
  const winter = season === 'winter';
  return (
    <div className="backdrop" aria-hidden="true" data-season={season}>
      <svg className="backdrop-scene" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={scene.sky[0]} />
            <stop offset="0.55" stopColor={scene.sky[1]} />
            <stop offset="1" stopColor={scene.sky[2]} />
          </linearGradient>
          <radialGradient id="sun" cx="0.78" cy={scene.sun.cy} r="0.45">
            <stop offset="0" stopColor={scene.sun.color} stopOpacity={scene.sun.opacity} />
            <stop offset="1" stopColor={scene.sun.color} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="grass" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={scene.grass[0]} />
            <stop offset="1" stopColor={scene.grass[1]} />
          </linearGradient>
        </defs>

        <rect width="1200" height="800" fill="url(#sky)" />
        <rect width="1200" height="800" fill="url(#sun)" />

        <path d="M0 470 C200 420 380 450 600 430 C820 410 1000 440 1200 420 V800 H0 Z" fill={scene.farHill} opacity={winter ? 0.85 : 0.7} />
        <path d="M0 540 C240 500 420 530 640 515 C860 500 1020 520 1200 505 V800 H0 Z" fill="url(#grass)" />
        <path d="M520 800 C560 700 620 620 700 540 L760 540 C720 620 700 700 720 800 Z" fill={scene.path} opacity="0.75" />

        {TREES.map((t, i) => {
          const c = scene.crowns[i];
          return (
            <g key={i} transform={`translate(${t.x} ${t.y}) scale(${t.s})`}>
              <path d="M-7 70 L-4 -10 L4 -10 L7 70 Z" fill={scene.trunk} />
              <path d="M-2 10 L-26 -22 M2 0 L24 -30" stroke={scene.trunk} strokeWidth="4" strokeLinecap="round" />
              {winter ? (
                <>
                  {/* Bare branches, with frost where the crown is in the other seasons. */}
                  <path
                    d="M0 -10 L0 -92 M0 -40 L-30 -72 M0 -52 L30 -84 M-26 -22 L-50 -46 M-26 -22 L-30 -58 M24 -30 L52 -52 M24 -30 L22 -68 M0 -70 L-18 -104 M0 -78 L16 -112"
                    stroke={scene.trunk}
                    strokeWidth="3"
                    strokeLinecap="round"
                    fill="none"
                  />
                  <circle cx="-28" cy="-40" r="38" fill={c[0]} opacity="0.5" />
                  <circle cx="26" cy="-48" r="42" fill={c[1]} opacity="0.5" />
                  <circle cx="0" cy="-82" r="44" fill={c[2]} opacity="0.5" />
                  <ellipse cx="0" cy="70" rx="30" ry="6" fill="#ffffff" />
                </>
              ) : (
                <>
                  <circle cx="-28" cy="-40" r="38" fill={c[0]} />
                  <circle cx="26" cy="-48" r="42" fill={c[1]} />
                  <circle cx="0" cy="-82" r="44" fill={c[2]} />
                  <circle cx="-8" cy="-30" r="30" fill={c[1]} opacity="0.85" />
                </>
              )}
            </g>
          );
        })}

        {GROUND.map(([x, y, r], i) => (
          <g key={i} transform={`translate(${x} ${y}) rotate(${winter ? 0 : r})`}>
            <GroundPiece season={season} color={pick(scene.ground, i)} />
          </g>
        ))}
      </svg>

      <div className="falling-leaves">
        {[0, 1, 2, 3, 4].map((i) => (
          <svg key={i} className={`falling-leaf falling-leaf-${i}`} viewBox="-10 -10 20 20">
            <Drifting season={season} color={pick(DRIFT_COLORS[season], i)} />
          </svg>
        ))}
      </div>
    </div>
  );
}
