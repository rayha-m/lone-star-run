import type { Arsenal, ItemId, WeaponId } from '../combat/Weapons';
import { ITEMS, WEAPONS } from '../combat/Weapons';
import type { Appearance, HairStyle, HatStyle, LegStyle, TopStyle } from '../render/People';
import type { ShopRow } from '../ui/HUD';

export type ShopKind = 'guns' | 'clothes' | 'barber' | 'store' | 'wardrobe' | 'truck';

export interface ShopHost {
  cash(): number;
  spend(n: number): boolean;
  arsenal(): Arsenal;
  appearance(): Appearance;
  setAppearance(a: Appearance): void;
  banner(t: string, s?: string, c?: string): void;
  save(): void;
}

const TOPS: TopStyle[] = ['tee', 'hoodie', 'tank', 'jacket', 'flannel'];
const LEGS: LegStyle[] = ['jeans', 'shorts', 'skirt'];
const HATS: HatStyle[] = ['none', 'cap', 'cowboy', 'beanie'];
const HAIRS: HairStyle[] = ['short', 'buzz', 'long', 'ponytail', 'curly', 'bald'];
const COLORS = ['#e74c3c', '#bf5700', '#f1c40f', '#2ecc71', '#16a085', '#3498db', '#273c75', '#9b59b6', '#fd79a8', '#ecf0f1', '#95a5a6', '#2d3436', '#6d4c41', '#c8a165'];
const HAIR_COLORS = ['#1b1b1b', '#3b2416', '#6b4423', '#a67b5b', '#d9b26f', '#e8e2d0', '#b03a2e', '#6c5ce7', '#00b894'];
const SKINS = ['#ffdbac', '#f1c27d', '#e0ac69', '#c68642', '#a0673c', '#8d5524', '#6b4226'];

const next = <T>(list: readonly T[], cur: T) => list[(list.indexOf(cur) + 1) % list.length];

/**
 * Shop menus. Clothes and barber edit a draft look that previews live on the
 * character; you pay when you confirm (wardrobe at home is free).
 */
export class Shops {
  kind: ShopKind | null = null;
  private draft: Appearance | null = null;
  private original: Appearance | null = null;

  constructor(private h: ShopHost) {}

  open(kind: ShopKind) {
    this.kind = kind;
    if (kind === 'clothes' || kind === 'barber' || kind === 'wardrobe') {
      this.original = { ...this.h.appearance() };
      this.draft = { ...this.original };
    }
  }

  /** Close; un-bought looks revert. */
  close() {
    if (this.original && this.draft && (this.kind === 'clothes' || this.kind === 'barber')) this.h.setAppearance(this.original);
    this.kind = null;
    this.draft = this.original = null;
  }

  get title() {
    return ({ guns: 'Lone Star Arms', clothes: 'SoCo Threads', barber: 'Rainey St Barbers', store: '24/7 Store', wardrobe: 'Your wardrobe', truck: 'Food truck' } as const)[this.kind ?? 'store'];
  }

  rows(): ShopRow[] {
    const a = this.h.arsenal();
    const d = this.draft;
    switch (this.kind) {
      case 'guns': {
        const rows: ShopRow[] = (['pistol', 'smg', 'shotgun', 'rifle'] as WeaponId[]).map((w) =>
          a.owned.has(w)
            ? { label: `${WEAPONS[w].name} ammo`, desc: `+${WEAPONS[w].mag} rounds (have ${a.reserve[w] ?? 0})`, price: WEAPONS[w].ammoPrice }
            : { label: WEAPONS[w].name, desc: `${WEAPONS[w].damage * WEAPONS[w].pellets} dmg · ${WEAPONS[w].mag}-round mag${WEAPONS[w].auto ? ' · full auto' : ''}`, price: WEAPONS[w].price },
        );
        rows.push({ label: ITEMS.armor.name, desc: `${ITEMS.armor.desc} (have ${a.items.armor})`, price: ITEMS.armor.price });
        rows.push({ label: ITEMS.medkit.name, desc: `${ITEMS.medkit.desc} (have ${a.items.medkit})`, price: ITEMS.medkit.price });
        return rows;
      }
      case 'store':
      case 'truck':
        return (['snack', 'energy', 'medkit'] as ItemId[]).map((it) => ({ label: ITEMS[it].name, desc: `${ITEMS[it].desc} (have ${a.items[it]})`, price: it === 'medkit' ? 150 : ITEMS[it].price }));
      case 'clothes':
      case 'wardrobe':
        return [
          { label: `Top: ${d!.top}`, desc: 'Click to change style', price: 0 },
          { label: 'Top color', desc: 'Click to change', price: 0, swatch: d!.topColor },
          { label: `Bottoms: ${d!.legs}`, desc: 'Click to change style', price: 0 },
          { label: 'Bottoms color', desc: 'Click to change', price: 0, swatch: d!.legsColor },
          { label: 'Shoes', desc: 'Click to change', price: 0, swatch: d!.shoes },
          { label: `Hat: ${d!.hat}`, desc: 'Click to change', price: 0 },
          { label: 'Hat color', desc: 'Click to change', price: 0, swatch: d!.hatColor },
          { label: `Sunglasses: ${d!.glasses ? 'on' : 'off'}`, desc: 'Click to toggle', price: 0 },
          { label: this.kind === 'wardrobe' ? 'Keep this outfit' : 'Buy this outfit', desc: 'Changing clothes doesn’t clear your wanted level, but it helps you blend in', price: this.kind === 'wardrobe' ? 0 : 80 },
        ];
      case 'barber':
        return [
          { label: `Hair: ${d!.hair}`, desc: 'Click to change style', price: 0 },
          { label: 'Hair color', desc: 'Click to change', price: 0, swatch: d!.hairColor },
          { label: 'Skin tone', desc: 'Click to change', price: 0, swatch: d!.skin },
          { label: `Body: ${d!.body === 'f' ? 'feminine' : 'masculine'}`, desc: 'Click to change', price: 0 },
          { label: 'Buy this look', desc: '', price: 40 },
        ];
    }
    return [];
  }

