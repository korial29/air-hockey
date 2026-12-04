// The game's logo: a tilted mini rink, two paddles and a puck, and the AIR HOCKEY wordmark.
// Inline SVG, no file: drawn on the waiting screen, and exported for pages that host the game.

/** The logo, 320 × 120, for an <img> or innerHTML. `light`: brighter letters for a dark page. */
export const logo = (light = false): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><g transform="rotate(-6 60 60)" fill="none" stroke-width="3"><rect x="8" y="22" width="104" height="76" rx="22" fill="#e6f4fc" stroke="#2a7de1" stroke-width="4"/><path d="M60 24v72M8 46h6v28H8m104-28h-6v28h6" stroke="#e8384f"/><circle cx="60" cy="60" r="13" stroke="#2a7de1"/><path d="M38 58l22-6" stroke="#fc3" stroke-width="6" stroke-linecap="round" opacity=".5"/><g stroke-width="7"><circle cx="30" cy="70" r="7.5" fill="#b3172e" stroke="#e8384f"/><circle cx="92" cy="48" r="7.5" fill="#15803d" stroke="#22c55e"/></g><circle cx="66" cy="54" r="7" fill="#1d2430" stroke="#fc3" stroke-width="2"/></g><g font-family="system-ui,sans-serif" font-weight="900" font-style="italic" font-size="40"><text x="128" y="58" fill="${light ? '#7cc8ff' : '#2a7de1'}">AIR</text><text x="128" y="98" fill="${light ? '#ff5a6e' : '#e8384f'}">HOCKEY</text></g></svg>`;

/** The logo as an image to draw on a canvas; it loads on its own, drawn once complete. */
export const logoImage = (light = true): HTMLImageElement => {
  const img = new Image();
  img.src = 'data:image/svg+xml,' + encodeURIComponent(logo(light));
  return img;
};
