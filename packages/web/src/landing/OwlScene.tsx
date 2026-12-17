import { useEffect, useRef, useState } from "react";
import { AmbientLight, DirectionalLight, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { COLORS, type Mood, buildOwl, poseOwl } from "./owl.ts";

/** Soft light from the front and above, so the owl's two shades fall the same way as a print's. */
export function addLights(scene: Scene): void {
  scene.add(new AmbientLight(COLORS.white, 1.6));
  const key = new DirectionalLight(COLORS.white, 2.2);
  key.position.set(2.5, 4, 5);
  scene.add(key);
}

interface Props {
  /** A cell to look at while the game is on. Without one, the owl follows the pointer. */
  look: { x: number; y: number } | null;
  mood: Mood;
}

function startScene(host: HTMLDivElement, props: { current: Props }): () => void {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.append(renderer.domElement);
  const scene = new Scene();
  addLights(scene);
  const owl = buildOwl();
  scene.add(owl.root);
  // Framed from the chest up: the bottom of the body and the book run out of the picture, as if behind a desk.
  const camera = new PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 1.0, 7.2);
  camera.lookAt(0, 0.65, 0);
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = host;
    renderer.setSize(width, height);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  };
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(host);
  let pointer = { x: 0, y: 0 };
  const follow = ({ clientX, clientY }: PointerEvent) => {
    const box = host.getBoundingClientRect();
    const clamp = (value: number) => Math.max(-1, Math.min(1, value));
    pointer = { x: clamp(((clientX - box.left) / box.width) * 2 - 1), y: clamp(((clientY - box.top) / box.height) * 2 - 1) };
  };
  addEventListener("pointermove", follow);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const start = performance.now();
  renderer.setAnimationLoop(() => {
    const { look, mood } = props.current;
    poseOwl(owl, { seconds: (performance.now() - start) / 1000, look: look ?? pointer, mood, still });
    renderer.render(scene, camera);
  });
  return () => {
    renderer.setAnimationLoop(null);
    removeEventListener("pointermove", follow);
    resize.disconnect();
    renderer.dispose();
    renderer.domElement.remove();
  };
}

/** The owl in 3D. Where the browser has no WebGL, a line of text says so in its place. */
export default function OwlScene(props: Readonly<Props>) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    try {
      return startScene(host.current, current);
    } catch {
      setFailed(true);
      return undefined;
    }
  }, []);
  return (
    <div ref={host} className="absolute inset-0" role="img" aria-label="The night owl, a small robot owl reading a book">
      {failed && <p className="p-6 text-muted">The owl needs WebGL, which this browser does not offer. The game works without it.</p>}
    </div>
  );
}
