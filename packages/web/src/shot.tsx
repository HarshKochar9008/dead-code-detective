import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import gunUrl from "./assets/gun.mp3";
import { Logo, calm } from "./theme.tsx";

/** When the bullet has crossed, the page starts to blur; at two seconds the front door opens. */
export const BLUR_AT_MS = 1400;
export const LEAVE_AT_MS = 2000;
/** The gun on the front door fires at most once a second. */
export const COOLDOWN_MS = 1000;
/** How long a bullet stays on the screen: its flight and a little more. */
const FLIGHT_MS = 600;

/** Where the barrel's tip is, as a share of the image's width and height. */
const BARRELS = { mark: { x: 0.985, y: 0.11 }, logo: { x: 0.98, y: 0.09 } } as const;

interface Shot {
  id: number;
  x: number;
  y: number;
}

/** The point of the barrel on the screen, from the image's box. */
function muzzleOf(image: Element, barrel: { x: number; y: number }): { x: number; y: number } {
  const box = image.getBoundingClientRect();
  return { x: box.left + box.width * barrel.x, y: box.top + box.height * barrel.y };
}

/** The gun's sound. A browser may refuse to play it, which costs nothing but the sound. */
function bang(): void {
  try {
    const sound = new Audio(gunUrl);
    sound.volume = 0.6;
    sound.play().catch(() => undefined);
  } catch {
    // No audio here; the bullet still flies.
  }
}

/** One bullet and its flash, fixed to the screen at the barrel's tip. */
function Bullet({ x, y }: Readonly<{ x: number; y: number }>) {
  return (
    <>
      <span className="muzzle-flash absolute size-8 rounded-full bg-warning blur-[2px]" style={{ left: x, top: y }} />
      <span className="bullet-fly absolute" style={{ left: x, top: y }}>
        <span className="absolute top-1/2 right-full h-0.5 w-32 -translate-y-1/2 bg-gradient-to-r from-transparent to-ink" />
        <span className="absolute top-1/2 left-0 h-[5px] w-3.5 -translate-y-1/2 rounded-r-full bg-ink" />
      </span>
    </>
  );
}

function Bullets({ shots }: Readonly<{ shots: Shot[] }>) {
  if (shots.length === 0) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {shots.map((shot) => (
        <Bullet key={shot.id} x={shot.x} y={shot.y} />
      ))}
    </div>
  );
}

/** The logo, shaken by the shot's recoil. A new key replays the shake on every shot. */
function Kicked({ shots, children }: Readonly<{ shots: number; children: ReactNode }>) {
  return (
    <span key={shots} className={`block ${shots > 0 ? "recoil" : ""}`}>
      {children}
    </span>
  );
}

/** Timers that are cleared when the component goes. */
function useTimers(): (run: () => void, ms: number) => void {
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return (run, ms) => {
    timers.current.push(setTimeout(run, ms));
  };
}

/**
 * The 007 logo on the front door as a button. Each click fires a bullet across the screen with the gun's sound, at most
 * once a second; clicks in between are ignored. With reduced motion only the sound plays.
 */
export function GunLogo({ className = "" }: Readonly<{ className?: string }>) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [fired, setFired] = useState(0);
  const last = useRef(Number.NEGATIVE_INFINITY);
  const next = useRef(0);
  const later = useTimers();
  const fire = (event: MouseEvent<HTMLButtonElement>) => {
    const now = Date.now();
    if (now - last.current < COOLDOWN_MS) return;
    last.current = now;
    bang();
    setFired((count) => count + 1);
    if (calm()) return;
    const image = event.currentTarget.firstElementChild ?? event.currentTarget;
    const shot = { id: next.current++, ...muzzleOf(image, BARRELS.logo) };
    setShots((all) => [...all, shot]);
    later(() => setShots((all) => all.filter(({ id }) => id !== shot.id)), FLIGHT_MS);
  };
  return (
    <>
      <button type="button" onClick={fire} aria-label="Fire the 007 gun" title="Fire" className={`block rounded-md transition active:scale-95 ${className}`}>
        <Kicked shots={fired}>
          <Logo className="w-24 sm:w-28" />
        </Kicked>
      </button>
      <Bullets shots={shots} />
    </>
  );
}

/**
 * The 007 mark in the dashboard as a button. A click fires a bullet straight across the screen, blurs the page away and, at
 * two seconds, opens the front door. With reduced motion it goes there at once.
 */
export function ShotMark({ onLeave, onBlur }: Readonly<{ onLeave: () => void; onBlur: () => void }>) {
  const [shot, setShot] = useState<Shot | null>(null);
  const later = useTimers();
  const fire = (event: MouseEvent<HTMLButtonElement>) => {
    if (shot) return;
    if (calm()) {
      onLeave();
      return;
    }
    const image = event.currentTarget.firstElementChild ?? event.currentTarget;
    setShot({ id: 0, ...muzzleOf(image, BARRELS.mark) });
    later(onBlur, BLUR_AT_MS);
    later(onLeave, LEAVE_AT_MS);
  };
  return (
    <>
      <button
        type="button"
        onClick={fire}
        aria-label="Back to the front door"
        title="Back to the front door"
        className="mr-auto block rounded-md p-1 transition hover:opacity-80 md:mr-0 md:mb-8"
      >
        <Kicked shots={shot ? 1 : 0}>
          <Logo mark className="w-16 md:w-14" />
        </Kicked>
      </button>
      <Bullets shots={shot ? [shot] : []} />
    </>
  );
}
