/* HUD artwork. Each icon inherits the squad or skill color from its parent. */
(function (root) {
  'use strict';
  const line = (d, opacity = 1, width = 1.8) =>
    `<path d="${d}" stroke-opacity="${opacity}" stroke-width="${width}"/>`;
  const shell = d => `<path d="${d}" fill="#081421" fill-opacity=".94"/>`;
  const light = (d, opacity = 1) =>
    `<path d="${d}" stroke="none" fill="currentColor" fill-opacity="${opacity}"/>`;
  const track = `
    ${shell('M3 7 34-5 41-2 45 5 42 11 9 24 2 21-1 14Z')}
    ${light('M3 7 34-5 41-2 8 11-1 14Z', .26)}
    ${line('M0 14 8 11 41-2M8 11 4 16 9 24M42 11 40 6 10 18', .62, 1.4)}
    ${line('M13 14 16 20M20 11 23 17M27 8 30 14M34 5 37 11', .86, 2.2)}`;
  const wheel = `
    ${shell('M-8-10-2-12 5-8 9-2 8 5 4 10-2 12-8 9-12 3-12-4Z')}
    ${line('M5-8-1-7-5-2-5 5-2 11M-11-4-5-2M-11 3-5 5', .6, 1.5)}
    ${light('M2-4 6-1 6 4 3 7-1 5-2 0Z', .45)}
    ${line('M2-3 5-1 5 4 2 6-1 4-1 0Z', 1, 1.5)}`;
  const at = (x, y, markup) => `<g transform="translate(${x} ${y})">${markup}</g>`;
  const machines = {
    pikeman: `
      <g opacity=".72">${at(4, 22, track)}</g>
      ${shell('M7 28 11 21 37 11 51 14 63 23 62 34 25 50 7 40Z')}
      ${light('M11 21 37 11 51 14 63 23 26 37Z', .19)}
      ${line('M7 28 25 40 63 25M25 40V50M11 21 27 31 55 20', .8)}
      ${shell('M15 21 15 17 31 11 43 15 43 20 27 27Z')}
      ${light('M15 17 31 11 43 15 27 22Z', .35)}
      ${line('M15 17 27 22 43 15M27 22V27M11 31 20 37', .78, 1.5)}
      ${light('M11 34 21 40 21 44 11 38ZM35 25 42 22 44 24 37 27Z')}
      ${at(24, 37, track)}
      ${shell('M41 23 47 19 55 20 77 12 79 16 58 25 50 29 44 28Z')}
      ${line('M42 23 50 24 55 20M50 24V29M58 20 60 24M63 18 64 22', .83, 1.6)}
      ${shell('M72 9 93 7 79 20 78 15 70 15Z')}
      ${light('M72 9 93 7 78 15 70 15Z', .52)}
      ${line('M77 15 93 7', 1, 2.2)}`,
    rifleman: `
      <g opacity=".7">${at(41, 27, wheel)}${at(15, 36, wheel)}</g>
      ${shell('M10 32 42 19 57 23 67 31 65 40 33 53 11 42Z')}
      ${light('M10 32 42 19 57 23 67 31 33 44Z', .2)}
      ${line('M10 32 33 44 67 31M33 44V53M49 34 59 30 53 27', .85)}
      ${light('M14 36 24 42 24 46 14 40Z')}
      ${at(60, 39, wheel)}${at(32, 49, wheel)}
      ${line('M22 27V7M19 8H25', 1, 2)}
      ${shell('M26 29 27 18 45 11 57 16 57 26 38 34Z')}
      ${light('M27 18 45 11 57 16 38 23Z', .26)}
      ${line('M27 18 38 23 57 16M38 23V34M30 27 34 29', .8)}
      ${light('M30 20 36 23 36 26 30 23ZM43 28 52 24 52 27 43 31Z')}
      ${shell('M48 18 57 14 62 15 83 7 83 5 91 2 94 7 85 11 83 10 63 19 60 22 52 24Z')}
      ${line('M54 20 62 17 63 19M59 15 60 21M83 7 85 11', .8, 1.5)}
      ${light('M83 5 91 2 94 7 85 11Z', .38)}`,
    bombardier: `
      <g opacity=".65">${at(13, 24, track)}</g>
      ${shell('M8 42 17 35 27 38 20 48 10 51 3 47Z')}
      ${shell('M60 26 77 27 89 36 86 40 76 41 72 35 60 35Z')}
      ${line('M72 30 82 37 87 35M76 40 82 37M4 47 12 46 19 40', .8)}
      ${shell('M17 32 47 20 66 26 72 34 39 49 17 40Z')}
      ${light('M17 32 47 20 66 26 72 34 40 45Z', .23)}
      ${line('M18 32 40 44 72 34M24 32 31 35M30 30 37 33', .8)}
      ${at(32, 37, track)}
      ${shell('M29 57 38 44 45 45 43 53 37 61 27 61Z M67 40 77 38 83 45 92 48 89 53 79 53 73 46Z')}
      ${line('M30 56 37 56 43 47M79 49 89 49M70 41 77 44', .78)}
      ${shell('M34 28 40 21 52 20 60 28 58 34 45 40 35 35Z')}
      ${light('M34 28 40 21 52 20 60 28 45 34Z', .3)}
      ${shell('M38 26 48 5 57 3 68 8 69 14 56 33 48 36 39 32Z')}
      ${light('M48 5 52 12 49 18 42 33 38 26Z', .42)}
      ${line('M48 5 48 10 60 16 69 14M60 16 49 35M44 15 55 21 64 19M41 21 52 27 60 25', .85)}
      ${shell('M48 5 57 2 68 7 69 13 60 16 49 11Z')}
      ${light('M51 6 57 5 66 9 60 12Z', .62)}`
  };
  const symbols = {
    repair: `${line('M4 9V5L8 3M16 3 20 5V9M20 15V19L16 21M8 21 4 19V15', .72)}${light('M10 6H14V10H18V14H14V18H10V14H6V10H10Z')}`,
    shield: `${shell('M12 2 21 5V11L19 16 12 22 5 16 3 11V5Z')}${light('M12 5 18 7V11L16.5 14.5 12 18.5Z', .6)}${line('M12 6 6.5 8V11L8 14', .75, 1.6)}`,
    empower: `${line('M4 12V7L8 4M20 12V17L16 20', .75)}${light('M13 2H19L13 10H19L6 23 10 14H5Z')}`,
    cyan: `${line('M8 2.5H16L21.5 8V16L16 21.5H8L2.5 16V8Z', 1, 2.2)}${light('M10 7H14L17 10V14L14 17H10L7 14V10Z')}`,
    coral: `${line('M12 2 22 20H2Z', 1, 2.2)}${light('M12 9 16 16H8Z')}`,
    lime: `${line('M3 3H17L21 7V21H7L3 17Z', 1, 2.2)}${light('M8 8H16V16H8Z')}`,
    violet: `${line('M12 2 22 12 12 22 2 12Z', 1, 2.2)}${light('M12 7 17 12 12 17 7 12Z')}`,
    brand: `${light('M.5 3H6L12 13.5 18 3H23.5L12 22Z')}${light('M8.2 3H15.8L12 9.5Z', .54)}`
  };
  const icons = new Map();
  for (const [name, drawing] of Object.entries({ ...machines, ...symbols })) {
    const size = Object.hasOwn(machines, name) ? '96 64' : '24 24';
    icons.set(name, `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" viewBox="0 0 ${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${drawing}</svg>`);
  }
  root.ArenaIcons = Object.freeze({ svg: name => icons.get(name) || '' });
})(typeof globalThis !== 'undefined' ? globalThis : this);
