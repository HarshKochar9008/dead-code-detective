import { useEffect, useRef, useState } from "react";
import owlUrl from "../assets/owl-3d.png";
import { cellDirection } from "./game.ts";

export type Mood = "idle" | "thinking" | "won" | "lost";

/** Where the owl looks, from -1 to 1 across and down. */
export interface Look {
  x: number;
  y: number;
}

/** How far the head turns towards what it looks at, in degrees. */
export const TURN_DEGREES = 10;
/** How far a pupil moves inside its iris, in the picture's pixels. */
export const PUPIL_REACH = 9;
/** How far the eyes move with the head, more than the body does, so the head seems to turn. */
const EYES_SHIFT = 1.8;
/** A pointer this far from the owl, in screen pixels, makes it look half way to the side. */
const HALF_WAY_PX = 260;
const BLINK_EVERY_MS = 4200;
const BLINK_MS = 140;
const ROLL_EVERY_MS = 9000;
const ROLL_MS = 1000;

/** The centres of the eyes in the 256-pixel picture, measured from it, and the size of what covers them. */
const EYES = [83.5, 171.5] as const;
const EYE_Y = 75;
const SOCKET_R = 34;
const IRIS_R = 26;
const PUPIL_R = 15;

const MOOD_NAMES: Record<Mood, string> = {
  idle: "The night owl",
  thinking: "The night owl, thinking",
  won: "The night owl, pleased with itself",
  lost: "The night owl, beaten",
};

/** Turns a distance from the owl into where it looks: near 0 close by, near 1 far away, never past it. */
export function lookTowards(dx: number, dy: number): Look {
  const ease = (distance: number) => distance / (Math.abs(distance) + HALF_WAY_PX) + 0;
  return { x: ease(dx), y: ease(dy) };
}

/** How the head stands: it turns and leans towards what it looks at, grows when it wins and slumps when it loses. */
export function headPose(mood: Mood, look: Look): string {
  if (mood === "lost") return "translateY(8px) rotate(-10deg) scale(0.95)";
  const turn = `translateX(${(look.x * 4).toFixed(1)}px) rotate(${(look.x * TURN_DEGREES).toFixed(1)}deg)`;
  return mood === "won" ? `${turn} scale(1.08)` : turn;
}

/** Where the pupils sit inside the irises. */
export function pupilPose(look: Look): Look {
  return { x: look.x * PUPIL_REACH + 0, y: look.y * PUPIL_REACH + 0 };
}

const calm = (): boolean => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Where the pointer is, as a look from the owl's own centre. Null until the pointer has moved. */
function usePointerLook(owl: React.RefObject<HTMLDivElement | null>): Look | null {
  const [look, setLook] = useState<Look | null>(null);
  useEffect(() => {
    let frame = 0;
    const onMove = ({ clientX, clientY }: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = owl.current?.getBoundingClientRect();
        if (box) setLook(lookTowards(clientX - (box.left + box.width / 2), clientY - (box.top + box.height * 0.3)));
      });
    };
    globalThis.addEventListener("pointermove", onMove);
    return () => {
      cancelAnimationFrame(frame);
      globalThis.removeEventListener("pointermove", onMove);
    };
  }, [owl]);
  return look;
}

/** True for a moment now and then: the owl blinks, or rolls its eyes. */
function useNowAndThen(everyMs: number, forMs: number, on: boolean): boolean {
  const [now, setNow] = useState(false);
  useEffect(() => {
    if (!on || calm()) return undefined;
    let end: ReturnType<typeof setTimeout> | undefined;
    const every = setInterval(() => {
      setNow(true);
      end = setTimeout(() => setNow(false), forMs);
    }, everyMs);
    return () => {
      clearInterval(every);
      clearTimeout(end);
    };
  }, [everyMs, forMs, on]);
  return on && now;
}

