// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Living 3D Expressive Avatar for Uma (Half-Human Bust ↔ 3D Fluid/Spiky Blob Orb).
 *
 * Adapted from Sumit's MIT-licensed Three.js GLSL shader avatar (`expressiveBlobShaders.ts`),
 * rendered with alpha transparency so Uma floats directly over Watchman's workspace,
 * minimized bar (`BarVoice.tsx`), and Spatial Air-HUD (`SpatialGestureHud.tsx`):
 *   - Silent / idle / minimized → smoothly morphs into compact living 3D Blob (`uMorph = 1.0`)
 *   - Active / listening / gesturing / speaking → rises & morphs into Expressive Half-Human
 *     (`uMorph = 0.0`) with glowing SDF eyes tracking the user's pointer or hand cursor live
 *   - Perched below an opened app corner window → compact Blob/Half-Blob (`uMorph = 0.85`)
 */

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { WorkState } from "./WorkBlob";
import {
  EXPRESSIVE_EMOTIONS,
  HEAD_VERTEX_SHADER,
  SHARED_BODY_FRAGMENT_SHADER,
  SPIKE_FRAGMENT_SHADER,
  SPIKE_VERTEX_SHADER,
  TORSO_VERTEX_SHADER,
  type ExpressiveEmotionId,
  type ExpressiveEmotionPreset,
} from "./expressiveBlobShaders";

export interface ExpressiveBlobAvatarProps {
  /** Watchman work/voice state driving automatic emotion & Half-Human↔Blob morph. */
  state?: WorkState;
  /** True while Uma is actively speaking audio. */
  speaking?: boolean;
  /** True while the mic is muted / silent idle. */
  muted?: boolean;
  /** Live 0..1 audio amplitude getter (sampled every frame for voice reactivity). */
  level?: () => number;
  /** Optional explicit emotion override (overrides automatic WorkState mapping). */
  emotion?: ExpressiveEmotionId;
  /** Optional explicit morph override: 0 = Half-Human with eyes/shoulders, 1 = 3D Blob Orb. */
  morph?: number;
  /** Optional gaze target in normalized [-1, 1] x [-1, 1] coordinates (e.g. MediaPipe fingertip). */
  lookAt?: { x: number; y: number } | null;
  /** Use lighter lattice density for compact minibar / corner-perch sizes. */
  compact?: boolean;
  /** Width & height in CSS pixels (or fills parent if omitted). */
  width?: number;
  height?: number;
  className?: string;
}

function clamp(x: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, x));
}

