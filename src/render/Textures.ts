import * as THREE from 'three';

/**
 * Procedural PBR-ish textures generated on a canvas at startup: no image
 * downloads, so the game stays a single small bundle. Each set has a color map
 * and a normal map derived from a height field (Sobel filter).
 */

type Ctx = CanvasRenderingContext2D;

function canvas(size: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')!];
}

/** Seeded value noise (tileable) for grain and stains. */
function noiseField(size: number, cells: number, seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const grid: number[] = [];
  for (let i = 0; i < cells * cells; i++) grid.push(rnd());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const g = (i: number, j: number) => grid[((j % cells) * cells + (i % cells)) | 0];
      const a = g(x0, y0), b = g(x0 + 1, y0), c = g(x0, y0 + 1), d = g(x0 + 1, y0 + 1);
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  return out;
}

function fbm(size: number, seed: number, octaves = [4, 8, 16, 32, 64], weights = [0.4, 0.25, 0.15, 0.12, 0.08]) {
  const out = new Float32Array(size * size);
  octaves.forEach((cells, k) => {
    const n = noiseField(size, cells, seed + k * 101);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * weights[k];
  });
  return out;
}

/** Normal map from the canvas's luminance (bright = raised). */
function normalFrom(c: HTMLCanvasElement, strength = 2) {
  const size = c.width;
  const src = c.getContext('2d')!.getImageData(0, 0, size, size).data;
  const h = new Float32Array(size * size);
  for (let i = 0; i < h.length; i++) h[i] = (src[i * 4] * 0.299 + src[i * 4 + 1] * 0.587 + src[i * 4 + 2] * 0.114) / 255;
  const [nc, g] = canvas(size);
  const img = g.createImageData(size, size);
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = ((-dx / l) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / l) * 0.5 + 0.5) * 255;
      img.data[i + 2] = (1 / l) * 255;
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return nc;
}

function tex(c: HTMLCanvasElement, color = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  return t;
}

function paintNoise(g: Ctx, size: number, base: [number, number, number], spread: number, seed: number) {
  const n = fbm(size, seed);
  const img = g.createImageData(size, size);
  for (let i = 0; i < n.length; i++) {
    const v = (n[i] - 0.5) * spread;
    img.data[i * 4] = base[0] + v;
    img.data[i * 4 + 1] = base[1] + v;
    img.data[i * 4 + 2] = base[2] + v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

export interface TexSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  /** World meters covered by one texture repeat. */
  scale: number;
}

let cache: Record<string, TexSet> | null = null;

export function textures() {
  if (cache) return cache;
  cache = {
    asphalt: asphalt(),
    concrete: concrete(),
    grass: grass(),
    water: water(),
  };
  return cache;
}

function asphalt(): TexSet {
  const S = 512;
  const [c, g] = canvas(S);
  paintNoise(g, S, [66, 68, 72], 70, 11);
  // aggregate speckles
  for (let i = 0; i < 9000; i++) {
    const v = 40 + Math.random() * 80;
    g.fillStyle = `rgba(${v},${v},${v + 4},0.5)`;
    g.fillRect(Math.random() * S, Math.random() * S, 1.5, 1.5);
  }
  // cracks and tar patches
  g.strokeStyle = 'rgba(25,25,28,0.55)';
  g.lineWidth = 1.4;
  for (let i = 0; i < 7; i++) {
    let x = Math.random() * S, y = Math.random() * S;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 12; k++) {
      x += (Math.random() - 0.5) * 30;
      y += (Math.random() - 0.5) * 30;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  for (let i = 0; i < 5; i++) {
    g.fillStyle = 'rgba(30,31,34,0.25)';
    g.beginPath();
    g.ellipse(Math.random() * S, Math.random() * S, 20 + Math.random() * 50, 10 + Math.random() * 30, Math.random() * 3, 0, Math.PI * 2);
    g.fill();
  }
  return { map: tex(c), normalMap: tex(normalFrom(c, 3), false), scale: 8 };
}

function concrete(): TexSet {
  const S = 512;
  const [c, g] = canvas(S);
  paintNoise(g, S, [178, 174, 166], 40, 23);
  // 1.5 m paving slabs (4 per 6 m repeat)
  g.strokeStyle = 'rgba(90,88,84,0.75)';
  g.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    g.beginPath();
    g.moveTo(0, (i * S) / 4);
    g.lineTo(S, (i * S) / 4);
    g.moveTo((i * S) / 4, 0);
    g.lineTo((i * S) / 4, S);
    g.stroke();
  }
  for (let i = 0; i < 30; i++) {
    g.fillStyle = `rgba(60,58,55,${Math.random() * 0.12})`;
    g.beginPath();
    g.arc(Math.random() * S, Math.random() * S, 4 + Math.random() * 14, 0, Math.PI * 2);
    g.fill();
  }
  return { map: tex(c), normalMap: tex(normalFrom(c, 2.5), false), scale: 6 };
}

function grass(): TexSet {
  const S = 512;
  const [c, g] = canvas(S);
  paintNoise(g, S, [104, 150, 72], 60, 37);
  for (let i = 0; i < 26000; i++) {
    const v = Math.random();
    g.strokeStyle = v < 0.5 ? 'rgba(70,120,45,0.6)' : v < 0.85 ? 'rgba(140,180,90,0.5)' : 'rgba(170,160,90,0.45)';
    const x = Math.random() * S, y = Math.random() * S;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (Math.random() - 0.5) * 3, y - 2 - Math.random() * 4);
    g.stroke();
  }
  return { map: tex(c), normalMap: tex(normalFrom(c, 1.5), false), scale: 10 };
}