function Eye({ cx, pupil, closed, rolling }: Readonly<{ cx: number; pupil: Look; closed: boolean; rolling: boolean }>) {
  const centre = { transformOrigin: `${cx}px ${EYE_Y}px`, transformBox: "view-box" } as const;
  return (
    <g>
      <circle cx={cx} cy={EYE_Y} r={SOCKET_R} fill="url(#owl-socket)" />
      <g className="transition-transform duration-100" style={{ ...centre, transform: `scaleY(${closed ? 0.08 : 1})` }}>
        <circle cx={cx} cy={EYE_Y} r={IRIS_R} fill="url(#owl-iris)" />
        {/* Rolling turns the pupil round the iris's centre; otherwise it looks where the owl looks. */}
        <g className={rolling ? "owl-roll" : ""} style={centre}>
          <g className="transition-transform duration-150 ease-out" style={{ transform: `translate(${rolling ? 0 : pupil.x}px, ${rolling ? -PUPIL_REACH : pupil.y}px)` }}>
            <circle cx={cx} cy={EYE_Y} r={PUPIL_R} fill="url(#owl-pupil)" />
            <circle cx={cx - 5} cy={EYE_Y - 6} r="4" fill="#ffffff" opacity="0.85" />
            <circle cx={cx + 5} cy={EYE_Y + 5} r="1.8" fill="#ffffff" opacity="0.6" />
          </g>
        </g>
      </g>
    </g>
  );
}

/**
 * The night owl, a 3D render from Microsoft's Fluent Emoji (MIT licence), in front of the moon. Its eyes are drawn over the
 * picture's own, so that they can move: they follow the pointer, blink now and then, and roll while the owl thinks. The head
 * turns towards the pointer, and the eyes move further than the body, so that it seems to turn in depth. Without a pointer
 * the owl looks at the cell just played.
 */
export function Owl({ mood, focus }: Readonly<{ mood: Mood; focus: number | null }>) {
  const owl = useRef<HTMLDivElement>(null);
  const pointer = usePointerLook(owl);
  const blinking = useNowAndThen(BLINK_EVERY_MS, BLINK_MS, mood !== "lost");
  const rollingIdle = useNowAndThen(ROLL_EVERY_MS, ROLL_MS, mood === "idle");
  const fromGame = focus === null ? { x: 0, y: 0 } : { x: cellDirection(focus).x * 0.6, y: cellDirection(focus).y * 0.6 };
  const look = pointer ?? fromGame;
  const rolling = !calm() && (mood === "thinking" || rollingIdle);
  const pupil = pupilPose(mood === "won" ? { x: look.x, y: -0.6 } : look);
  return (
    <div ref={owl} className="relative aspect-square w-full overflow-hidden rounded-full">
      <div aria-hidden="true" className="absolute inset-0 rounded-full bg-[radial-gradient(circle_at_35%_30%,#ffd978,var(--l-amber)_60%,#e09a12)]" />
      <div
        role="img"
        aria-label={MOOD_NAMES[mood]}
        className="relative mx-auto mt-[14%] w-[80%] origin-bottom transition-transform duration-300 ease-out"
        style={{ transform: headPose(mood, look) }}
      >
        <img src={owlUrl} alt="" width={256} height={256} className={`block w-full drop-shadow-[0_10px_14px_rgb(0_0_0/0.35)] ${mood === "lost" ? "grayscale-[0.6]" : ""}`} />
        <svg
          aria-hidden="true"
          viewBox="0 0 256 256"
          className="absolute inset-0 h-full w-full transition-transform duration-300 ease-out"
          style={{ transform: `translate(${(look.x * EYES_SHIFT).toFixed(1)}%, ${(look.y * EYES_SHIFT * 0.5).toFixed(1)}%)` }}
        >
          <defs>
            <radialGradient id="owl-socket">
              <stop offset="0.8" stopColor="#3b2f36" />
              <stop offset="1" stopColor="#4a3a3e" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="owl-iris" cx="0.4" cy="0.35" r="0.7">
              <stop offset="0" stopColor="#fff07a" />
              <stop offset="0.55" stopColor="#f8d41e" />
              <stop offset="1" stopColor="#d9a40c" />
            </radialGradient>
            <radialGradient id="owl-pupil" cx="0.4" cy="0.35" r="0.75">
              <stop offset="0" stopColor="#6e5468" />
              <stop offset="1" stopColor="#2c1f29" />
            </radialGradient>
          </defs>
          {EYES.map((cx) => (
            <Eye key={cx} cx={cx} pupil={pupil} closed={mood === "lost" || blinking} rolling={rolling && mood !== "lost"} />
          ))}
        </svg>
      </div>
    </div>
  );
}
