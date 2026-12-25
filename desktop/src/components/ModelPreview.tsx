import { tr } from '../i18n/index.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { frame, H, W, parseModel } from '../../../src/core/mesh';

export function ModelPreview({ text }: { text: string }) {
  const mesh = useMemo(() => parseModel(text), [text]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [angle, setAngle] = useState(30);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!mesh || !ctx) return;
    const handle = requestAnimationFrame(() => {
      const rgb = frame(mesh, (angle * Math.PI) / 180);
      const image = ctx.createImageData(W, H);
      for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
        image.data[j] = rgb[i];
        image.data[j + 1] = rgb[i + 1];
        image.data[j + 2] = rgb[i + 2];
        image.data[j + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
    });
    return () => cancelAnimationFrame(handle);
  }, [mesh, angle]);
  if (!mesh) return <p className="text-err mt-2">{tr("无法预览模型，请检查文件。")}</p>;
  return (
    <div className="mx-auto mt-2 max-w-[420px]">
      <canvas ref={canvas} width={W} height={H} aria-label={tr("3D 模型预览")} className="rounded-lg w-full" />
      <label className="mt-2 flex items-center gap-2 text-ink-secondary">
        {tr("旋转模型")}
        <input
          className="min-w-0 flex-1"
          type="range"
          min="0"
          max="360"
          value={angle}
          onChange={(e) => setAngle(Number(e.target.value))}
        />
        <span className="tabular-nums text-right w-9">{angle}°</span>
      </label>
    </div>
  );
}