function water(): TexSet {
  const S = 256;
  const [c, g] = canvas(S);
  const n = fbm(S, 71, [4, 8, 16], [0.5, 0.3, 0.2]);
  const img = g.createImageData(S, S);
  for (let i = 0; i < n.length; i++) {
    const v = Math.sin(n[i] * 18) * 0.5 + 0.5;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v * 255;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return { map: tex(c, false), normalMap: tex(normalFrom(c, 1.2), false), scale: 24 };
}

// ---------------------------------------------------------------------------
// Facades: one tile = 4 x 4 window bays (12 m wide, 14 m tall)
// ---------------------------------------------------------------------------
export type FacadeKind = 'glass' | 'limestone' | 'brick' | 'stucco';

export interface FacadeSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  emissiveMap: THREE.Texture;
  roughness: number;
  metalness: number;
}

const facadeCache = new Map<FacadeKind, FacadeSet>();

export function facade(kind: FacadeKind): FacadeSet {
  const hit = facadeCache.get(kind);
  if (hit) return hit;
  const S = 512, B = 4, cell = S / B;
  const [c, g] = canvas(S);
  const [ec, eg] = canvas(S);
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, S, S);
  let seed = kind.length * 977;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  if (kind === 'glass') {
    // curtain wall: tinted panes with thin mullions and spandrel bands
    for (let j = 0; j < B; j++)
      for (let i = 0; i < B; i++) {
        const x = i * cell, y = j * cell;
        const shade = 150 + rnd() * 50;
        const grd = g.createLinearGradient(x, y, x + cell, y + cell);
        grd.addColorStop(0, `rgb(${shade * 0.55},${shade * 0.75},${shade * 0.9})`);
        grd.addColorStop(1, `rgb(${shade * 0.4},${shade * 0.6},${shade * 0.78})`);
        g.fillStyle = grd;
        g.fillRect(x, y, cell, cell);
        g.fillStyle = 'rgba(40,50,60,0.9)';
        g.fillRect(x, y + cell * 0.84, cell, cell * 0.16); // spandrel
        g.fillStyle = '#c9d3da';
        g.fillRect(x, y, 3, cell);
        g.fillRect(x, y + cell * 0.84, cell, 3);
        if (rnd() < 0.4) {
          eg.fillStyle = rnd() < 0.8 ? '#ffe2a8' : '#cfe3ff';
          eg.fillRect(x + 4, y + 4, cell - 8, cell * 0.78);
        }
      }
  } else {
    const base = kind === 'limestone' ? [214, 202, 178] : kind === 'brick' ? [150, 78, 58] : [222, 206, 186];
    paintNoise(g, S, base as [number, number, number], kind === 'brick' ? 30 : 22, kind.length * 31);
    if (kind === 'brick') {
      g.strokeStyle = 'rgba(205,190,170,0.55)';
      g.lineWidth = 1.5;
      for (let y = 0; y < S; y += 8) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(S, y);
        g.stroke();
        for (let x = (y / 8) % 2 ? 0 : 8; x < S; x += 16) {
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x, y + 8);
          g.stroke();
        }
      }
    }
    if (kind === 'limestone') {
      g.strokeStyle = 'rgba(150,140,120,0.5)';
      g.lineWidth = 2;
      for (let y = 0; y < S; y += cell / 3) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(S, y);
        g.stroke();
      }
    }
    for (let j = 0; j < B; j++)
      for (let i = 0; i < B; i++) {
        const x = i * cell, y = j * cell;
        const wx = x + cell * 0.2, wy = y + cell * 0.18, ww = cell * 0.6, wh = cell * 0.56;
        // sill + lintel
        g.fillStyle = 'rgba(240,235,225,0.9)';
        g.fillRect(wx - 4, wy - 6, ww + 8, 6);
        g.fillRect(wx - 4, wy + wh, ww + 8, 7);
        // recessed glass with sky reflection gradient
        const grd = g.createLinearGradient(wx, wy, wx, wy + wh);
        grd.addColorStop(0, '#7f9fb6');
        grd.addColorStop(1, '#2e4152');
        g.fillStyle = grd;
        g.fillRect(wx, wy, ww, wh);
        g.fillStyle = 'rgba(255,255,255,0.12)';
        g.fillRect(wx + ww * 0.1, wy, ww * 0.25, wh);
        g.fillStyle = 'rgba(30,30,30,0.7)';
        g.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
        if (rnd() < 0.42) {
          eg.fillStyle = rnd() < 0.8 ? '#ffd48a' : '#cfe3ff';
          eg.fillRect(wx, wy, ww, wh);
        }
      }
  }
  // height for normals: glass panes recessed, frames raised
  const set: FacadeSet = {
    map: tex(c),
    normalMap: tex(normalFrom(c, kind === 'glass' ? 1.2 : 3), false),
    emissiveMap: tex(ec),
    roughness: kind === 'glass' ? 0.18 : 0.85,
    metalness: kind === 'glass' ? 0.4 : 0,
  };
  facadeCache.set(kind, set);
  return set;
}

/** Planar world-space UVs (x, z) / scale for horizontal geometry (roads, ground). */
export function worldUV(geo: THREE.BufferGeometry, scale: number) {
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / scale;
    uv[i * 2 + 1] = pos.getZ(i) / scale;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
