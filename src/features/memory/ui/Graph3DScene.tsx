// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-style 3D Layer-Trunk Memory & Architecture Atlas (Three.js)
 *
 * Interactive 3D orbital tree view of Watchman's Memory Graph (`GraphPage.tsx`).
 * Places the core hub as a luminous vertical trunk and stratifies dependent
 * modules, files, conversations, and topics by hop layer along altitude rings.
 */

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { GraphModel, ModelNode } from "../model/graphModel";
import {
  computeAtlas3DLayout,
  computeReach,
  edgeKey,
  type ReachDirection,
  type RouteResult,
} from "../model/graphAnalytics";
import { KIND_LABELS, nodeColor, type GraphDetail } from "./graphScene";

export interface Graph3DSceneProps {
  model: GraphModel;
  selectedId: string | null;
  reachDirection: ReachDirection;
  route: RouteResult | null;
  cycleIds: ReadonlySet<string>;
  issueCounts: ReadonlyMap<string, number>;
  onSelect: (detail: GraphDetail | null) => void;
}

function buildDetailForNode(model: GraphModel, node: ModelNode): GraphDetail {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const neighbors: GraphDetail["neighbors"] = [];
  const seen = new Set<string>();
  for (const e of model.edges) {
    const otherId = e.from === node.id ? e.to : e.to === node.id ? e.from : null;
    if (!otherId || seen.has(otherId)) continue;
    const other = byId.get(otherId);
    if (!other) continue;
    seen.add(otherId);
    neighbors.push({
      id: other.id,
      title: other.title.length > 44 ? `${other.title.slice(0, 43)}…` : other.title,
      color: nodeColor(other.kind),
      kind: other.kind,
    });
  }
  return {
    id: node.id,
    title: node.title,
    kind: KIND_LABELS[node.kind] ?? node.kind,
    isConversation: node.kind === "Conversation",
    color: nodeColor(node.kind),
    meta: `${node.deg} link${node.deg === 1 ? "" : "s"}${
      node.ts ? ` · ${new Date(node.ts * 1000).toLocaleString()}` : ""
    }`,
    neighbors: neighbors.slice(0, 80),
  };
}

