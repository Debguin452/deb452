const INK = '#2a2540';
const INK_SOFT = '#3b3556';
const CREAM = '#fff3d6';
const GOLD = '#deb452';
const GOLD_DEEP = '#b98a26';
const CORAL = '#ff8f7d';
const MOUTH = '#6b2d3a';
const TEAR = '#8fd0f5';

const wing = (side, raise, wave = false) => {
  const pivot = side === 'l' ? '30 64' : '90 64';
  const angle = side === 'l' ? raise : -raise;
  const d = side === 'l'
    ? 'M30 58C14 62 10 84 20 94C28 90 34 78 32 62Z'
    : 'M90 58C106 62 110 84 100 94C92 90 86 78 88 62Z';
  const cls = wave ? 'pip-wing pip-wave' : `pip-wing pip-wing-${side}`;
  return `<g transform="rotate(${angle} ${pivot})"><g class="${cls}"><path d="${d}" fill="${INK_SOFT}" stroke="#4b4573" stroke-width="1.5" stroke-linejoin="round"/></g></g>`;
};

const chinWing = `<path d="M90 58C102 70 86 90 64 74C70 70 80 62 90 58Z" fill="${INK_SOFT}" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>`;

const arcEyes = (up = true) => {
  const y = up ? 47 : 44;
  const c = up ? 41 : 52;
  return `<path d="M43 ${y}Q49 ${c} 55 ${y}M65 ${y}Q71 ${c} 77 ${y}" fill="none" stroke="${INK}" stroke-width="3.4" stroke-linecap="round"/>`;
};

const roundEyes = (r, px = 0, py = 0, pr = r * 0.62) => `
  <circle cx="49" cy="46" r="${r}" fill="${INK}"/><circle cx="71" cy="46" r="${r}" fill="${INK}"/>
  <circle cx="${49 + px - r * 0.3}" cy="${46 + py - r * 0.35}" r="${pr * 0.5}" fill="#fff"/><circle cx="${71 + px - r * 0.3}" cy="${46 + py - r * 0.35}" r="${pr * 0.5}" fill="#fff"/>`;

const beak = (open = false, smile = false) => {
  const top = `<path d="M52 56Q60 51 68 56Q64 64 60 65Q56 64 52 56Z" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.2" stroke-linejoin="round"/>`;
  if (open) return `<path d="M54 59Q60 76 66 59Z" fill="${MOUTH}"/><path d="M56.5 66.5Q60 70 63.5 66.5Q60 64.5 56.5 66.5Z" fill="${CORAL}"/>${top}`;
  if (smile) return `${top}<path d="M54 67Q60 72 66 67" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>`;
  return top;
};

