// Shared CPU rasterizer for the desktop preview and the FFmpeg input frames.
export type Vec = [number, number, number];
export interface Mesh {
  points: Vec[];
  faces: Vec[];
  colors: Vec[];
}
export function rotate(x: number, y: number, a: number): [number, number] {
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
}
export const W = 640,
  H = 480;
export function frame(mesh: Mesh, angle: number) {
  const pixels = new Uint8Array(W * H * 3);
  const depth = new Float32Array(W * H).fill(-Infinity);
  for (let y = 0; y < H; y++) {
    for (let i = y * W * 3; i < (y + 1) * W * 3; i += 3) {
      pixels[i] = 29 - (y * 12) / H;
      pixels[i + 1] = 37 - (y * 16) / H;
      pixels[i + 2] = 53 - (y * 21) / H;
    }
  }
  const center = [0, 1, 2].map((i) => {
    let min = Infinity,
      max = -Infinity;
    for (const p of mesh.points) {
      min = Math.min(min, p[i]);
      max = Math.max(max, p[i]);
    }
    return (min + max) / 2;
  });
  const positions = mesh.points.map(([x, y, z]) => {
    [z, x] = rotate(z - center[2], x - center[0], angle);
    [y, z] = rotate(y - center[1], z, 0.31);
    return [x, y, z] as Vec;
  });
  const scale = (H * 0.44) / positions.reduce((m, p) => Math.max(m, Math.hypot(...p)), 1e-6);
  for (const p of positions) {
    p[0] = W / 2 + p[0] * scale;
    p[1] = H / 2 - p[1] * scale;
    p[2] *= scale;
  }
  for (const [i, j, k] of mesh.faces) {
    const [a, b, c] = [positions[i], positions[j], positions[k]];
    const [u, v, w] = b.map((n, d) => n - a[d]),
      [s, t, r] = c.map((n, d) => n - a[d]);
    const nz = u * t - v * s;
    if (nz >= -1e-7) continue;
    const nx = v * r - w * t,
      ny = w * s - u * r;
    const light = 0.34 + 0.66 * Math.max(0, (nx * 0.45 + ny * 0.66 - nz * 0.59) / Math.hypot(nx, ny, nz));
    const rgb = mesh.colors[i].map((n) => Math.min(255, Math.round(n * light)));
    const left = Math.ceil(Math.min(a[0], b[0], c[0])),
      right = Math.max(a[0], b[0], c[0]);
    const top = Math.ceil(Math.min(a[1], b[1], c[1])),
      bottom = Math.max(a[1], b[1], c[1]);
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const dx = x - a[0],
          dy = y - a[1],
          l = (dx * t - dy * s) / nz,
          m = (dy * u - dx * v) / nz;
        if (l < 0 || m < 0 || l + m > 1) continue;
        const z = a[2] + l * w + m * r;
        const at = y * W + x;
        if (depth[at] >= z) continue;
        depth[at] = z;
        pixels[at * 3] = rgb[0];
        pixels[at * 3 + 1] = rgb[1];
        pixels[at * 3 + 2] = rgb[2];
      }
  }
  return pixels;
}

// This viewer only supports the bounded vertex-RGB subset produced by renderObj.
// Never resolve material libraries, external files or URLs from an OBJ.
export function parseModel(text: string): Mesh | undefined {
  const mesh: Mesh = { points: [], faces: [], colors: [] };
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [tag, ...cols] = line.split(' ');
    const values = cols.map(Number);
    if (values.some((x) => !Number.isFinite(x) || Math.abs(x) > 24000)) return;
    if (tag === 'v' && values.length === 6 && mesh.points.length < 12000) {
      mesh.points.push(values.slice(0, 3) as Vec);
      mesh.colors.push(values.slice(3).map((x) => x * 255) as Vec);
    } else if (tag === 'f' && values.length === 3 && mesh.faces.length < 24000) {
      if (values.some((x) => !Number.isInteger(x) || x < 1 || x > mesh.points.length)) return;
      mesh.faces.push(values.map((x) => x - 1) as Vec);
    } else return;
  }
  return mesh.faces.length ? mesh : undefined;
}
