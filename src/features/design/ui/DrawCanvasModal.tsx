// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { PenLine, Square, Trash2, Undo2 } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";

const SWATCHES = ["#18181b", "#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ffffff"] as const;
const BRUSH_SIZES = [
  { label: "S", px: 3 },
  { label: "M", px: 7 },
  { label: "L", px: 14 },
] as const;

type Tool = "pen" | "eraser";
type TargetSlot = "sketch_ref" | "first_frame" | "mask_image";

const TARGET_TABS: readonly { id: TargetSlot; label: string }[] = [
  { id: "sketch_ref", label: "Composition Sketch" },
  { id: "first_frame", label: "First Frame Guide" },
  { id: "mask_image", label: "Inpaint Mask" },
];

function canvasPoint(canvas: HTMLCanvasElement, e: PointerEvent<HTMLCanvasElement>) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
  return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
}

function useCanvasPainter(defaultSlot: TargetSlot) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPt = useRef({ x: 0, y: 0 });
  const [slot, setSlot] = useState<TargetSlot>(defaultSlot);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#18181b");
  const [brushPx, setBrushPx] = useState<number>(3);
  const [history, setHistory] = useState<ImageData[]>([]);
  const bg = slot === "mask_image" ? "#000000" : "#ffffff";

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    canvas.width = 640;
    canvas.height = 400;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (slot === "mask_image") setColor("#ffffff");
  }, [slot, bg]);

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    setHistory((prev) => [...prev.slice(-19), snap]);
    drawingRef.current = true;
    lastPt.current = canvasPoint(canvas, e);
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!drawingRef.current || !canvas || !ctx) return;
    const pt = canvasPoint(canvas, e);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = tool === "eraser" ? brushPx * 2.5 : brushPx;
    ctx.strokeStyle = tool === "eraser" ? bg : color;
    ctx.beginPath();
    ctx.moveTo(lastPt.current.x, lastPt.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPt.current = pt;
  };

  const onPointerUp = () => {
    drawingRef.current = false;
  };

  const handleUndo = () => {
    const ctx = canvasRef.current?.getContext?.("2d");
    const prev = history[history.length - 1];
    if (!ctx || !prev) return;
    ctx.putImageData(prev, 0, 0);
    setHistory((list) => list.slice(0, -1));
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    setHistory([]);
  };

  return {
    canvasRef,
    slot,
    setSlot,
    tool,
    setTool,
    color,
    setColor,
    brushPx,
    setBrushPx,
    canUndo: history.length > 0,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    handleUndo,
    handleClear,
  };
}

function CanvasBrushToolbar({
  tool,
  setTool,
  color,
  setColor,
  brushPx,
  setBrushPx,
}: {
  tool: Tool;
  setTool: (next: Tool) => void;
  color: string;
  setColor: (next: string) => void;
  brushPx: number;
  setBrushPx: (next: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-pressed={tool === "pen"}
        onClick={() => setTool("pen")}
        title="Brush"
        className={`flex h-7.5 items-center gap-1 rounded-md border px-2 text-[11.5px] ${
          tool === "pen" ? "border-accent bg-selection text-content" : "border-content/10 text-content/70 hover:bg-content/5"
        }`}
      >
        <PenLine className="size-3.5" />
        <span>Brush</span>
      </button>
      <button
        type="button"
        aria-pressed={tool === "eraser"}
        onClick={() => setTool("eraser")}
        title="Eraser"
        className={`flex h-7.5 items-center gap-1 rounded-md border px-2 text-[11.5px] ${
          tool === "eraser" ? "border-accent bg-selection text-content" : "border-content/10 text-content/70 hover:bg-content/5"
        }`}
      >
        <Square className="size-3" />
        <span>Eraser</span>
      </button>
      <div className="mx-0.5 flex items-center gap-1 rounded-md border border-content/10 p-0.5">
        {BRUSH_SIZES.map((b) => (
          <button
            key={b.label}
            type="button"
            onClick={() => setBrushPx(b.px)}
            className={`size-6 rounded text-[11px] font-semibold ${
              brushPx === b.px ? "bg-selection text-content" : "text-content/55 hover:text-content"
            }`}
          >
            {b.label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1">
        {SWATCHES.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={`Color ${swatch}`}
            onClick={() => {
              setTool("pen");
              setColor(swatch);
            }}
            style={{ backgroundColor: swatch }}
            className={`size-5 rounded-full border ${
              color === swatch && tool === "pen" ? "scale-110 border-accent ring-1 ring-accent" : "border-content/25"
            }`}
          />
        ))}
        <label className="relative grid size-6 cursor-pointer place-items-center rounded-full border border-content/20 text-[10px] text-content/60" title="Custom color">
          <span>+</span>
          <input
            type="color"
            value={color}
            onChange={(e) => {
              setTool("pen");
              setColor(e.target.value);
            }}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      </div>
    </div>
  );
}

export function DrawCanvasModal({
  defaultSlot = "sketch_ref",
  onAttach,
  onClose,
}: {
  defaultSlot?: TargetSlot;
  onAttach: (payload: { slot: TargetSlot; label: string; dataUrl: string }) => void;
  onClose: () => void;
}) {
  const painter = useCanvasPainter(defaultSlot);

  const handleAttach = () => {
    const dataUrl = painter.canvasRef.current?.toDataURL?.("image/png") ?? "data:image/png;base64,";
    const tab = TARGET_TABS.find((t) => t.id === painter.slot) ?? TARGET_TABS[0]!;
    onAttach({ slot: painter.slot, label: tab.label, dataUrl });
    onClose();
  };

  return (
    <Modal title="Sketch & Mask Canvas" description="Draw composition guides or an inpaint mask" size="md" fitViewport onClose={onClose}>
      <div className="space-y-3 px-4 pb-4 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-content/10 bg-content/3 p-0.5">
            {TARGET_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => painter.setSlot(tab.id)}
                className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-[background-color,color] duration-150 ease-out ${
                  painter.slot === tab.id ? "bg-selection text-content" : "text-content/60 hover:text-content"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-hidden rounded-xl border border-content/15 bg-white">
          <canvas
            ref={painter.canvasRef}
            data-testid="studio-draw-canvas"
            onPointerDown={painter.onPointerDown}
            onPointerMove={painter.onPointerMove}
            onPointerUp={painter.onPointerUp}
            onPointerCancel={painter.onPointerUp}
            className="block aspect-[16/10] w-full cursor-crosshair touch-none"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CanvasBrushToolbar
            tool={painter.tool}
            setTool={painter.setTool}
            color={painter.color}
            setColor={painter.setColor}
            brushPx={painter.brushPx}
            setBrushPx={painter.setBrushPx}
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={painter.handleUndo}
              disabled={!painter.canUndo}
              aria-label="Undo stroke"
              className="grid size-7.5 place-items-center rounded-md border border-content/10 text-content/70 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              <Undo2 className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={painter.handleClear}
              aria-label="Clear canvas"
              className="grid size-7.5 place-items-center rounded-md border border-content/10 text-content/70 hover:bg-content/5 hover:text-content"
            >
              <Trash2 className="size-3.5" />
            </button>
            <button type="button" onClick={handleAttach} className="btn btn-primary btn-sm active:scale-[0.97]">
              Attach Sketch
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
