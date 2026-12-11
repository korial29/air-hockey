import { airHockey } from '../src/client';
import type { AirHockey } from '../src/client';
import { logo } from '../src/client/logo';
import { localSocket } from '../src/local';
import type { Arena } from '../src/shared/types';

const q = new URLSearchParams(location.search);
// ?bots=3 plays with bots, ?goals=2&rounds=1 shortens local matches, ?arena=desert (or ice,sea,…) picks the scenes,
// ?obstacles=1 puts the obstacles on the rink (the host tab's values win).
const rules = {
  ...Object.fromEntries(['goals', 'rounds'].filter(k => q.has(k)).map(k => [k, Number(q.get(k))])),
  ...(q.has('arena') ? { arena: q.get('arena')!.split(',') as Arena[] } : {}),
  ...(q.has('obstacles') ? { obstacles: q.get('obstacles') == '1' } : {}),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('form');
const fields = form.elements as unknown as Record<
  'name' | 'mode' | 'url' | 'bots',
  HTMLInputElement
>;
const status = $('status');
/** Shown while playing; the join form and the intro the rest of the time. */
const playing = (on: boolean) => {
  ['play', 'status', 'leave'].forEach(id => ($(id).hidden = !on));
  [form, $('intro')].forEach(el => (el.hidden = on));
  document.body.classList.toggle('playing', on);
};

let game: AirHockey | undefined;

// The logo, its letters brighter on a dark page: small in the header, big on the join card.
const dark = matchMedia('(prefers-color-scheme: dark)');
const paint = () =>
  document.querySelectorAll('.brand, .logo').forEach(el => (el.innerHTML = logo(dark.matches)));
dark.addEventListener('change', paint);
paint();

// Bots are the host's: the local host is this browser, a server picks its own.
const syncMode = () => {
  $('url').hidden = fields.mode.value != 'server';
  $('bots').hidden = fields.mode.value == 'server';
};

const join = () => {
  const name = fields.name.value.trim();
  const server = fields.mode.value == 'server';
  const url = fields.url.value;
  game = airHockey($('game'), {
    name,
    fill: true,
    ...(server ? { url } : { socket: localSocket('demo', { ...rules, bots: +fields.bots.value }) }),
  });
  status.textContent = server ? `Playing on ${url}` : 'Playing locally';
  game.on('close', () => (status.textContent = 'Disconnected'));
  playing(true);
};

const leave = () => {
  game?.destroy();
  game = undefined;
  playing(false);
};

fields.mode.addEventListener('change', syncMode);
form.addEventListener('submit', e => {
  e.preventDefault();
  join();
});
$('leave').addEventListener('click', leave);

// ?name=…&mode=local|server&url=… joins right away.
fields.name.value = q.get('name') ?? `Player ${Math.floor(Math.random() * 900) + 100}`;
fields.mode.value = q.get('mode') == 'server' ? 'server' : 'local';
fields.url.value = q.get('url') ?? fields.url.value;
fields.bots.value = q.get('bots') ?? '0';
syncMode();
if (q.has('name')) {
  join();
}