  /** Activate row i. Returns true if the menu should close. */
  pick(i: number): boolean {
    const a = this.h.arsenal();
    const d = this.draft;
    const preview = () => d && this.h.setAppearance(d);
    switch (this.kind) {
      case 'guns': {
        const ws: WeaponId[] = ['pistol', 'smg', 'shotgun', 'rifle'];
        if (i < 4) {
          const w = ws[i];
          const owned = a.owned.has(w);
          const price = owned ? WEAPONS[w].ammoPrice : WEAPONS[w].price;
          if (!this.h.spend(price)) return false;
          if (owned) a.reserve[w] = (a.reserve[w] ?? 0) + WEAPONS[w].mag;
          else {
            a.give(w, 3);
            a.select(w);
          }
          this.h.banner(owned ? 'Ammo' : WEAPONS[w].name, `-$${price}`, '#e74c3c');
        } else {
          const it: ItemId = i === 4 ? 'armor' : 'medkit';
          if (!this.h.spend(ITEMS[it].price)) return false;
          a.items[it]++;
          this.h.banner(ITEMS[it].name, `-$${ITEMS[it].price} · press ${it === 'armor' ? 9 : 8} to use`, '#e74c3c');
        }
        this.h.save();
        return false;
      }
      case 'store':
      case 'truck': {
        const it = (['snack', 'energy', 'medkit'] as ItemId[])[i];
        if (!it) return false;
        if (!this.h.spend(it === 'medkit' ? 150 : ITEMS[it].price)) return false;
        a.items[it]++;
        this.h.banner(ITEMS[it].name, `Added to inventory (press ${i + 6} to use)`, '#2ecc71');
        this.h.save();
        return false;
      }
      case 'clothes':
      case 'wardrobe':
        if (!d) return true;
        if (i === 0) d.top = next(TOPS, d.top);
        if (i === 1) d.topColor = next(COLORS, d.topColor);
        if (i === 2) d.legs = next(LEGS, d.legs);
        if (i === 3) d.legsColor = next(COLORS, d.legsColor);
        if (i === 4) d.shoes = next(COLORS, d.shoes);
        if (i === 5) d.hat = next(HATS, d.hat);
        if (i === 6) d.hatColor = next(COLORS, d.hatColor);
        if (i === 7) d.glasses = !d.glasses;
        if (i === 8) {
          if (this.kind === 'clothes' && !this.h.spend(80)) return false;
          this.original = { ...d };
          this.h.banner('New look', this.kind === 'clothes' ? '-$80' : '', '#00cec9');
          this.h.save();
          return true;
        }
        preview();
        return false;
      case 'barber':
        if (!d) return true;
        if (i === 0) d.hair = next(HAIRS, d.hair);
        if (i === 1) d.hairColor = next(HAIR_COLORS, d.hairColor);
        if (i === 2) d.skin = next(SKINS, d.skin);
        if (i === 3) d.body = d.body === 'f' ? 'm' : 'f';
        if (i === 4) {
          if (!this.h.spend(40)) return false;
          this.original = { ...d };
          this.h.banner('Fresh cut', '-$40', '#fab1a0');
          this.h.save();
          return true;
        }
        preview();
        return false;
    }
    return true;
  }
}
