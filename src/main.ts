import { Game } from './core/Game';
import { Physics } from './physics/Physics';
import { buildTestCity } from './world/TestCity';
import type { CityData } from './world/CityData';

async function loadCity(): Promise<CityData> {
  // Phase 2: if a generated Austin map exists, use it; otherwise the test grid.
  const params = new URLSearchParams(location.search);
  if (params.get('map') !== 'test') {
    try {
      const manifest = await (await fetch('./maps/manifest.json')).json();
      const name = params.get('map') ?? 'austin';
      if (Array.isArray(manifest.maps) && manifest.maps.includes(name)) {
        const res = await fetch(`./maps/${name}.json`);
        if (res.ok) return (await res.json()) as CityData;
      }
    } catch {
      /* fall through to the procedural city */
    }
  }
  return buildTestCity();
}

async function main() {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const ui = document.getElementById('ui')!;
  const [physics, city] = await Promise.all([Physics.create(), loadCity()]);
  const game = new Game(canvas, physics, city, ui);
  (window as unknown as { __game: Game }).__game = game;

  const title = document.getElementById('title')!;
  const play = document.getElementById('play') as HTMLButtonElement;
  document.getElementById('loading')!.textContent = `${city.name} · ${city.buildings.length} buildings`;
  if (city.name.includes('OpenStreetMap')) {
    // ODbL attribution, required when showing OSM-derived maps
    const credit = document.createElement('div');
    credit.className = 'osm-credit';
    credit.textContent = 'Map data © OpenStreetMap contributors';
    document.body.appendChild(credit);
  }
  play.disabled = false;

  // Automated tests drive frames manually.
  if (new URLSearchParams(location.search).has('test')) {
    title.classList.remove('show');
    // expose the AI driver so automated playtests can drive the player's car
    const { AIDriver } = await import('./ai/AIDriver');
    (window as unknown as { __AIDriver: unknown }).__AIDriver = AIDriver;
    game.frame(1 / 60);
    return;
  }

  game.frame(1 / 60);
  play.addEventListener('click', () => {
    title.classList.remove('show');
    game.input.lock();
    if (!game.running) game.start();
  });
}

main().catch((err) => {
  console.error(err);
  const l = document.getElementById('loading');
  if (l) l.textContent = `Failed to start: ${err?.message ?? err}`;
});
