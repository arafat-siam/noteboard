// Generates every app icon from one vector design (the Noteboard logo).
// Run: npm run icons
//
// Design: a light tile with a coral pen that has just drawn a blue line.
import { mkdirSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const NAVY = '#26304A';

/** The logo on a 1024 × 1024 canvas. `rounded`: corner radius of the tile (0 = full bleed). */
function logo(rounded) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EFF2F8"/></linearGradient>
    <linearGradient id="pen" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FF8A5C"/><stop offset="1" stop-color="#FF4D6D"/></linearGradient>
    <linearGradient id="line" gradientUnits="userSpaceOnUse" x1="220" y1="0" x2="800" y2="0"><stop offset="0" stop-color="#2F6BFF"/><stop offset="1" stop-color="#22B8E6"/></linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="${rounded}" fill="url(#tile)"/>
  <path d="M372 736 C470 850 560 640 650 740 C700 796 752 784 800 736" fill="none" stroke="url(#line)" stroke-width="64" stroke-linecap="round"/>
  <g transform="translate(330 752) rotate(45)">
    <path d="M0 0 L-76 -168 H76 Z" fill="#FFD9B8"/>
    <path d="M0 0 L-30 -66 H30 Z" fill="${NAVY}"/>
    <path d="M-76 -164 H76 V-560 Q76 -620 16 -620 H-16 Q-76 -620 -76 -560 Z" fill="url(#pen)"/>
    <path d="M-76 -500 H76 V-560 Q76 -620 16 -620 H-16 Q-76 -620 -76 -560 Z" fill="${NAVY}"/>
  </g>
</svg>`;
}

function render(svg, size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

mkdirSync('public', { recursive: true });
// Home Screen / install icons are full squares: iPadOS and Android round the corners themselves.
const square = logo(0);
writeFileSync('public/icon-512.png', render(square, 512));
writeFileSync('public/icon-192.png', render(square, 192));
writeFileSync('public/apple-touch-icon.png', render(square, 180));
// Browser tab icon keeps its own rounded corners.
writeFileSync('public/icon.svg', logo(228));
// Noteboard Shell (Swift Playgrounds) app icon.
const assets = 'wrapper/NoteboardShell.swiftpm/Sources/Assets.xcassets';
mkdirSync(`${assets}/AppIcon.appiconset`, { recursive: true });
writeFileSync(`${assets}/AppIcon.appiconset/AppIcon.png`, render(square, 1024));
writeFileSync(
  `${assets}/AppIcon.appiconset/Contents.json`,
  JSON.stringify(
    { images: [{ filename: 'AppIcon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }], info: { author: 'xcode', version: 1 } },
    null,
    2,
  ) + '\n',
);
writeFileSync(`${assets}/Contents.json`, JSON.stringify({ info: { author: 'xcode', version: 1 } }, null, 2) + '\n');
// iPad opening screens: plain light and dark backgrounds (no logo), one per iPad screen size and
// orientation. Without them iPadOS makes its own white screen with the icon on it.
// Keep in step with the <link rel="apple-touch-startup-image"> tags in index.html.
export const IPADS = [
  [1032, 1376], [1024, 1366], [834, 1210], [834, 1194], [820, 1180], [834, 1112], [810, 1080], [768, 1024], [744, 1133],
];
mkdirSync('public/launch', { recursive: true });
for (const [theme, color] of [['light', '#FFFFFF'], ['dark', '#111214']]) {
  for (const [w, h] of IPADS) {
    for (const [cw, ch] of [[w, h], [h, w]]) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}"><rect width="100%" height="100%" fill="${color}"/></svg>`;
      writeFileSync(`public/launch/${theme}-${cw * 2}x${ch * 2}.png`, render(svg, cw * 2));
    }
  }
}
// Optional preview with rounded corners, for checking the design: ICON_PREVIEW=path npm run icons
if (process.env.ICON_PREVIEW) writeFileSync(process.env.ICON_PREVIEW, render(logo(228), 512));
console.log('Icons written.');
