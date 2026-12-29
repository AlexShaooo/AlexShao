/**
 * Photo lightbox for the about overlays (galleries and the Thank You photo).
 *
 * Built on a native modal <dialog> (showModal): Esc, focus handling and an
 * inert page come from the browser. The photo zooms from its tile and back,
 * starting from the tile's object-fit: cover crop so the open does not jump.
 * Durations and easing follow PhotoSwipe's defaults; animation is skipped
 * when the user prefers reduced motion.
 *
 * While open, isLightboxOpen() is true: scroll.ts and scene.ts check it so
 * wheel, touch and arrow keys do not navigate sections behind the dialog.
 */

export interface LightboxItem {
  src: string;
  /** Caption prefix, e.g. "photography" or "dad". */
  label: string;
  /**
   * The on-page image this photo zooms from and back to, if one is visible
   * right now. Asked at open and at close; null means fade instead.
   */
  origin?: () => HTMLElement | null;
}

export interface LightboxOptions {
  /** Photos in carousel order. The clicked one is items[index]. */
  items: LightboxItem[];
  index: number;
  onClose?: () => void;
}

const DURATION_MS = 333;
const EASING = 'cubic-bezier(.4, 0, .22, 1)';
const FADE_MS = 180;
const VIEW_W = 0.9;            // max fraction of viewport width
const VIEW_H = 0.82;           // max fraction of viewport height (room for caption)
const MAX_UPSCALE = 1.25;      // never wider than 1.25x the file's pixel width (CSS px)
const TILE_RADIUS = 12;        // matches .about-card border-radius
const OPEN_RADIUS = 6;
const SWIPE_PX = 50;

let dialog: HTMLDialogElement | null = null;
let photo: HTMLImageElement;
let backdrop: HTMLElement;
let caption: HTMLElement;
let prevBtn: HTMLButtonElement;
let nextBtn: HTMLButtonElement;

let open = false;
let closing = false;
let current: LightboxOptions | null = null;
let index = 0;

export function isLightboxOpen(): boolean {
  return open;
}

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function build(): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'lightbox';
  d.setAttribute('aria-label', 'Photo viewer');
  d.innerHTML = `
    <div class="lightbox-backdrop"></div>
    <img class="lightbox-photo" alt="" />
    <p class="lightbox-caption"></p>
    <button class="lightbox-btn lightbox-close" type="button" aria-label="Close" autofocus>&times;</button>
    <button class="lightbox-btn lightbox-prev" type="button" aria-label="Previous photo">&lsaquo;</button>
    <button class="lightbox-btn lightbox-next" type="button" aria-label="Next photo">&rsaquo;</button>
  `;
  document.body.appendChild(d);

  photo = d.querySelector('.lightbox-photo')!;
  backdrop = d.querySelector('.lightbox-backdrop')!;
  caption = d.querySelector('.lightbox-caption')!;
  prevBtn = d.querySelector('.lightbox-prev')!;
  nextBtn = d.querySelector('.lightbox-next')!;

  d.querySelector('.lightbox-close')!.addEventListener('click', () => close());
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));

  // Click on empty space (backdrop or dialog itself) closes
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target === backdrop) close();
  });

  // Esc: run the animated close instead of the instant native one
  d.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });

  d.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  });

  // Swipe: horizontal steps through the gallery, vertical closes
  let sx = 0, sy = 0, tracking = false;
  d.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    tracking = true; sx = e.clientX; sy = e.clientY;
  });
  d.addEventListener('pointerup', (e) => {
    if (!tracking) return;
    tracking = false;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
    else if (Math.abs(dy) > SWIPE_PX * 1.6) close();
  });
  d.addEventListener('pointercancel', () => { tracking = false; });

  window.addEventListener('resize', () => {
    if (open && !closing) placePhoto(finalRect());
  });

  return d;
}

/** Target rect for the current photo: fit in the viewport box, capped upscale. */
function finalRect(): DOMRect {
  const nw = photo.naturalWidth || 4, nh = photo.naturalHeight || 3;
  const maxW = Math.min(window.innerWidth * VIEW_W, nw * MAX_UPSCALE);
  const maxH = Math.min(window.innerHeight * VIEW_H, nh * MAX_UPSCALE);
  const s = Math.min(maxW / nw, maxH / nh);
  const w = nw * s, h = nh * s;
  const x = (window.innerWidth - w) / 2;
  const y = (window.innerHeight - h) / 2 - 12; // nudge up for the caption
  return new DOMRect(x, y, w, h);
}

