"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { View } from "@/lib/api";
import { points } from "@/lib/format";
import { quiet } from "@/lib/styles";

/** Height as colour, low blue to high red, for scans without RGB. */
function heightColours(pos: Float32Array, low: number, high: number) {
  const out = new Uint8Array(pos.length);
  const c = new THREE.Color();
  for (let i = 0; i < pos.length; i += 3) {
    const t = high > low ? (pos[i + 2]! - low) / (high - low) : 0.5;
    c.setHSL(0.66 * (1 - t), 0.85, 0.5);
    out[i] = c.r * 255;
    out[i + 1] = c.g * 255;
    out[i + 2] = c.b * 255;
  }
  return out;
}

/**
 * A WebGL point-cloud viewer. Levels load coarsest first, so the whole scan appears in a second and fills in as finer
 * levels arrive. Each level is count × 3 float32 positions (relative to the scan's centre), then count × 3 bytes of RGB.
 */
export function Viewer({ view }: { view: View }) {
  const host = useRef<HTMLDivElement>(null);
  const reset = useRef<() => void>(() => {});
  const [loaded, setLoaded] = useState(0);
  const [size, setSize] = useState(3);
  const material = useRef<THREE.PointsMaterial | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111318);
    const camera = new THREE.PerspectiveCamera(50, el.clientWidth / el.clientHeight, 0.05, 1e6);
    camera.up.set(0, 0, 1); // Surveys are Z-up.
    const controls = new OrbitControls(camera, renderer.domElement);
    // Size is in framebuffer pixels, so it is scaled by the pixel ratio to look the same on a high-density screen.
    const ratio = renderer.getPixelRatio();
    const mat = new THREE.PointsMaterial({ size: 3 * ratio, sizeAttenuation: false, vertexColors: true });
    material.current = mat;

    const span = view.bounds.max.map((v, i) => v - view.bounds.min[i]!);
    const radius = Math.max(Math.hypot(...span) / 2, 1);
    reset.current = () => {
      camera.position.set(radius * 0.55, -radius * 0.95, radius * 0.75);
      controls.target.set(0, 0, 0);
      controls.update();
    };
    reset.current();

    let frame = 0;
    const draw = () => {
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(draw);
    };
    draw();
    const resize = () => {
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", resize);

    const abort = new AbortController();
    const geometries: THREE.BufferGeometry[] = [];
    const lowZ = view.bounds.min[2] - view.center[2];
    const highZ = view.bounds.max[2] - view.center[2];
    void (async () => {
      let total = 0;
      for (const level of view.levels) {
        const res = await fetch(level.url, { signal: abort.signal });
        if (!res.ok) throw new Error(`a part of the scan could not be loaded (${res.status})`);
        const buf = await res.arrayBuffer();
        const pos = new Float32Array(buf, 0, level.count * 3);
        const geometry = new THREE.BufferGeometry();
        geometries.push(geometry);
        geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        const rgb = view.hasColor ? new Uint8Array(buf, level.count * 12, level.count * 3) : heightColours(pos, lowZ, highZ);
        geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3, true));
        scene.add(new THREE.Points(geometry, mat));
        total += level.count;
        setLoaded(total);
      }
    })().catch((err: unknown) => {
      if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "the scan could not be loaded");
    });

    return () => {
      abort.abort();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      controls.dispose();
      for (const g of geometries) g.dispose();
      mat.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
    // Keyed on the scan, not the object: a page refresh (after making a link) signs new URLs for the same levels,
    // and reloading millions of points for that would be wasted.
  }, [view.id]);

  useEffect(() => {
    if (material.current) material.current.size = size * Math.min(window.devicePixelRatio, 2);
  }, [size]);

  return (
    <div className="space-y-2">
      <div
        ref={host}
        role="img"
        aria-label={`3D view of ${view.name}: drag to orbit, scroll to zoom, right-drag to pan`}
        className="h-[62vh] min-h-80 w-full overflow-hidden rounded-lg bg-zinc-900"
      />
      <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
        <span role="status" data-loaded={loaded === view.pointsKept ? "all" : "partial"}>
          {error ??
            (loaded === view.pointsKept ? `All ${points(loaded)} shown` : `Loading: ${points(loaded)} of ${points(view.pointsKept)}`)}
        </span>
        <span>Drag to orbit, scroll to zoom, right-drag to pan.</span>
        <label className="flex items-center gap-2">
          Point size
          <input type="range" min={1} max={6} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        </label>
        <button type="button" className={quiet} onClick={() => reset.current()}>
          Reset view
        </button>
      </div>
    </div>
  );
}
