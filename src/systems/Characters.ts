import * as THREE from 'three';
import { Arsenal } from '../combat/Weapons';
import { createPerson, animatePerson, type Appearance, type PersonModel } from '../render/People';

/**
 * Two playable characters, GTA VI style. Each has their own look, weapons,
 * health and gym stats; cash is shared. The one you're not playing waits in
 * the world where you left them.
 */
export interface Character {
  name: string;
  tagline: string;
  color: string;
  appearance: Appearance;
  arsenal: Arsenal;
  health: number;
  fitness: number;
  strength: number;
  x: number;
  z: number;
  facing: number;
  /** Standing model while this character isn't the one being played. */
  double?: PersonModel;
}

export const DEFAULT_CHARACTERS = (): Omit<Character, 'x' | 'z' | 'facing'>[] => [
  {
    name: 'Mateo',
    tagline: 'Wheelman',
    color: '#4aa3ff',
    appearance: {
      body: 'm', skin: '#c68642', hair: 'short', hairColor: '#1b1b1b', top: 'flannel', topColor: '#bf5700',
      legs: 'jeans', legsColor: '#273c75', shoes: '#f5f6fa', hat: 'none', hatColor: '#2d3436', glasses: false,
    },
    arsenal: new Arsenal(),
    health: 100,
    fitness: 0,
    strength: 0.1,
  },
  {
    name: 'Jess',
    tagline: 'Hustler',
    color: '#ff6fae',
    appearance: {
      body: 'f', skin: '#8d5524', hair: 'ponytail', hairColor: '#2b1d14', top: 'jacket', topColor: '#2d3436',
      legs: 'jeans', legsColor: '#0c2461', shoes: '#2d3436', hat: 'none', hatColor: '#2d3436', glasses: true,
    },
    arsenal: (() => {
      const a = new Arsenal();
      a.give('pistol', 2);
      return a;
    })(),
    health: 100,
    fitness: 0.15,
    strength: 0,
  },
];

export function serializeCharacters(cs: Character[]) {
  return cs.map((c) => ({
    name: c.name, appearance: c.appearance, arsenal: c.arsenal, health: c.health, fitness: c.fitness, strength: c.strength, x: c.x, z: c.z, facing: c.facing,
  }));
}

/** Show/hide the waiting (inactive) characters standing in the world. */
export function syncDoubles(scene: THREE.Scene, cs: Character[], active: number, groundY: (x: number, z: number) => number) {
  cs.forEach((c, i) => {
    if (i === active) {
      if (c.double) {
        scene.remove(c.double.root);
        c.double = undefined;
      }
      return;
    }
    if (!c.double) {
      c.double = createPerson(c.appearance);
      scene.add(c.double.root);
    }
    c.double.root.position.set(c.x, groundY(c.x, c.z), c.z);
    c.double.root.rotation.y = c.facing;
    animatePerson(c.double, 0, 0);
  });
}
