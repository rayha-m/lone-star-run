/**
 * Phone vibration that also works on iPhones.
 *
 * Android browsers support navigator.vibrate(). iPhone Safari doesn't, but
 * since iOS 18 Safari has a native "switch" checkbox (<input type=checkbox
 * switch>) that gives a haptic tick whenever it flips. Clicking a hidden
 * label for one of those switches is the only way a web page can make an
 * iPhone vibrate, so that's what this does. A longer "buzz" becomes a few
 * ticks in a row.
 */

let label: HTMLLabelElement | null = null;

function iosSwitch() {
  if (label) return label;
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.id = 'haptic-switch';
  label = document.createElement('label');
  label.htmlFor = input.id;
  for (const el of [input, label]) {
    el.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    el.setAttribute('aria-hidden', 'true');
  }
  document.body.append(input, label);
  return label;
}

export const isIOS = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Vibrate for about `ms` milliseconds. */
export function haptic(ms: number) {
  if (typeof navigator.vibrate === 'function' && !isIOS()) {
    navigator.vibrate(Math.min(400, ms));
    return;
  }
  if (!isIOS()) return;
  const l = iosSwitch();
  // one tick for a tap; up to four ticks ~70 ms apart for a hit or crash
  const ticks = ms < 30 ? 1 : Math.min(4, 1 + Math.round(ms / 90));
  for (let i = 0; i < ticks; i++) setTimeout(() => l.click(), i * 70);
}
