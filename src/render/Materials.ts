import * as THREE from 'three';

/**
 * Every material in the game is created here. Upgrading the art style later
 * (PBR textures, toon shading, etc.) means changing this file and Models.ts,
 * not the gameplay code.
 */
const cache = new Map<string, THREE.Material>();

export function flat(color: THREE.ColorRepresentation, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  const k = `flat:${new THREE.Color(color).getHexString()}:${JSON.stringify(opts)}`;
  let m = cache.get(k);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, flatShading: true, ...opts });
    cache.set(k, m);
  }
  return m as THREE.MeshStandardMaterial;
}

export function glow(color: THREE.ColorRepresentation, intensity = 1) {
  const k = `glow:${new THREE.Color(color).getHexString()}:${intensity}`;
  let m = cache.get(k);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity, roughness: 0.4 });
    cache.set(k, m);
  }
  return m as THREE.MeshStandardMaterial;
}

export const Palette = {
  grass: '#7cb35a',
  grassDark: '#5f9445',
  sand: '#d9c48f',
  dirt: '#a98b62',
  road: '#4a4d52',
  roadBridge: '#5a5d62',
  sidewalk: '#b8b3a8',
  laneYellow: '#e8c547',
  laneWhite: '#e9e9e4',
  water: '#3d8fc4',
  lot: '#5c5f63',
  plaza: '#c9c1b0',
  trunk: '#7a5636',
  leaves: ['#4e8f3a', '#5ea844', '#3f7d33', '#6fb34f'],
  glass: '#2c3e50',
  tire: '#1e1e1e',
  rim: '#c9c9c9',
  capitol: '#e3b8a0',
  capitolDome: '#ead3c3',
} as const;

/** Window bays per facade texture tile (tile covers BAY_W*BAYS x BAY_H*BAYS meters). */
export const FACADE = { BAY_W: 3, BAY_H: 3.5, BAYS: 4 };

/** Procedural facade texture: a grid of windows, plus a night map with random lit windows. */
export function makeFacadeTextures() {
  const size = 256;
  const cell = size / FACADE.BAYS;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const make = (lit: boolean) => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    g.fillStyle = lit ? '#000' : '#fff';
    g.fillRect(0, 0, size, size);
    for (let i = 0; i < FACADE.BAYS; i++)
      for (let j = 0; j < FACADE.BAYS; j++) {
        const x = i * cell + cell * 0.18, y = j * cell + cell * 0.2, w = cell * 0.64, h = cell * 0.52;
        if (lit) {
          if (rand() < 0.42) {
            g.fillStyle = rand() < 0.8 ? '#ffd58a' : '#cfe3ff';
            g.fillRect(x, y, w, h);
          }
        } else {
          g.fillStyle = '#5d7488';
          g.fillRect(x, y, w, h);
          g.fillStyle = '#8fa7ba';
          g.fillRect(x, y, w * 0.35, h);
          g.fillStyle = 'rgba(0,0,0,0.10)';
          g.fillRect(i * cell, j * cell + cell - 5, cell, 5);
        }
      }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  return { color: make(false), emissive: make(true) };
}
