// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { LoaderCircle, RotateCcw } from "../../../shared/ui/icons";

function supportsWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) {
      for (const val of Object.values(mat)) {
        if (val && typeof val === "object" && "isTexture" in val) {
          (val as THREE.Texture).dispose();
        }
      }
      mat.dispose();
    }
  });
}

function setMeshWireframe(root: THREE.Object3D | null, wireframe: boolean): void {
  if (!root) return;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) {
      if ("wireframe" in mat) (mat as THREE.MeshStandardMaterial).wireframe = wireframe;
    }
  });
}

function normalizeAndCenterModel(model: THREE.Object3D): void {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scale = 2.0 / maxDim;
  model.scale.multiplyScalar(scale);
  model.position.sub(center.multiplyScalar(scale));
}

interface MountViewportArgs {
  host: HTMLDivElement;
  url: string;
  initialAutoRotate: boolean;
  initialWireframe: boolean;
  onControls: (c: OrbitControls | null) => void;
  onRoot: (r: THREE.Object3D | null) => void;
  onReady: () => void;
  onError: (msg: string) => void;
}

function createStudioThreeRig(host: HTMLDivElement, initialAutoRotate: boolean) {
  const scene = new THREE.Scene();
  const width = Math.max(host.clientWidth, 320);
  const height = Math.max(host.clientHeight, 260);
  const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 100);
  camera.position.set(2.4, 1.6, 2.8);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.innerHTML = "";
  host.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.35));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
  keyLight.position.set(4, 6, 5);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
  rimLight.position.set(-4, 2, -4);
  scene.add(rimLight);
  const grid = new THREE.GridHelper(4, 12, 0x64748b, 0x334155);
  grid.position.y = -1.02;
  scene.add(grid);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = initialAutoRotate;
  controls.autoRotateSpeed = 1.6;

  return { scene, camera, renderer, grid, controls };
}

function mountGltfViewport({
  host,
  url,
  initialAutoRotate,
  initialWireframe,
  onControls,
  onRoot,
  onReady,
  onError,
}: MountViewportArgs): () => void {
  const { scene, camera, renderer, grid, controls } = createStudioThreeRig(host, initialAutoRotate);
  onControls(controls);

  let cancelled = false;
  let rafId = 0;
  let loaded: THREE.Object3D | null = null;
  const loader = new GLTFLoader();
  loader.setCrossOrigin("anonymous");
  loader.load(
    url,
    (gltf) => {
      if (cancelled) {
        disposeObject3D(gltf.scene);
        return;
      }
      normalizeAndCenterModel(gltf.scene);
      setMeshWireframe(gltf.scene, initialWireframe);
      loaded = gltf.scene;
      onRoot(gltf.scene);
      scene.add(gltf.scene);
      onReady();
    },
    undefined,
    (err) => {
      if (!cancelled) onError(err instanceof Error ? err.message : "Failed to load .glb mesh");
    },
  );

  const resizeObs =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          const w = Math.max(host.clientWidth, 240);
          const h = Math.max(host.clientHeight, 220);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        })
      : null;
  resizeObs?.observe(host);

  const tick = () => {
    if (cancelled) return;
    controls.update();
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(tick);
  };
  rafId = window.requestAnimationFrame(tick);

  return () => {
    cancelled = true;
    window.cancelAnimationFrame(rafId);
    resizeObs?.disconnect();
    controls.dispose();
    onControls(null);
    if (loaded) disposeObject3D(loaded);
    onRoot(null);
    grid.geometry.dispose();
    renderer.dispose();
    host.innerHTML = "";
  };
}

function ViewportControlsBar({
  autoRotate,
  wireframe,
  onToggleRotate,
  onToggleWireframe,
  onResetCamera,
}: {
  autoRotate: boolean;
  wireframe: boolean;
  onToggleRotate: () => void;
  onToggleWireframe: () => void;
  onResetCamera: () => void;
}) {
  const activeCls = "border-accent/50 bg-selection text-content";
  const idleCls = "border-content/10 bg-background-base/85 text-content/70 hover:text-content";
  return (
    <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
      <button
        type="button"
        onClick={onToggleRotate}
        className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${autoRotate ? activeCls : idleCls}`}
      >
        Turntable
      </button>
      <button
        type="button"
        onClick={onToggleWireframe}
        className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${wireframe ? activeCls : idleCls}`}
      >
        Wireframe
      </button>
      <button
        type="button"
        title="Reset camera"
        aria-label="Reset camera"
        onClick={onResetCamera}
        className="grid size-7 place-items-center rounded-md border border-content/10 bg-background-base/85 text-content/70 hover:text-content"
      >
        <RotateCcw className="size-3.5" />
      </button>
    </div>
  );
}

export function Model3DViewer({ url, label }: { url: string; label?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const loadedRootRef = useRef<THREE.Object3D | null>(null);
  const [autoRotate, setAutoRotate] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "no-webgl">(() =>
    supportsWebGL() ? "loading" : "no-webgl",
  );
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    setMeshWireframe(loadedRootRef.current, wireframe);
  }, [wireframe]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !supportsWebGL()) {
      setStatus("no-webgl");
      return;
    }
    setStatus("loading");
    setErrorMsg("");
    return mountGltfViewport({
      host,
      url,
      initialAutoRotate: autoRotate,
      initialWireframe: wireframe,
      onControls: (c) => {
        controlsRef.current = c;
      },
      onRoot: (r) => {
        loadedRootRef.current = r;
      },
      onReady: () => setStatus("ready"),
      onError: (msg) => {
        setStatus("error");
        setErrorMsg(msg);
      },
    });
  }, [url]);

  if (status === "no-webgl") {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-content/10 bg-content/4 px-4 text-center">
        <div className="text-[13px] font-medium text-content">3D Mesh Ready (.glb)</div>
        <div className="text-[11.5px] text-content/55">{label || "Interactive WebGL preview unavailable in this environment."}</div>
      </div>
    );
  }

  return (
    <div className="relative h-72 w-full overflow-hidden rounded-xl border border-content/10 bg-content/4">
      <div ref={hostRef} className="size-full cursor-grab active:cursor-grabbing" />
      {status === "loading" ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-background-base/40">
          <div className="flex items-center gap-2 rounded-full border border-content/10 bg-background-base/90 px-3 py-1.5 text-[12px] text-content">
            <LoaderCircle className="size-3.5 animate-spin" />
            <span>Loading 3D mesh…</span>
          </div>
        </div>
      ) : null}
      {status === "error" ? (
        <div className="absolute inset-0 grid place-items-center bg-background-base/80 p-4 text-center">
          <div className="max-w-xs space-y-1">
            <div className="text-[12.5px] font-medium text-content">Couldn't render .glb preview</div>
            <div className="text-[11px] text-content/55">{errorMsg}</div>
          </div>
        </div>
      ) : null}
      <ViewportControlsBar
        autoRotate={autoRotate}
        wireframe={wireframe}
        onToggleRotate={() => setAutoRotate((v) => !v)}
        onToggleWireframe={() => setWireframe((v) => !v)}
        onResetCamera={() => controlsRef.current?.reset()}
      />
    </div>
  );
}