export function Graph3DScene({
  model,
  selectedId,
  reachDirection,
  route,
  cycleIds,
  issueCounts,
  onSelect,
}: Graph3DSceneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [hoveredLabel, setHoveredLabel] = useState<{ text: string; kind: string; x: number; y: number } | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : "WebGL unavailable");
      return;
    }
    setWebglError(null);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight));
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.cursor = "grab";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      46,
      Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight),
      0.5,
      900,
    );

    const ambient = new THREE.AmbientLight(0xffffff, 0.72);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(45, 75, 55);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xd97757, 0.45);
    rimLight.position.set(-55, -35, -45);
    scene.add(rimLight);

    const layout = computeAtlas3DLayout(model);
    const disposables: { dispose: () => void }[] = [];

    // Highlight sets
    let litNodes: Set<string> | null = null;
    let litEdges: Set<string> | null = null;
    if (route && route.nodeIds.length > 0) {
      litNodes = new Set(route.nodeIds);
      litEdges = new Set(route.edgeKeys);
    } else if (selectedId) {
      const reach = computeReach(model, selectedId, reachDirection, 3);
      litNodes = new Set(reach.hops.keys());
      litEdges = reach.edgeKeys;
    }
    const filtering = litNodes !== null;

    // 1. Luminous central trunk pillar + subtle altitude layer rings
    const trunkH = Math.max(24, (layout.maxLayer + 1) * 14);
    const trunkGeo = new THREE.CylinderGeometry(0.42, 0.72, trunkH, 16);
    const trunkMat = new THREE.MeshBasicMaterial({
      color: 0xd97757,
      transparent: true,
      opacity: 0.24,
    });
    disposables.push(trunkGeo, trunkMat);
    scene.add(new THREE.Mesh(trunkGeo, trunkMat));

    for (let layer = 1; layer <= layout.maxLayer; layer++) {
      const ringR = 16 + layer * 14;
      const y = (layer - layout.maxLayer / 2) * 14;
      const ringGeo = new THREE.RingGeometry(ringR - 0.14, ringR + 0.14, 72);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x9aa0ad,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.14,
      });
      disposables.push(ringGeo, ringMat);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      scene.add(ring);
    }

    // 2. Nodes as spheres (+ amber torus for cycles, red halo for audit findings)
    const sphereGeo = new THREE.SphereGeometry(1, 20, 16);
    const torusGeo = new THREE.TorusGeometry(1.55, 0.14, 10, 28);
    disposables.push(sphereGeo, torusGeo);

    const pickables: THREE.Mesh[] = [];
    const nodeByMesh = new Map<THREE.Object3D, ModelNode>();

    for (const n of model.nodes) {
      const pos = layout.positions.get(n.id);
      if (!pos) continue;
      const isLit = !filtering || Boolean(litNodes?.has(n.id));
      const isSelected = n.id === selectedId;
      const isRouteNode = Boolean(route && route.nodeIds.includes(n.id));
      const baseColor = new THREE.Color(isRouteNode ? "#fbbf24" : nodeColor(n.kind));

      const mat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: isSelected || isRouteNode ? 0.65 : isLit ? 0.28 : 0.05,
        roughness: 0.35,
        metalness: 0.15,
        transparent: true,
        opacity: isLit ? 0.98 : 0.16,
      });
      disposables.push(mat);

      const radius = (n.id === layout.trunkId ? 2.8 : 1.15) + Math.sqrt(Math.max(1, n.deg)) * 0.38;
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.position.set(pos.x, pos.y, pos.z);
      mesh.scale.setScalar(isSelected ? radius * 1.25 : radius);
      scene.add(mesh);
      pickables.push(mesh);
      nodeByMesh.set(mesh, n);

      if ((cycleIds.has(n.id) || (issueCounts.get(n.id) ?? 0) > 0) && isLit) {
        const ringColor = (issueCounts.get(n.id) ?? 0) > 0 ? 0xef4444 : 0xf59e0b;
        const haloMat = new THREE.MeshBasicMaterial({ color: ringColor, transparent: true, opacity: 0.85 });
        disposables.push(haloMat);
        const halo = new THREE.Mesh(torusGeo, haloMat);
        halo.position.set(pos.x, pos.y, pos.z);
        halo.scale.setScalar(radius);
        halo.rotation.x = Math.PI / 2;
        scene.add(halo);
      }
    }

    // 3. Curved 3D Bezier arcs between connected nodes
    for (const e of model.edges) {
      const a = layout.positions.get(e.from);
      const b = layout.positions.get(e.to);
      if (!a || !b) continue;
      const k = edgeKey(e.from, e.to);
      const isRoute = Boolean(route?.edgeKeys.has(k));
      const isLit = isRoute || Boolean(litEdges?.has(k));
      const mid = new THREE.Vector3(
        (a.x + b.x) * 0.35,
        (a.y + b.y) * 0.5 + 3.5,
        (a.z + b.z) * 0.35,
      );
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(a.x, a.y, a.z),
        mid,
        new THREE.Vector3(b.x, b.y, b.z),
      );
      const pts = curve.getPoints(18);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: isRoute ? 0xfbbf24 : isLit ? 0xd97757 : 0x9ca3af,
        transparent: true,
        opacity: isRoute ? 0.95 : isLit ? 0.72 : filtering ? 0.05 : 0.22,
      });
      disposables.push(geo, mat);
      scene.add(new THREE.Line(geo, mat));
    }

    // Camera orbit state
    let theta = 0.65;
    let phi = 1.12;
    let radius = Math.max(72, 46 + layout.maxLayer * 18);
    const target = new THREE.Vector3(0, 0, 0);
    if (selectedId) {
      const sp = layout.positions.get(selectedId);
      if (sp) target.set(sp.x * 0.35, sp.y * 0.35, sp.z * 0.35);
    }

    const updateCamera = () => {
      camera.position.set(
        target.x + radius * Math.sin(phi) * Math.sin(theta),
        target.y + radius * Math.cos(phi),
        target.z + radius * Math.sin(phi) * Math.cos(theta),
      );
      camera.lookAt(target);
    };
    updateCamera();

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let dragging = false;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (ev: MouseEvent) => {
      dragging = true;
      downX = ev.clientX;
      downY = ev.clientY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      renderer.domElement.style.cursor = "grabbing";
    };

    const onPointerMove = (ev: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (dragging) {
        const dx = ev.clientX - lastX;
        const dy = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        theta -= dx * 0.007;
        phi = Math.max(0.18, Math.min(Math.PI - 0.18, phi - dy * 0.007));
        updateCamera();
        return;
      }
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length > 0) {
        const node = nodeByMesh.get(hits[0].object);
        if (node) {
          renderer.domElement.style.cursor = "pointer";
          setHoveredLabel({
            text: node.title,
            kind: KIND_LABELS[node.kind] ?? node.kind,
            x: ev.clientX - rect.left,
            y: ev.clientY - rect.top,
          });
          return;
        }
      }
      renderer.domElement.style.cursor = "grab";
      setHoveredLabel(null);
    };

    const onPointerUp = (ev: MouseEvent) => {
      const moved = Math.hypot(ev.clientX - downX, ev.clientY - downY);
      dragging = false;
      renderer.domElement.style.cursor = "grab";
      if (moved < 6) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(pickables, false);
        if (hits.length > 0) {
          const node = nodeByMesh.get(hits[0].object);
          if (node) onSelect(buildDetailForNode(model, node));
        } else if (selectedId) {
          onSelect(null);
        }
      }
    };

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      radius = Math.max(24, Math.min(260, radius * (ev.deltaY > 0 ? 1.09 : 0.91)));
      updateCamera();
    };

    const resizeObs = new ResizeObserver(() => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObs.observe(host);

    renderer.domElement.addEventListener("mousedown", onPointerDown);
    window.addEventListener("mousemove", onPointerMove);
    window.addEventListener("mouseup", onPointerUp);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      if (!dragging && !selectedId && !reduceMotion) {
        theta += 0.0018;
        updateCamera();
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(raf);
      resizeObs.disconnect();
      renderer.domElement.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("mouseup", onPointerUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [model, selectedId, reachDirection, route, cycleIds, issueCounts, onSelect]);

  if (webglError) {
    return (
      <div className="grid size-full place-items-center text-[12px] text-content/55">
        3D Atlas requires WebGL ({webglError}). Switch to Star Map or Layered view.
      </div>
    );
  }

  return (
    <div ref={hostRef} className="relative size-full select-none">
      {hoveredLabel ? (
        <div
          className="pointer-events-none absolute z-10 max-w-[260px] truncate rounded-md border border-stroke bg-background-base/90 px-2.5 py-1 text-[11.5px] text-content shadow-lg backdrop-blur-md"
          style={{ left: hoveredLabel.x + 12, top: hoveredLabel.y - 10 }}
        >
          <span className="mr-1.5 text-[10px] font-semibold uppercase tracking-wider text-content/50">
            {hoveredLabel.kind}
          </span>
          {hoveredLabel.text}
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-stroke bg-background-base/75 px-2.5 py-1 text-[11px] text-content/55 backdrop-blur-md">
        Drag to orbit · Scroll to zoom · Click a node to inspect reach
      </div>
    </div>
  );
}
