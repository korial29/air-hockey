// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { logo, logoImage } from './logo';

describe('logo', () => {
  it('is an SVG with its wordmark, brighter letters for a dark page', () => {
    const doc = new DOMParser().parseFromString(logo(), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect([...doc.querySelectorAll('text')].map(t => t.textContent)).toEqual(['AIR', 'HOCKEY']);
    expect(logo(true)).not.toBe(logo());
  });

  it('loads as an image from a data URL', () => {
    expect(logoImage().src).toMatch(/^data:image\/svg\+xml,%3Csvg/);
  });
});
