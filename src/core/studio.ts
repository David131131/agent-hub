import { frame, rotate, W, H, type Mesh, type Vec } from './mesh.js';
import { z } from 'zod';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { runCommand } from './exec.js';

// Only render bounded, declarative descriptions. Never run scripts returned by a model.
const number = { type: 'number' };
const vector = { type: 'array', items: number };
function listSchema(name: string, fields: Record<string, unknown>) {
  return {
    type: 'object',
    additionalProperties: false,
    required: [name],
    properties: {
      [name]: {
        type: 'array',
        items: { type: 'object', additionalProperties: false, properties: fields, required: Object.keys(fields) },
      },
    },
  };
}
export const sceneSchema = listSchema('parts', {
  shape: { type: 'string', enum: ['box', 'sphere', 'cylinder', 'cone'] },
  center: vector,
  size: vector,
  rotation: vector,
  color: { type: 'string' },
});
export const scoreSchema = listSchema('notes', {
  pitch: number,
  start: number,
  duration: number,
  velocity: number,
  voice: { type: 'string', enum: ['keys', 'bass', 'bell', 'pad'] },
});
export const sceneTask =
  '设计一个色彩和比例协调的立体低多边形模型，只返回 JSON。parts 为 1 到 80 个几何体。每项 shape 为 box、sphere、cylinder 或 cone，center 是 [x,y,z]（Y 向上，Z 朝向观众，中心坐标在 -100 到 100 之间），size 是正的完整宽高深 [w,h,d]（最大 100），rotation 是绕 X Y Z 的角度数组，圆柱和圆锥默认沿 Y 轴，color 是 #RRGGBB。分层搭建主体、结构和小细节，避免悬空穿插。';
export const scoreTask =
  '创作有旋律与和声的多声部器乐片段，只返回 JSON。notes 最多 320 个音符，每个音符 pitch 是 21 到 108 的整数 MIDI 音高，start 是 0 到 59 之间的开始秒数，duration 在 0.04 到 8 秒之间，velocity 是 0.05 到 1 之间的力度，voice 选 keys、bass、pad 或 bell。默认时长 12 至 24 秒，最多 60 秒，注意乐句、节奏、和弦与收尾。';
const note = z.object({
  pitch: z.number().int().min(21).max(108),
  start: z.number().min(0).max(59),
  duration: z.number().min(0.04).max(8),
  velocity: z.number().min(0.05).max(1),
  voice: z.enum(['keys', 'bass', 'bell', 'pad']),
});
export function renderScore(raw: unknown) {
  const parsed = z.object({ notes: z.array(note).min(1).max(320) }).safeParse(raw);
  if (!parsed.success) throw new Error('Agent 返回的乐谱无效，请简化要求后重试。');
  const { notes } = parsed.data;
  const rate = 44100;
  const samples = new Float32Array(
    Math.ceil(Math.min(60, Math.max(...notes.map((n) => n.start + n.duration)) + 0.12) * rate),
  );
  for (const n of notes) {
    const start = Math.floor(n.start * rate);
    const len = Math.min(samples.length - start, Math.floor(rate * (n.duration + 0.12)));
    const freq = 2 * Math.PI * 440 * 2 ** ((n.pitch - 69) / 12);
    for (let i = 0; i < len; i++) {
      const t = i / rate,
        p = t * freq;
      const env = Math.min(1, t / (n.voice === 'pad' ? 0.12 : 0.008), (len - i) / (0.12 * rate)) * n.velocity;
      const wave =
        n.voice === 'keys'
          ? (Math.sin(p) + 0.28 * Math.sin(2 * p) + 0.09 * Math.sin(3 * p)) * Math.exp(-2.2 * t)
          : n.voice === 'bass'
            ? 0.8 * Math.sin(p) + 0.22 * Math.sin(2 * p)
            : n.voice === 'bell'
              ? (Math.sin(p) + 0.42 * Math.sin(2.755 * p)) * Math.exp(-3 * t)
              : 0.4 * (Math.sin(p) + Math.sin(p * 1.004) + 0.2 * Math.sin(2 * p));
      samples[start + i] += env * wave;
    }
  }
  let peak = 0.01;
  for (const n of samples) peak = Math.max(peak, Math.abs(n));
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(b.length - 44, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.round((s * 30000) / peak), 44 + 2 * i));
  return b;
}

