import {
  BoxGeometry,
  type BufferGeometry,
  CircleGeometry,
  ConeGeometry,
  CylinderGeometry,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshToonMaterial,
  SphereGeometry,
} from "three";

/** The palette of tokens.css, so that the owl belongs to the page. */
export const COLORS = {
  ink: 0x172554,
  white: 0xffffff,
  tint: 0x4169e1,
  paper: 0xf7f6f2,
} as const;

export type Mood = "idle" | "thinking" | "won" | "lost";

export interface Owl {
  root: Group;
  body: Group;
  head: Group;
  eyes: Group[];
  wings: Mesh[];
  chest: MeshBasicMaterial;
}

/** Two bands of shade: flat like a print, but still round. */
const toon = (color: number) => new MeshToonMaterial({ color });

function part(geometry: BufferGeometry, material: Material, at: [number, number, number], scale: [number, number, number] = [1, 1, 1]): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(...at);
  mesh.scale.set(...scale);
  return mesh;
}

/** A disc that faces the viewer. */
function disc(radius: number, material: Material, at: [number, number, number]): Mesh {
  return part(new CircleGeometry(radius, 64), material, at);
}

function eye(side: number): Group {
  const group = new Group();
  // In front of the head's curve, and turned with it, so that the face does not cut into the rings.
  group.position.set(side * 0.44, 0.12, 0.97);
  group.rotation.y = side * 0.28;
  const white = new MeshBasicMaterial({ color: COLORS.white });
  const ink = new MeshBasicMaterial({ color: COLORS.ink });
  group.add(disc(0.34, white, [0, 0, 0]), disc(0.24, ink, [0, 0, 0.005]), disc(0.09, white, [-0.05, 0.03, 0.01]));
  return group;
}

function buildHead(): { head: Group; eyes: Group[] } {
  const ink = toon(COLORS.ink);
  const head = new Group();
  head.position.y = 1.2;
  head.add(part(new SphereGeometry(0.95, 64, 48), ink, [0, 0, 0], [1.18, 0.92, 0.95]));
  const eyes = [eye(-1), eye(1)];
  head.add(...eyes);
  const beak = part(new ConeGeometry(0.09, 0.22, 3), toon(COLORS.tint), [0, -0.2, 0.92]);
  beak.rotation.x = Math.PI;
  head.add(beak);
  for (const side of [-1, 1]) {
    const tuft = part(new ConeGeometry(0.24, 0.5, 3), ink, [side * 0.82, 0.72, 0.1]);
    tuft.rotation.z = -side * 0.35;
    head.add(tuft);
  }
  head.add(part(new CylinderGeometry(0.02, 0.02, 0.36, 12), ink, [0, 0.98, 0]));
  head.add(part(new SphereGeometry(0.07, 24, 16), toon(COLORS.tint), [0, 1.18, 0]));
  return { head, eyes };
}

/** An open book with ink edges, like a line drawing. */
function buildBook(): Group {
  const book = new Group();
  const page = new MeshBasicMaterial({ color: COLORS.white });
  const edge = new LineBasicMaterial({ color: COLORS.ink });
  for (const side of [-1, 1]) {
    const geometry = new BoxGeometry(0.78, 0.04, 1.05);
    const leaf = part(geometry, page, [side * 0.4, 0, 0]);
    leaf.rotation.z = side * -0.12;
    leaf.add(new LineSegments(new EdgesGeometry(geometry), edge));
    for (const z of [-0.3, -0.12, 0.06, 0.24]) {
      const line = part(new BoxGeometry(0.5, 0.045, 0.012), new MeshBasicMaterial({ color: COLORS.tint }), [0, 0, z]);
      leaf.add(line);
    }
    book.add(leaf);
  }
  book.position.set(0, -0.62, 1.05);
  book.rotation.x = 0.95;
  return book;
}

function buildBody(): { body: Group; wings: Mesh[]; chest: MeshBasicMaterial } {
  const body = new Group();
  const ink = toon(COLORS.ink);
  body.add(part(new SphereGeometry(1, 64, 48), ink, [0, -0.1, 0], [1.05, 1.1, 0.9]));
  const chest = new MeshBasicMaterial({ color: COLORS.white });
  body.add(disc(0.08, chest, [0, 0.25, 0.9]));
  const wings = [-1, 1].map((side) => {
    const wing = part(new SphereGeometry(1, 48, 32), ink, [side * 1.02, -0.25, 0.1], [0.3, 0.72, 0.6]);
    wing.rotation.z = side * 0.18;
    return wing;
  });
  body.add(...wings, buildBook());
  return { body, wings, chest };
}

/** A robot owl reading a book, in the page's ink. Its body runs below the frame, as if it sat behind a desk. */
export function buildOwl(): Owl {
  const root = new Group();
  const { body, wings, chest } = buildBody();
  const { head, eyes } = buildHead();
  body.add(head);
  root.add(body);
  return { root, body, head, eyes, wings, chest };
}

const BLINK_EVERY_S = 3.7;
const BLINK_S = 0.14;

/** 1 with the eyes open, near 0 while they blink. */
export function eyeOpening(seconds: number): number {
  const into = seconds % BLINK_EVERY_S;
  if (into > BLINK_S) return 1;
  return Math.max(0.08, Math.abs(Math.cos((into / BLINK_S) * Math.PI)));
}

const approach = (from: number, to: number, rate: number): number => from + (to - from) * rate;

export interface Pose {
  seconds: number;
  /** Where to look, from -1 to 1 across and down. */
  look: { x: number; y: number };
  mood: Mood;
  /** Reduced motion: no floating, no flapping and no blinking. */
  still: boolean;
}

/** Moves the owl one frame towards its pose. Called again every frame, it eases into it. */
export function poseOwl(owl: Owl, { seconds, look, mood, still }: Pose): void {
  const lostDroop = mood === "lost" ? 0.35 : 0;
  owl.body.position.y = still ? 0 : Math.sin(seconds * 1.6) * 0.04;
  owl.head.rotation.y = approach(owl.head.rotation.y, look.x * 0.55, 0.12);
  owl.head.rotation.x = approach(owl.head.rotation.x, look.y * 0.28 + lostDroop, 0.12);
  const tilt = mood === "thinking" && !still ? Math.sin(seconds * 3) * 0.12 : 0;
  owl.head.rotation.z = approach(owl.head.rotation.z, tilt, 0.15);
  const opening = still ? 1 : eyeOpening(seconds);
  for (const eyeGroup of owl.eyes) eyeGroup.scale.y = mood === "lost" ? 0.45 : opening;
  const flap = mood === "won" && !still ? Math.sin(seconds * 14) * 0.45 : 0;
  owl.wings.forEach((wing, side) => {
    const sign = side === 0 ? -1 : 1;
    wing.rotation.z = sign * (0.18 + Math.max(0, flap));
  });
  owl.chest.color.setHex(still || Math.sin(seconds * 2.4) > -0.6 ? COLORS.white : COLORS.tint);
}