function smoothstepJS(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Maps Watchman's voice/work state into an expressive emotion + Half-Human(0)↔Blob(1) morph. */
export function resolveExpressiveMood(opts: {
  state: WorkState;
  speaking: boolean;
  muted: boolean;
  emotion?: ExpressiveEmotionId;
  morph?: number;
}): { emotionId: ExpressiveEmotionId; morphTarget: number } {
  let emotionId: ExpressiveEmotionId = "calm";
  let morphTarget = 1.0;

  if (opts.speaking) {
    emotionId = opts.state === "done" ? "delighted" : "warm";
    morphTarget = 0.0;
  } else if (opts.muted) {
    emotionId = "calm";
    morphTarget = 1.0;
  } else {
    switch (opts.state) {
      case "idle":
        // Idle & silent → calm breathing 3D Blob sitting quietly until called or gestured
        emotionId = "calm";
        morphTarget = 1.0;
        break;
      case "thinking":
        emotionId = "curious";
        morphTarget = 0.65;
        break;
      case "writing":
        emotionId = "curious";
        morphTarget = 0.25;
        break;
      case "running":
        emotionId = "listening";
        morphTarget = 0.0;
        break;
      case "blocked":
        emotionId = "startled";
        morphTarget = 0.0;
        break;
      case "done":
        emotionId = "delighted";
        morphTarget = 0.0;
        break;
    }
  }

  return {
    emotionId: opts.emotion ?? emotionId,
    morphTarget: typeof opts.morph === "number" ? clamp(opts.morph, 0, 1) : morphTarget,
  };
}

function findPreset(id: ExpressiveEmotionId): ExpressiveEmotionPreset {
  return EXPRESSIVE_EMOTIONS.find((e) => e.id === id) ?? EXPRESSIVE_EMOTIONS[0]!;
}

export function ExpressiveBlobAvatar({
  state = "idle",
  speaking = false,
  muted = false,
  level,
  emotion,
  morph,
  lookAt = null,
  compact = false,
  width,
  height,
  className = "",
}: ExpressiveBlobAvatarProps) {
  const mountRef = useRef<HTMLDivElement>(null);

  const liveRef = useRef({
    state,
    speaking,
    muted,
    level,
    emotion,
    morph,
    lookAt,
    jolt: 0,
    prevEmotion: emotion ?? "calm",
  });

  const resolved = resolveExpressiveMood({ state, speaking, muted, emotion, morph });
  if (resolved.emotionId === "startled" && liveRef.current.prevEmotion !== "startled") {
    liveRef.current.jolt = 1.0;
  }
  liveRef.current.prevEmotion = resolved.emotionId;
  liveRef.current.state = state;
  liveRef.current.speaking = speaking;
  liveRef.current.muted = muted;
  liveRef.current.level = level;
  liveRef.current.emotion = emotion;
  liveRef.current.morph = morph;
  liveRef.current.lookAt = lookAt;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const initialW = container.clientWidth || width || 180;
    const initialH = container.clientHeight || height || 180;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        premultipliedAlpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact ? 1.5 : 2));
    renderer.setSize(initialW, initialH);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.background = "transparent";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, Math.max(0.25, initialW / Math.max(1, initialH)), 0.1, 50);
    camera.position.set(0, 0.02, compact ? 4.55 : 4.95);

    const avatarGroup = new THREE.Group();
    avatarGroup.scale.setScalar(compact ? 1.08 : 1.02);
    scene.add(avatarGroup);

    const initMood = resolveExpressiveMood(liveRef.current);
    const startPreset = findPreset(initMood.emotionId);

    const headUniforms = {
      uTime: { value: 0 },
      uWaveTime: { value: 1.2 },
      uFlowTime: { value: 1.4 },
      uMorph: { value: initMood.morphTarget },
      uBodySpikes: { value: 0.78 },
      uSpikeGain: { value: startPreset.spikeGain },
      uSpikeDroop: { value: startPreset.spikeDroop },
      uCrownSpikes: { value: startPreset.crownSpikes },
      uJawSpikes: { value: startPreset.jawSpikes },
      uDeflatedSag: { value: startPreset.deflatedSag },
      uHeadScale: { value: new THREE.Vector2(startPreset.headScaleX, startPreset.headScaleY) },
      uHeadDrop: { value: startPreset.headDrop },
      uShoulderLift: { value: startPreset.shoulderLift },
      uHeadRot: { value: new THREE.Vector3(0.02, 0.12, -0.02) },
      uOrbRot: { value: new THREE.Vector3(0, 0, 0) },
      uBounceY: { value: 0 },
      uBloom: { value: startPreset.bloom },
      uIsTorso: { value: 0.0 },
      uColor1: { value: new THREE.Color(startPreset.colors[0]) },
      uColor2: { value: new THREE.Color(startPreset.colors[1]) },
      uColor3: { value: new THREE.Color(startPreset.colors[2]) },
      uColor4: { value: new THREE.Color(startPreset.colors[3]) },
      uEyeSize: { value: 1.05 },
      uBlink: { value: 0 },
      uEyeLook: { value: new THREE.Vector2(0.0, 0.0) },
      uLeftEyeA: {
        value: new THREE.Vector4(
          startPreset.leftEye.rx,
          startPreset.leftEye.ry,
          startPreset.leftEye.tilt,
          startPreset.leftEye.browCut,
        ),
      },
      uLeftEyeB: { value: new THREE.Vector2(startPreset.leftEye.smileCurve, startPreset.leftEye.yOff) },
      uRightEyeA: {
        value: new THREE.Vector4(
          startPreset.rightEye.rx,
          startPreset.rightEye.ry,
          startPreset.rightEye.tilt,
          startPreset.rightEye.browCut,
        ),
      },
      uRightEyeB: { value: new THREE.Vector2(startPreset.rightEye.smileCurve, startPreset.rightEye.yOff) },
    };

    const torsoUniforms = {
      ...headUniforms,
      uIsTorso: { value: 1.0 },
    };

    const headGeo = new THREE.PlaneGeometry(1, 1, compact ? 44 : 64, compact ? 44 : 64);
    const headMat = new THREE.ShaderMaterial({
      uniforms: headUniforms,
      vertexShader: HEAD_VERTEX_SHADER,
      fragmentShader: SHARED_BODY_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
    });
    const headMesh = new THREE.Mesh(headGeo, headMat);
    headMesh.frustumCulled = false;
    headMesh.renderOrder = 2;
    avatarGroup.add(headMesh);

    const torsoGeo = new THREE.PlaneGeometry(1, 1, compact ? 36 : 56, compact ? 32 : 48);
    const torsoMat = new THREE.ShaderMaterial({
      uniforms: torsoUniforms,
      vertexShader: TORSO_VERTEX_SHADER,
      fragmentShader: SHARED_BODY_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
    });
    const torsoMesh = new THREE.Mesh(torsoGeo, torsoMat);
    torsoMesh.frustumCulled = false;
    torsoMesh.renderOrder = 1;
    avatarGroup.add(torsoMesh);

    // Ordered instanced lattice needles (adaptive density for compact minibar vs full stage)
    const surfUvsArr: number[] = [];
    const partsArr: number[] = [];
    const seedsArr: number[] = [];

    const headRings = compact ? 30 : 46;
    const headColsBase = compact ? 52 : 76;
    for (let r = 1; r < headRings; r++) {
      const v = r / headRings;
      const phi = (1 - v) * Math.PI;
      const sinPhi = Math.sin(phi);
      const cols = Math.max(10, Math.round(headColsBase * sinPhi));
      const rowOffset = (r % 2) * 0.5;
      for (let c = 0; c < cols; c++) {
        const u = ((c + rowOffset) / cols) % 1;
        surfUvsArr.push(u, v);
        partsArr.push(0.0);
        seedsArr.push(((((r * 31 + c * 17) * 0.6180339) % 1) + 1) % 1);
      }
    }

    const torsoRings = compact ? 24 : 38;
    for (let r = 0; r < torsoRings; r++) {
      const v = 0.05 + (r / (torsoRings - 1)) * 0.85;
      const y = -1.72 + (0.28 - -1.72) * v;
      const shW = smoothstepJS(-0.22, -1.16, y);
      const cols = Math.round((compact ? 28 : 42) + shW * (compact ? 40 : 62));
      const rowOffset = (r % 2) * 0.5;
      for (let c = 0; c < cols; c++) {
        const u = ((c + rowOffset) / cols) % 1;
        surfUvsArr.push(u, v);
        partsArr.push(1.0);
        seedsArr.push(((((r * 23 + c * 41) * 0.6180339) % 1) + 1) % 1);
      }
    }

    const baseCone = new THREE.ConeGeometry(1, 1, 4, 1);
    baseCone.translate(0, 0.5, 0);

    const spikeGeo = new THREE.InstancedBufferGeometry();
    spikeGeo.index = baseCone.index;
    spikeGeo.attributes.position = baseCone.attributes.position;
    spikeGeo.instanceCount = partsArr.length;
    spikeGeo.setAttribute("aSurfUv", new THREE.InstancedBufferAttribute(new Float32Array(surfUvsArr), 2));
    spikeGeo.setAttribute("aPart", new THREE.InstancedBufferAttribute(new Float32Array(partsArr), 1));
    spikeGeo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(new Float32Array(seedsArr), 1));

    const spikeMat = new THREE.ShaderMaterial({
      uniforms: headUniforms,
      vertexShader: SPIKE_VERTEX_SHADER,
      fragmentShader: SPIKE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    });
    const spikeMesh = new THREE.Mesh(spikeGeo, spikeMat);
    spikeMesh.frustumCulled = false;
    spikeMesh.renderOrder = 3;
    avatarGroup.add(spikeMesh);

    const pointer = { x: 0.1, y: 0.04 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.x = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      pointer.y = clamp(-(((e.clientY - rect.top) / rect.height) * 2 - 1), -1, 1);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const w = container.clientWidth || width || 180;
            const h = container.clientHeight || height || 180;
            camera.aspect = Math.max(0.25, w / Math.max(1, h));
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
          })
        : null;
    resizeObserver?.observe(container);

    const clock = new THREE.Clock();
    const damp = THREE.MathUtils.damp;
    const targetC1 = new THREE.Color();
    const targetC2 = new THREE.Color();
    const targetC3 = new THREE.Color();
    const targetC4 = new THREE.Color();

    let currentWaveSpeed = startPreset.spikeSpeed;
    let nextBlinkTime = 2.8;
    let blinkProgress = -1;
    let orbSpinAngle = 0;
    let smoothAudio = 0;
    let rafId = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (document.hidden) return;

      const dt = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.elapsedTime;
      const cur = liveRef.current;
      const mood = resolveExpressiveMood(cur);
      const preset = findPreset(mood.emotionId);

      const rawAudio = cur.level ? clamp(cur.level(), 0, 1) : 0;
      smoothAudio = damp(smoothAudio, rawAudio, 12, dt);

      headUniforms.uTime.value = elapsed;
      headUniforms.uFlowTime.value += dt * (0.78 + smoothAudio * 1.15);
      currentWaveSpeed = damp(currentWaveSpeed, preset.spikeSpeed + smoothAudio * 0.65, 3.6, dt);
      headUniforms.uWaveTime.value += dt * currentWaveSpeed;

      const morph = damp(headUniforms.uMorph.value, mood.morphTarget, 4.6, dt);
      headUniforms.uMorph.value = morph;

      headUniforms.uBodySpikes.value = damp(headUniforms.uBodySpikes.value, 0.84 + smoothAudio * 0.42, 7.0, dt);
      headUniforms.uSpikeGain.value = damp(headUniforms.uSpikeGain.value, preset.spikeGain + smoothAudio * 0.38, 5.0, dt);
      headUniforms.uSpikeDroop.value = damp(headUniforms.uSpikeDroop.value, preset.spikeDroop, 4.5, dt);
      headUniforms.uCrownSpikes.value = damp(headUniforms.uCrownSpikes.value, preset.crownSpikes, 6.5, dt);
      headUniforms.uJawSpikes.value = damp(headUniforms.uJawSpikes.value, preset.jawSpikes, 5.5, dt);
      headUniforms.uDeflatedSag.value = damp(headUniforms.uDeflatedSag.value, preset.deflatedSag, 4.5, dt);
      headUniforms.uBloom.value = damp(headUniforms.uBloom.value, Math.max(0.18, preset.bloom) + smoothAudio * 0.16, 5.0, dt);

      const bounceWave = Math.sin(elapsed * preset.bounceFreq);
      const delightSquash = preset.id === "delighted" ? bounceWave * 0.03 : 0;
      headUniforms.uHeadScale.value.x = damp(
        headUniforms.uHeadScale.value.x,
        preset.headScaleX - delightSquash + smoothAudio * 0.05,
        6.5,
        dt,
      );
      headUniforms.uHeadScale.value.y = damp(
        headUniforms.uHeadScale.value.y,
        preset.headScaleY + delightSquash + cur.jolt * 0.06 + smoothAudio * 0.07,
        6.5,
        dt,
      );
      headUniforms.uHeadDrop.value = damp(headUniforms.uHeadDrop.value, preset.headDrop, 5.0, dt);
      headUniforms.uShoulderLift.value = damp(headUniforms.uShoulderLift.value, preset.shoulderLift, 5.0, dt);

      // Continuously breathe & orbit rich iridescent multi-colors on idle so all 4
      // shader stops vividly flow and shift (cyan -> violet -> emerald -> coral -> gold -> magenta).
      if (mood.emotionId === "calm") {
        const baseCycle = elapsed * 0.085;
        targetC1.setHSL((0.46 + baseCycle) % 1, 0.92, 0.58);
        targetC2.setHSL((0.76 + baseCycle * 1.18) % 1, 0.90, 0.62);
        targetC3.setHSL((0.95 + baseCycle * 0.86) % 1, 0.92, 0.60);
        targetC4.setHSL((0.14 + baseCycle * 1.32) % 1, 0.94, 0.58);
      } else {
        targetC1.set(preset.colors[0]);
        targetC2.set(preset.colors[1]);
        targetC3.set(preset.colors[2]);
        targetC4.set(preset.colors[3]);
        const drift = Math.sin(elapsed * 0.55) * 0.045;
        targetC1.offsetHSL(drift, 0.08, 0.02);
        targetC2.offsetHSL(-drift * 1.2, 0.08, 0.02);
        targetC3.offsetHSL(drift * 1.4, 0.08, 0.02);
        targetC4.offsetHSL(-drift * 0.9, 0.08, 0.02);
      }
      const cRate = 1 - Math.exp(-4.5 * dt);
      headUniforms.uColor1.value.lerp(targetC1, cRate);
      headUniforms.uColor2.value.lerp(targetC2, cRate);
      headUniforms.uColor3.value.lerp(targetC3, cRate);
      headUniforms.uColor4.value.lerp(targetC4, cRate);

      cur.jolt = damp(cur.jolt, 0, 7.0, dt);

      const px = cur.lookAt ? clamp(cur.lookAt.x, -1, 1) : pointer.x;
      const py = cur.lookAt ? clamp(cur.lookAt.y, -1, 1) : pointer.y;

      const hRot = headUniforms.uHeadRot.value;
      hRot.x = damp(hRot.x, -py * 0.26 + preset.headPitch - cur.jolt * 0.14, 6.0, dt);
      hRot.y = damp(hRot.y, px * 0.44 + Math.sin(elapsed * 0.65) * 0.025, 6.0, dt);
      hRot.z = damp(hRot.z, preset.headTilt - px * 0.05, 5.5, dt);

      orbSpinAngle += dt * (morph > 0.4 ? 1.15 + smoothAudio * 0.8 : 0.25);
      const oRot = headUniforms.uOrbRot.value;
      oRot.x = damp(oRot.x, -py * 0.28 + Math.sin(orbSpinAngle * 1.1) * 0.14, 5.0, dt);
      oRot.y = damp(oRot.y, px * 0.42 + Math.sin(orbSpinAngle * 0.85) * 0.24, 5.0, dt);
      oRot.z = damp(oRot.z, Math.cos(orbSpinAngle * 0.9) * 0.14 - px * 0.08, 5.0, dt);

      headUniforms.uBounceY.value = damp(
        headUniforms.uBounceY.value,
        bounceWave * preset.bounceAmp + cur.jolt * 0.12 + smoothAudio * 0.06,
        8.5,
        dt,
      );

      if (elapsed >= nextBlinkTime && blinkProgress < 0) {
        blinkProgress = 0;
        nextBlinkTime = elapsed + preset.blinkInterval * (0.72 + Math.random() * 0.56);
      }
      let blinkVal = 0;
      if (blinkProgress >= 0) {
        blinkProgress += dt / preset.blinkDuration;
        if (blinkProgress >= 1) {
          blinkProgress = -1;
          blinkVal = 0;
        } else {
          blinkVal = Math.sin(blinkProgress * Math.PI);
        }
      }
      headUniforms.uBlink.value = blinkVal;

      let lRx = preset.leftEye.rx;
      let lRy = preset.leftEye.ry;
      let lTilt = preset.leftEye.tilt;
      let lBrow = preset.leftEye.browCut;
      let lSmile = preset.leftEye.smileCurve;
      let lYOff = preset.leftEye.yOff;

      let rRx = preset.rightEye.rx;
      let rRy = preset.rightEye.ry;
      let rTilt = preset.rightEye.tilt;
      let rBrow = preset.rightEye.browCut;
      let rSmile = preset.rightEye.smileCurve;
      let rYOff = preset.rightEye.yOff;

      let lookX = px * 0.085;
      let lookY = py * 0.065;

      if (preset.eyeAnim === "warm" || cur.speaking) {
        const cozy = 0.5 + 0.5 * Math.sin(elapsed * 2.4);
        lSmile += cozy * 0.1 + smoothAudio * 0.14;
        rSmile += cozy * 0.1 + smoothAudio * 0.14;
      } else if (preset.eyeAnim === "listening") {
        const attentive = Math.sin(elapsed * 2.2) * 0.008;
        lRy += attentive;
        rRy += attentive;
        lookX += Math.sin(elapsed * 0.9) * 0.02;
      } else if (preset.eyeAnim === "curious") {
        const quiz = Math.sin(elapsed * 2.0);
        lRy += quiz * 0.012;
        rRy -= quiz * 0.008;
        rYOff += Math.sin(elapsed * 1.6) * 0.01;
      } else if (preset.eyeAnim === "delighted") {
        const joy = 0.5 + 0.5 * Math.sin(elapsed * 3.4);
        lSmile += joy * 0.12;
        rSmile += joy * 0.12;
        lYOff += joy * 0.014;
        rYOff += joy * 0.014;
      }

      headUniforms.uEyeLook.value.x = damp(headUniforms.uEyeLook.value.x, lookX, 8.0, dt);
      headUniforms.uEyeLook.value.y = damp(headUniforms.uEyeLook.value.y, lookY, 8.0, dt);

      const dampEye = (
        vecA: THREE.Vector4,
        vecB: THREE.Vector2,
        rx: number,
        ry: number,
        tilt: number,
        brow: number,
        smile: number,
        yOff: number,
      ) => {
        vecA.x = damp(vecA.x, rx, 9.0, dt);
        vecA.y = damp(vecA.y, ry, 9.0, dt);
        vecA.z = damp(vecA.z, tilt, 9.0, dt);
        vecA.w = damp(vecA.w, brow, 9.0, dt);
        vecB.x = damp(vecB.x, smile, 9.0, dt);
        vecB.y = damp(vecB.y, yOff, 9.0, dt);
      };
      dampEye(headUniforms.uLeftEyeA.value, headUniforms.uLeftEyeB.value, lRx, lRy, lTilt, lBrow, lSmile, lYOff);
      dampEye(headUniforms.uRightEyeA.value, headUniforms.uRightEyeB.value, rRx, rRy, rTilt, rBrow, rSmile, rYOff);

      renderer.render(scene, camera);
    };

    renderer.render(scene, camera);
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      resizeObserver?.disconnect();
      headGeo.dispose();
      headMat.dispose();
      torsoGeo.dispose();
      torsoMat.dispose();
      baseCone.dispose();
      spikeGeo.dispose();
      spikeMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [compact, height, width]);

  return (
    <div
      ref={mountRef}
      data-expressive-uma-blob=""
      className={`pointer-events-none select-none ${className}`}
      style={{
        width: width ? `${width}px` : "100%",
        height: height ? `${height}px` : "100%",
      }}
    />
  );
}

export default ExpressiveBlobAvatar;