const triple = (n: z.ZodNumber) => z.tuple([n, n, n]);
const shape = z.object({
  shape: z.enum(['box', 'sphere', 'cylinder', 'cone']),
  center: triple(z.number().min(-100).max(100)),
  size: triple(z.number().positive().max(100)),
  rotation: triple(z.number().min(-3600).max(3600)),
  color: z.string().regex(/^#[\da-f]{6}$/i),
});
export function makeMesh(raw: unknown): Mesh {
  const parsed = z.object({ parts: z.array(shape).min(1).max(80) }).safeParse(raw);
  if (!parsed.success) throw new Error('Agent 返回的几何参数无效，请简化模型后重试。');
  const points: Vec[] = [],
    faces: Vec[] = [],
    colors: Vec[] = [];
  for (const p of parsed.data.parts) {
    const rgb = [1, 3, 5].map((i) => parseInt(p.color.slice(i, i + 2), 16)) as Vec;
    const [rx, ry, rz] = p.rotation.map((a) => (a * Math.PI) / 180);
    function vertex(x: number, y: number, z: number) {
      x *= p.size[0] / 2;
      y *= p.size[1] / 2;
      z *= p.size[2] / 2;
      [y, z] = rotate(y, z, rx);
      [z, x] = rotate(z, x, ry);
      [x, y] = rotate(x, y, rz);
      colors.push(rgb);
      return points.push([x + p.center[0], y + p.center[1], z + p.center[2]]) - 1;
    }
    const count = p.shape === 'box' ? 4 : 16;
    const levels = p.shape === 'sphere' ? 10 : 1;
    const bottom = vertex(0, -1, 0),
      top = vertex(0, 1, 0);
    let prev: number[] = [];
    for (let j = 0; j <= levels; j++) {
      const angle = Math.PI * (j / levels - 0.5);
      const y = p.shape === 'sphere' ? Math.sin(angle) : j * 2 - 1;
      const r =
        p.shape === 'sphere' ? Math.cos(angle) : p.shape === 'cone' ? 1 - j : p.shape === 'box' ? Math.SQRT2 : 1;
      const ring = Array.from({ length: count }, (_, k) => {
        const a = ((k + (p.shape === 'box' ? 0.5 : 0)) * Math.PI * 2) / count;
        return r < 1e-8 ? (j === 0 ? bottom : top) : vertex(Math.cos(a) * r, y, Math.sin(a) * r);
      });
      for (let k = 0; k < count; k++) {
        const next = (k + 1) % count;
        if (j === 0 && ring[k] !== bottom) faces.push([bottom, ring[k], ring[next]]);
        if (j === levels && ring[k] !== top) faces.push([top, ring[next], ring[k]]);
        if (j > 0) {
          if (prev[k] !== prev[next]) faces.push([prev[k], ring[k], prev[next]]);
          if (ring[k] !== ring[next]) faces.push([prev[next], ring[k], ring[next]]);
        }
      }
      prev = ring;
    }
  }
  return { points, colors, faces };
}
export function renderObj(mesh: Mesh) {
  return Buffer.from(
    [
      '# Agent Hub - Y up, vertex RGB',
      ...mesh.points.map(
        (v, i) => 'v ' + [...v, ...mesh.colors[i].map((c) => c / 255)].map((n) => n.toFixed(6)).join(' '),
      ),
      ...mesh.faces.map((f) => 'f ' + f.map((i) => i + 1).join(' ')),
      '',
    ].join('\n'),
  );
}

export async function renderAnimation(mesh: Mesh, dir: string, signal?: AbortSignal) {
  const input = join(dir, 'frames.rgb'),
    output = join(dir, 'turntable.mp4');
  for (let i = 0; i < 144; i++) {
    signal?.throwIfAborted();
    await writeFile(input, frame(mesh, (i * Math.PI) / 72), { flag: i === 0 ? 'wx' : 'a' });
  }
  const r = await runCommand(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgb24',
      '-video_size',
      `${W}x${H}`,
      '-framerate',
      '24',
      '-i',
      input,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ],
    { cwd: dir, signal, timeoutMs: 60000 },
  );
  signal?.throwIfAborted();
  if (r.exitCode !== 0) throw new Error('动画编码失败，请安装支持 libx264 的 FFmpeg。');
  return readFile(output);
}
