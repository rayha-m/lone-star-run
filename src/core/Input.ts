/**
 * Keyboard + mouse input. Tracks held keys, keys pressed this frame,
 * and accumulated mouse movement while the pointer is locked.
 */
export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  pointerLocked = false;
  /** Seconds since the mouse last moved the camera. */
  mouseIdle = 99;

  constructor(private el: HTMLElement) {
    const block = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);
    window.addEventListener('keydown', (e) => {
      if (!this.down.has(e.code)) this.pressed.add(e.code);
      this.down.add(e.code);
      if (block.has(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
    el.addEventListener('click', () => this.lock());
    // mouse buttons: left = shoot, right = aim (codes 'Mouse0' / 'Mouse2' share the key sets)
    el.addEventListener('mousedown', (e) => {
      const code = `Mouse${e.button}`;
      if (!this.down.has(code)) this.pressed.add(code);
      this.down.add(code);
    });
    window.addEventListener('mouseup', (e) => this.down.delete(`Mouse${e.button}`));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === el;
    });
    window.addEventListener('mousemove', (e) => {
      // fallback when pointer lock is unavailable: drag to look
      if (!this.pointerLocked && !(e.buttons & 1 && e.target === el)) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    window.addEventListener('wheel', (e) => (this.wheel += Math.sign(e.deltaY)), { passive: true });
  }

  lock() {
    if (this.pointerLocked) return;
    try {
      const r = this.el.requestPointerLock?.() as unknown;
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {});
    } catch {
      /* pointer lock unavailable (e.g. sandboxed iframe) — keyboard camera still works */
    }
  }

  isDown(code: string) {
    return this.down.has(code);
  }

  wasPressed(code: string) {
    return this.pressed.has(code);
  }

  /** -1..1 from two sets of keys. */
  axis(neg: string[], pos: string[]) {
    let v = 0;
    if (neg.some((k) => this.down.has(k))) v -= 1;
    if (pos.some((k) => this.down.has(k))) v += 1;
    return v;
  }

  endFrame(dt: number) {
    if (this.mouseDX !== 0 || this.mouseDY !== 0) this.mouseIdle = 0;
    else this.mouseIdle += dt;
    this.pressed.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
  }
}