function placePhoto(r: DOMRect) {
  photo.style.left = `${r.x}px`;
  photo.style.top = `${r.y}px`;
  photo.style.width = `${r.width}px`;
  photo.style.height = `${r.height}px`;
  caption.style.top = `${r.bottom + 14}px`;
}

/**
 * Transform and clip that make the photo at rect `f` look exactly like the
 * tile at rect `t` (object-fit: cover, centred, rounded corners).
 */
function tileFrame(f: DOMRect, t: DOMRect) {
  const s = Math.max(t.width / f.width, t.height / f.height);
  const dx = (t.x + t.width / 2) - (f.x + f.width / 2);
  const dy = (t.y + t.height / 2) - (f.y + f.height / 2);
  const ix = Math.max(0, (f.width - t.width / s) / 2);
  const iy = Math.max(0, (f.height - t.height / s) / 2);
  return {
    transform: `translate(${dx}px, ${dy}px) scale(${s})`,
    clipPath: `inset(${iy}px ${ix}px round ${TILE_RADIUS / s}px)`,
  };
}

const OPEN_FRAME = {
  transform: 'translate(0px, 0px) scale(1)',
  clipPath: `inset(0px 0px round ${OPEN_RADIUS}px)`,
};

/** Visible tile rect, or null if the tile is gone or off screen. */
function originRect(el: HTMLElement | null | undefined): DOMRect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  if (r.bottom < 0 || r.top > window.innerHeight) return null;
  return r;
}

async function loadInto(src: string) {
  photo.src = src;
  try { await photo.decode(); } catch { /* show whatever loaded */ }
}

function updateChrome() {
  if (!current) return;
  const n = current.items.length;
  const label = current.items[index].label;
  caption.textContent = n > 1 ? `${label} · ${index + 1} / ${n}` : label;
  prevBtn.hidden = nextBtn.hidden = n < 2;
}

export async function openLightbox(opts: LightboxOptions) {
  if (open || opts.items.length === 0) return;
  dialog ??= build();
  current = opts;
  index = opts.index;
  open = true;
  closing = false;

  const item = opts.items[index];
  await loadInto(item.src);
  if (!open) return;

  updateChrome();
  const f = finalRect();
  placePhoto(f);
  dialog.showModal();

  if (reducedMotion()) return;

  const origin = item.origin?.() ?? null;
  const t = originRect(origin);
  backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION_MS, easing: 'ease-out' });
  caption.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION_MS, delay: DURATION_MS * 0.5, fill: 'backwards' });
  if (t && origin) {
    origin.style.visibility = 'hidden';
    const anim = photo.animate([tileFrame(f, t), OPEN_FRAME], { duration: DURATION_MS, easing: EASING });
    anim.finished.finally(() => { origin.style.visibility = ''; });
  } else {
    photo.animate([{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'scale(1)' }],
      { duration: DURATION_MS, easing: EASING });
  }
}

async function step(dir: 1 | -1) {
  if (!open || closing || !current || current.items.length < 2) return;
  const n = current.items.length;
  index = (index + dir + n) % n;
  const motion = !reducedMotion();
  if (motion) {
    await photo.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS / 2, fill: 'forwards' }).finished;
  }
  await loadInto(current.items[index].src);
  updateChrome();
  placePhoto(finalRect());
  photo.getAnimations().forEach(a => a.cancel());
  if (motion) {
    photo.animate([{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: 'translateX(0)' }],
      { duration: FADE_MS, easing: EASING });
  }
}

export async function close() {
  if (!open || closing || !dialog || !current) return;
  closing = true;
  const target = current.items[index].origin?.() ?? null;
  const onClose = current.onClose;

  if (!reducedMotion()) {
    const f = finalRect();
    const t = originRect(target);
    photo.getAnimations().forEach(a => a.cancel());
    const anims: Animation[] = [
      backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION_MS, easing: 'ease-in', fill: 'forwards' }),
      caption.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' }),
    ];
    if (t && target) {
      target.style.visibility = 'hidden';
      anims.push(photo.animate([OPEN_FRAME, tileFrame(f, t)], { duration: DURATION_MS, easing: EASING, fill: 'forwards' }));
    } else {
      anims.push(photo.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(0.96)' }],
        { duration: DURATION_MS * 0.7, easing: EASING, fill: 'forwards' }));
    }
    await Promise.allSettled(anims.map(a => a.finished));
    if (target) target.style.visibility = '';
  }

  dialog.close();
  [photo, backdrop, caption].forEach(el => el.getAnimations().forEach(a => a.cancel()));
  open = false;
  closing = false;
  current = null;
  onClose?.();
}