const extras = {
  happy: `<path d="M97 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="${GOLD}"/>`,
  excited: `<path d="M18 26l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="${GOLD}"/><path d="M99 22l2.4 6 6 2.4-6 2.4-2.4 6-2.4-6-6-2.4 6-2.4z" fill="${CORAL}"/><circle cx="104" cy="52" r="2.4" fill="${GOLD}"/>`,
  curious: `<circle cx="96" cy="30" r="9" fill="none" stroke="${GOLD}" stroke-width="3"/><path d="M102 37l8 8" stroke="${GOLD}" stroke-width="4" stroke-linecap="round"/>`,
  surprised: `<path d="M98 14v16" stroke="${CORAL}" stroke-width="5" stroke-linecap="round"/><circle cx="98" cy="39" r="3" fill="${CORAL}"/><path d="M22 24l-6-4M20 36l-8 0" stroke="${GOLD}" stroke-width="3" stroke-linecap="round"/>`,
  sad: `<path d="M46 55q-4 6-1 9a3.2 3.2 0 0 0 5-1c1-3-2-6-4-8z" fill="${TEAR}"/>`,
  sleeping: `<text class="pip-z pip-z1" x="88" y="30" font-size="14" font-weight="800" fill="${GOLD}" font-family="ui-rounded,system-ui,sans-serif">z</text><text class="pip-z pip-z2" x="98" y="18" font-size="18" font-weight="800" fill="${GOLD}" font-family="ui-rounded,system-ui,sans-serif">Z</text>`,
  celebrating: `<path d="M60 -6L46 22h28z" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.5" stroke-linejoin="round"/><path d="M49 16h22M53 8h14" stroke="${CREAM}" stroke-width="2.4" stroke-linecap="round"/><circle cx="60" cy="-8" r="4.5" fill="${CORAL}"/><rect x="14" y="30" width="6" height="3" rx="1.4" fill="${CORAL}" transform="rotate(-25 17 31)"/><rect x="100" y="38" width="6" height="3" rx="1.4" fill="${GOLD}" transform="rotate(30 103 39)"/><circle cx="104" cy="14" r="2.6" fill="${CREAM}"/><circle cx="12" cy="50" r="2.6" fill="${GOLD}"/><rect x="92" y="6" width="6" height="3" rx="1.4" fill="${CORAL}" transform="rotate(50 95 7)"/>`,
  thinking: `<circle cx="88" cy="26" r="2.6" fill="${GOLD}"/><circle cx="96" cy="16" r="4" fill="${GOLD}"/><path d="M96 -2a10 8 0 1 1 8 14a10 8 0 0 1-10 2a8 7 0 0 1-8-6a10 8 0 0 1 10-10z" fill="${GOLD}"/><circle cx="92" cy="6" r="1.6" fill="${CREAM}"/><circle cx="98" cy="6" r="1.6" fill="${CREAM}"/><circle cx="104" cy="6" r="1.6" fill="${CREAM}"/>`,
  confused: `<text x="86" y="30" font-size="28" font-weight="800" fill="${GOLD}" font-family="ui-rounded,system-ui,sans-serif">?</text><path d="M98 52q-3 5-1 8a2.8 2.8 0 0 0 4.6-1c.8-3-1.8-5.4-3.6-7z" fill="${TEAR}"/>`,
  welcoming: `<path d="M20 28q4-8 8 0q4-8 8 0q0 6-8 11q-8-5-8-11z" fill="${CORAL}" transform="scale(.7) translate(6 4)"/>`,
};

const faces = {
  happy: () => `${arcEyes(true)}${beak(false, true)}`,
  excited: () => `${roundEyes(6.4, 0, 0, 9)}${beak(true)}`,
  curious: () => `${roundEyes(5.6, 1.6, -1.6, 8)}<path d="M41 36Q48 31 55 35" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>${beak(false)}`,
  surprised: () => `${roundEyes(7, 0, 0, 7)}<path d="M41 33Q49 27 57 33M63 33Q71 27 79 33" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/><ellipse cx="60" cy="64" rx="5" ry="6" fill="${MOUTH}"/>${beak(false).replace('Q64 64 60 65Q56 64', 'Q64 61 60 62Q56 61')}`,
  sad: () => `${roundEyes(5.4, 0, 1.8, 8)}<path d="M41 40L55 35M79 40L65 35" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>${beak(false)}<path d="M54 69Q60 64 66 69" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
  sleeping: () => `${arcEyes(false)}${beak(false)}<circle cx="60" cy="70" r="2" fill="${MOUTH}"/>`,
  celebrating: () => `${arcEyes(true)}${beak(true)}`,
  thinking: () => `${roundEyes(5.4, -2, -2.4, 8)}<path d="M41 38L55 36M65 35L79 38" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>${beak(false)}`,
  confused: () => `<circle cx="49" cy="46" r="6.2" fill="${INK}"/><circle cx="47" cy="44" r="2.2" fill="#fff"/><circle cx="71" cy="46" r="4" fill="${INK}"/><circle cx="70" cy="44.8" r="1.4" fill="#fff"/><path d="M41 37Q48 32 56 36M65 39L77 35" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>${beak(false)}<path d="M53 68q2-3 4 0t4 0t4 0" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
  welcoming: () => `${arcEyes(true)}${beak(true)}`,
};

