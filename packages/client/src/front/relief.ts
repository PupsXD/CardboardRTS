import { Terrain } from "@cardboard/sim";
import type { Front } from "@cardboard/sim";

type Ctx = CanvasRenderingContext2D;
// Follow exposed cell edges once and round each corner. One paper cutout per
// connected feature, including lakes and holes, baked only once for a map.
function outline(w: number, inside: (x: number, y: number) => boolean) {
  const stride = w + 1,
    edges = new Map<number, number[]>();
  const edge = (a: number, b: number) => {
    if (!edges.has(a)) edges.set(a, []);
    edges.get(a)!.push(b);
  };
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      if (!inside(x, y)) continue;
      const a = y * stride + x;
      if (!inside(x, y - 1)) edge(a, a + 1);
      if (!inside(x + 1, y)) edge(a + 1, a + 1 + stride);
      if (!inside(x, y + 1)) edge(a + 1 + stride, a + stride);
      if (!inside(x - 1, y)) edge(a + stride, a);
    }
  const path = new Path2D();
  const xy = (p: number) => [(p % stride) * 24, Math.floor(p / stride) * 24];
  for (const start of edges.keys())
    while (edges.has(start)) {
      let point = start;
      const points: number[][] = [];
      do {
        points.push(xy(point));
        const list = edges.get(point)!;
        const next = list.pop()!;
        if (!list.length) edges.delete(point);
        point = next;
      } while (point !== start);
      const [ax, ay] = points[0],
        [bx, by] = points.at(-1)!;
      path.moveTo((ax + bx) / 2, (ay + by) / 2);
      points.forEach(([x, y], i) => {
        const [u, v] = points[(i + 1) % points.length];
        path.quadraticCurveTo(x, y, (x + u) / 2, (y + v) / 2);
      });
      path.closePath();
    }
  return path;
}
function layer(c: Ctx, p: Path2D, depth: number, top: string, side: string, rim: string) {
  c.save();
  c.lineJoin = "round";
  c.translate(2, depth + 3);
  c.fillStyle = "#54301840";
  c.fill(p, "evenodd");
  c.translate(-2, -3);
  c.fillStyle = side;
  c.strokeStyle = "#533e2a99";
  c.lineWidth = 2;
  c.stroke(p);
  for (let i = 0; i < depth; i++) {
    c.fill(p, "evenodd");
    c.translate(0, -1);
  }
  c.strokeStyle = side;
  c.lineWidth = 3;
  c.stroke(p);
  c.fillStyle = top;
  c.fill(p, "evenodd");
  c.strokeStyle = rim;
  c.lineWidth = 1.6;
  c.stroke(p);
  c.restore();
}
export function drawRelief(c: Ctx, world: Front, random: () => number) {
  const { terrain, tw } = world.board;
  const tile = (x: number, y: number) => (x < 0 || y < 0 || x >= tw || y >= tw ? -1 : terrain[y * tw + x]);
  const hill = (x: number, y: number) => tile(x, y) === Terrain.Hill || tile(x, y) === Terrain.Crest;
  const wood = outline(tw, (x, y) => tile(x, y) === Terrain.Rough);
  const fen = outline(tw, (x, y) => tile(x, y) === Terrain.Lowland);
  const low = outline(tw, hill);
  const high = outline(
    tw,
    (x, y) => hill(x, y) && hill(x - 1, y) && hill(x + 1, y) && hill(x, y + 1) && hill(x, y - 1),
  );
  layer(c, wood, 2, "#7b9955db", "#3f603c", "#b4c680");
  layer(c, fen, 2, "#6eafa4", "#436d63", "#d2e8bc");
  layer(c, low, 5, "#ce945d", "#864e32", "#f3c984");
  layer(c, high, 6, "#e3b875", "#965637", "#ffe19b");
  c.save();
  c.lineCap = "round";
  for (let y = 0; y < tw; y++)
    for (let x = 0; x < tw; x++) {
      const t = tile(x, y),
        u = x * 24 + 5 + random() * 14,
        v = y * 24 + 5 + random() * 14;
      if (t === Terrain.Lowland) {
        c.strokeStyle = "#caeacf";
        c.lineWidth = 1.4;
        c.beginPath();
        c.moveTo(u - 5, v);
        c.lineTo(u + 5, v);
        c.moveTo(u - 2, v + 4);
        c.lineTo(u + 4, v + 4);
        c.stroke();
        if (random() > 0.42) continue;
        c.strokeStyle = "#4a653b";
        c.beginPath();
        for (let i = -1; i <= 1; i++) {
          c.moveTo(u, v);
          c.lineTo(u + i * 4, v - 6 - random() * 6);
        }
        c.stroke();
      }
      if (t === Terrain.Hill && random() > 0.72) {
        c.strokeStyle = "#8a523a";
        c.lineWidth = 1.3;
        c.beginPath();
        c.moveTo(u - 6, v);
        c.lineTo(u, v - 8);
        c.lineTo(u + 6, v);
        c.stroke();
      }
    }
  c.restore();
}
// The objective is a stack of three nested ledges with a pale rocky crown.
// Keep its silhouette readable even with the UI hidden.
export function summit(c: Ctx, x: number, y: number, size: number, owner: string, seed: number) {
  c.save();
  c.translate(x, y);
  c.scale(size / 144, size / 144);
  c.lineJoin = "round";
  function shelf(r: number, cy: number, h: number, face: string, side: string) {
    const outline = new Path2D();
    const pts = Array.from({ length: 16 }, (_, i) => {
      const a = (2 * Math.PI * i) / 16,
        rad = r * (1 + 0.07 * Math.sin(seed + i * 6.9) + 0.04 * Math.sin(i * 2.7));
      return [Math.cos(a) * rad, cy + Math.sin(a) * rad * 0.73];
    });
    for (const [u, v] of pts) outline.lineTo(u, v);
    outline.closePath();
    layer(c, outline, h, face, side, "#fff1c3");
    for (const [u, v] of pts)
      if (v > cy) {
        c.strokeStyle = "#4d281975";
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(u, v + 1);
        c.lineTo(u - 1, v + h - 1);
        c.stroke();
      }
  }
  shelf(64, 5, 10, "#d69c5c", "#754430");
  shelf(49, -4, 12, "#e8bc78", "#8b5232");
  shelf(33, -14, 12, "#f1d899", "#9e6038");
  function poly(pts: number[][], color: string, stroke = true) {
    c.fillStyle = color;
    c.strokeStyle = "#604333";
    c.lineWidth = 1.5;
    c.beginPath();
    for (const [u, v] of pts) c.lineTo(u, v);
    c.closePath();
    c.fill();
    if (stroke) c.stroke();
  }
  poly(
    [
      [-31, -8],
      [-14, -36],
      [-6, -30],
      [3, -50],
      [14, -24],
      [20, -31],
      [32, -8],
      [13, -4],
      [-12, -5],
    ],
    "#836a56",
  );
  poly(
    [
      [-31, -8],
      [-14, -36],
      [-15, -19],
      [-6, -30],
      [3, -50],
      [-3, -19],
      [6, -8],
      [-15, -11],
    ],
    "#d9c8a9",
    false,
  );
  poly(
    [
      [-6, -30],
      [3, -50],
      [12, -29],
      [4, -34],
      [0, -30],
      [-1, -35],
    ],
    "#fff8df",
    false,
  );
  poly(
    [
      [8, -38],
      [8, -66],
      [10, -66],
      [10, -38],
    ],
    "#473a29",
  );
  poly(
    [
      [10, -65],
      [32, -60],
      [10, -53],
    ],
    owner,
  );
  c.restore();
}
