"use client";

import * as React from "react";
import { ASCII_FIELD, readAsciiPalette } from "./ascii-field";

/** Low contrast code current behind the web workspace; desktop draws it in its native shell. */
export function AsciiBackdrop() {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: true });
    if (!canvas || !context) return;

    let width = 0;
    let height = 0;
    let frame = 0;
    let lastDraw = -Infinity;
    const { cellWidth, cellHeight, glyphs, font } = ASCII_FIELD;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const root = document.documentElement;
    const isQuiet = () => root.dataset.asciiScene === "quiet";
    let palette = readAsciiPalette(root, isQuiet() ? "quiet" : "workspace");

    const resize = () => {
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    };
    const draw = (now: number) => {
      const still = motion.matches || isQuiet();
      frame = still ? 0 : requestAnimationFrame(draw);
      if (now - lastDraw < 48) return;
      lastDraw = now;
      context.clearRect(0, 0, width, height);
      context.font = font;
      context.textBaseline = "middle";
      const phase = still ? 0 : now * 0.000075;
      const columns = Math.ceil(width / cellWidth);
      const rows = Math.ceil(height / cellHeight);

      for (let row = 0; row < rows; row += 1) {
        const y = row * cellHeight;
        for (let column = 0; column < columns; column += 1) {
          const x = column * cellWidth;
          const nx = x / Math.max(width, 1);
          const ny = y / Math.max(height, 1);
          const current = ny - (0.48 + 0.21 * Math.sin(nx * 6.1 + phase) + 0.09 * Math.sin(nx * 12.7 - phase * 1.4));
          const river = Math.exp(-Math.pow(current / 0.24, 2));
          const curlX = (nx - (0.68 + Math.sin(phase * 0.55) * 0.08)) / 0.42;
          const curlY = (ny - 0.58) / 0.6;
          const radius = Math.hypot(curlX, curlY);
          const angle = Math.atan2(curlY, curlX);
          const eddy = (0.5 + 0.5 * Math.sin(radius * 27 - angle * 2.2 + phase * 3.4)) * Math.exp(-radius * 1.25);
          const motion = 0.5 + 0.5 * Math.sin(x * 0.009 + y * 0.006 + phase * 7 + Math.sin(y * 0.008 - phase));
          const density = river * (0.62 + motion * 0.22) + eddy * 0.36;
          if (density < 0.25) continue;
          const index = Math.min(glyphs.length - 1, Math.floor((density * 10 + motion * 5 + (column * 7 + row * 11) % 13) % glyphs.length));
          const alpha = palette.alpha * Math.min(1, 0.16 + density * 0.84);
          context.fillStyle = `rgb(${palette.rgb} / ${alpha})`;
          context.fillText(glyphs[index], x, y);
        }
      }
    };

    const refresh = () => {
      cancelAnimationFrame(frame);
      lastDraw = -Infinity;
      frame = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(() => { resize(); refresh(); });
    observer.observe(root);
    const paletteObserver = new MutationObserver(() => {
      palette = readAsciiPalette(root, isQuiet() ? "quiet" : "workspace");
      refresh();
    });
    paletteObserver.observe(root, { attributes: true, attributeFilter: ["data-skin", "data-theme", "data-ascii-scene"] });
    motion.addEventListener("change", refresh);
    resize();
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      paletteObserver.disconnect();
      motion.removeEventListener("change", refresh);
    };
  }, []);

  return <canvas ref={canvasRef} className="ascii-backdrop" aria-hidden="true" />;
}