const poses = {
  happy: { l: 4, r: 4, tilt: 0 },
  excited: { l: 44, r: 44, tilt: 0 },
  curious: { l: 2, r: 8, tilt: -8 },
  surprised: { l: 30, r: 30, tilt: 0 },
  sad: { l: -8, r: -8, tilt: 4 },
  sleeping: { l: 0, r: 0, tilt: 7 },
  celebrating: { l: 58, r: 58, tilt: 0 },
  thinking: { l: 4, r: 0, tilt: -5, chin: true },
  confused: { l: 6, r: 6, tilt: 8 },
  welcoming: { l: 4, r: 54, tilt: 0, wave: true },
};

export const EXPRESSIONS = Object.keys(faces);

export function pip(expression = 'happy', { label = '', className = '' } = {}) {
  const key = faces[expression] ? expression : 'happy';
  const pose = poses[key];
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="pip pip-${key} ${className}" viewBox="-6 -14 132 140" ${a11y} xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="60" cy="115" rx="26" ry="4" fill="#000" opacity=".14"/>
  <g class="pip-body" transform="rotate(${pose.tilt} 60 100)">
    <ellipse cx="46" cy="110" rx="10" ry="5" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.2"/>
    <ellipse cx="74" cy="110" rx="10" ry="5" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.2"/>
    ${wing('l', pose.l)}
    ${pose.chin ? '' : wing('r', pose.r, pose.wave)}
    <path d="M60 16C84 16 98 38 98 68C98 96 82 110 60 110C38 110 22 96 22 68C22 38 36 16 60 16Z" fill="${INK}" stroke="#4b4573" stroke-width="2"/>
    <ellipse cx="60" cy="83" rx="22" ry="26" fill="${CREAM}"/>
    <path d="M60 34C50 26 34 32 34 48C34 60 46 66 60 60C74 66 86 60 86 48C86 32 70 26 60 34Z" fill="${CREAM}"/>
    <ellipse cx="39" cy="58" rx="5.2" ry="3.2" fill="${CORAL}" opacity=".8"/><ellipse cx="81" cy="58" rx="5.2" ry="3.2" fill="${CORAL}" opacity=".8"/>
    ${faces[key]()}
    <path d="M32 73Q60 87 88 73L90 84Q60 99 30 84Z" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M35 79Q60 93 85 79" fill="none" stroke="${GOLD_DEEP}" stroke-width="2" stroke-linecap="round" opacity=".7"/>
    <path d="M76 88L82 106L93 101L87 84Z" fill="${GOLD}" stroke="${GOLD_DEEP}" stroke-width="1.4" stroke-linejoin="round"/>
    ${pose.chin ? chinWing : ''}
  </g>
  ${extras[key]}
</svg>`;
}

export function pipBadge() {
  return `<svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m"><rect width="96" height="96" fill="#000"/><path d="M48 8C68 8 80 26 80 52C80 76 68 88 48 88C28 88 16 76 16 52C16 26 28 8 48 8Z" fill="#fff"/><ellipse cx="48" cy="64" rx="17" ry="20" fill="#000"/><path d="M48 28C40 22 28 27 28 39C28 49 38 53 48 48C58 53 68 49 68 39C68 27 56 22 48 28Z" fill="#000"/><circle cx="40" cy="38" r="4" fill="#fff"/><circle cx="56" cy="38" r="4" fill="#fff"/><path d="M42 47Q48 43 54 47L48 54Z" fill="#fff"/></mask></defs><rect width="96" height="96" fill="#fff" mask="url(#m)"/></svg>`;
}

export function pipIcon({ maskable = false, rounded = true } = {}) {
  const radius = maskable || !rounded ? 0 : 108;
  const scale = maskable ? 0.62 : 0.78;
  const size = 512 * scale;
  const offset = (512 - size) / 2;
  return `<svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0c96a"/><stop offset="1" stop-color="#deb452"/></linearGradient></defs><rect width="512" height="512" rx="${radius}" fill="url(#g)"/><g transform="translate(${offset} ${offset + 8}) scale(${size / 132})"><g transform="translate(6 14)">${pip('happy').replace(/<svg[^>]*>|<\/svg>/g, '')}</g></g></svg>`;
}
