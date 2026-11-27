import Phaser from "phaser";
import { Terrain, TERRAIN_CELL } from "@cardboard/sim";
import type { BuildingKind, MatchState, MatchView, ResourceKind, SideId, UnitRole } from "@cardboard/sim";
import { PEN_CSS, toPx } from "../world";

const GROUND = "#e2d2ab";
const palette: Record<number, [string, string, string]> = {
  [Terrain.Water]: ["#77b2ba", "#3a6b75", "#cde7e1"],
  [Terrain.Hill]: ["#cca67b", "#9b6f47", "#f2d6a6"],
  [Terrain.Crest]: ["#e3c295", "#9b6f47", "#fae2b9"],
  [Terrain.Lowland]: ["#a7b187", "#738366", "#d8dbaf"],
  [Terrain.Rough]: ["#bfa982", "#977f5c", "#e2cfa2"],
  [Terrain.Blocked]: ["#a99f8c", "#746858", "#d6c6a8"],
};

const MINIMAP_TERRAIN: Record<number, string> = {
  [Terrain.Plain]: "#d9c79c",
  [Terrain.Water]: "#5c9aa5",
  [Terrain.Hill]: "#be9364",
  [Terrain.Crest]: "#d8b382",
  [Terrain.Lowland]: "#99a578",
  [Terrain.Rough]: "#b59d74",
  [Terrain.Blocked]: "#998f7c",
  [Terrain.Road]: "#b6803d",
};

/** Бесшовная текстура тёмного орехового штабного стола, на котором лежит картонная доска. */
export function makeDeskTexture(scene: Phaser.Scene, key = "war-desk"): void {
  const size = 512;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;

  ctx.fillStyle = "#31241a";
  ctx.fillRect(0, 0, size, size);

  // Широкие горизонтальные доски дуба с лёгким различием тона и пазами.
  const plankH = 128;
  const plankTones = ["#34261c", "#2d2118", "#37281d", "#2f2219"];
  for (let p = 0; p < 4; p++) {
    const y0 = p * plankH;
    ctx.fillStyle = plankTones[p]!;
    ctx.fillRect(0, y0, size, plankH);

    // Волокна дерева
    for (let i = 0; i < 36; i++) {
      const y = y0 + 2 + ((i * 37 + p * 19) % (plankH - 4));
      ctx.strokeStyle = i % 3 === 0 ? "rgba(255, 224, 178, 0.032)" : "rgba(12, 7, 3, 0.09)";
      ctx.lineWidth = 1 + (i % 2);
      ctx.beginPath();
      ctx.moveTo(0, y);
      const amp = 1.6 + (i % 3) * 0.7;
      for (let x = 0; x <= size; x += 32) {
        ctx.lineTo(x, y + Math.sin((x / size) * Math.PI * 2 + i * 0.9) * amp);
      }
      ctx.stroke();
    }

    // Паз между досками
    ctx.fillStyle = "rgba(10, 6, 3, 0.42)";
    ctx.fillRect(0, y0, size, 2);
    ctx.fillStyle = "rgba(255, 219, 168, 0.05)";
    ctx.fillRect(0, y0 + 2, size, 1);
  }

  // Тончайшее древесное зерно
  for (let y = 0; y < size; y += 6) {
    for (let x = 0; x < size; x += 8) {
      const n = (Math.imul(x + 17, 73856093) ^ Math.imul(y + 31, 19349663)) >>> 0;
      ctx.fillStyle = n & 1 ? "rgba(0, 0, 0, 0.065)" : "rgba(255, 225, 180, 0.025)";
      ctx.fillRect(x + (n % 5), y + ((n >>> 7) % 4), 2 + (n % 3), 1);
    }
  }

  if (scene.textures.exists(key)) scene.textures.remove(key);
  scene.textures.addCanvas(key, c);
}

/** Живая тактическая мини-карта в нижнем левом углу HUD (кликабельная). */
export function paintMinimap(
  canvas: HTMLCanvasElement,
  map: MatchState,
  view: MatchView,
  active: SideId,
  visionCircles: readonly { x: number; y: number; r: number }[],
  camRect: { x: number; y: number; w: number; h: number },
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);

  const sx = cw / map.w;
  const sy = ch / map.h;
  const data = map.relief ?? map.terrain;
  const tw = map.tw;
  const th = map.th;
  const cellW = cw / tw;
  const cellH = ch / th;

  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const k = data[y * tw + x] ?? Terrain.Plain;
      ctx.fillStyle = MINIMAP_TERRAIN[k] ?? MINIMAP_TERRAIN[Terrain.Plain]!;
      ctx.fillRect(Math.floor(x * cellW), Math.floor(y * cellH), Math.ceil(cellW) + 1, Math.ceil(cellH) + 1);
    }
  }

  // Построенные дороги
  ctx.fillStyle = "#b87c35";
  for (const [rx, ry] of view.roads) {
    ctx.fillRect(Math.floor(rx * cellW), Math.floor(ry * cellH), Math.max(2, Math.ceil(cellW)), Math.max(2, Math.ceil(cellH)));
  }

  // Лёгкий туман войны за пределами обзора
  ctx.save();
  ctx.fillStyle = "rgba(30, 26, 20, 0.42)";
  ctx.beginPath();
  ctx.rect(0, 0, cw, ch);
  for (const c of visionCircles) {
    const cx = c.x * sx;
    const cy = c.y * sy;
    const cr = c.r * Math.min(sx, sy);
    ctx.moveTo(cx + cr, cy);
    ctx.arc(cx, cy, cr, 0, Math.PI * 2, true);
  }
  ctx.fill("evenodd");
  ctx.restore();

  // Месторождения
  for (const p of view.points) {
    const px = p.x * sx;
    const py = p.y * sy;
    ctx.fillStyle = p.resource === "fuel" ? "#267b8c" : "#d89830";
    ctx.beginPath();
    ctx.arc(px, py, 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = p.owner === -1 ? "#241c14" : (PEN_CSS[p.owner] ?? "#fff");
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  // Здания
  for (const b of view.buildings) {
    ctx.fillStyle = PEN_CSS[b.owner] ?? "#fff";
    ctx.fillRect(b.x * sx - 2.5, b.y * sy - 2.5, 5, 5);
    ctx.strokeStyle = "#1c150e";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(b.x * sx - 2.5, b.y * sy - 2.5, 5, 5);
  }

  // Юниты и штабы
  for (const u of view.units) {
    const ux = u.x * sx;
    const uy = u.y * sy;
    const color = PEN_CSS[u.owner] ?? "#fff";
    if (u.role === "hq") {
      ctx.fillStyle = color;
      ctx.fillRect(ux - 4, uy - 4, 8, 8);
      ctx.strokeStyle = u.owner === active ? "#fff6dc" : "#1c150e";
      ctx.lineWidth = 1.4;
      ctx.strokeRect(ux - 4, uy - 4, 8, 8);
    } else {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(ux, uy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Рамка текущего вида камеры
  const rx = Math.max(1, Math.min(cw - 4, camRect.x * sx));
  const ry = Math.max(1, Math.min(ch - 4, camRect.y * sy));
  const rw = Math.max(8, Math.min(cw - rx - 1, camRect.w * sx));
  const rh = Math.max(6, Math.min(ch - ry - 1, camRect.h * sy));
  ctx.strokeStyle = "rgba(20, 14, 8, 0.7)";
  ctx.lineWidth = 2.6;
  ctx.strokeRect(rx, ry, rw, rh);
  ctx.strokeStyle = "#fff4d2";
  ctx.lineWidth = 1.3;
  ctx.strokeRect(rx, ry, rw, rh);
}

/** Карта печатается один раз как настольный картонный лист. Кромки проходят по физическим ячейкам. */
export function paintBoard(ctx: CanvasRenderingContext2D, map: MatchState): void {
  const data = map.relief ?? map.terrain;
  const cell = toPx(TERRAIN_CELL);
  const width = toPx(map.w);
  const height = toPx(map.h);

  // Базовая бумага со слабым тёплым виньетированием к краям стола.
  const grad = ctx.createRadialGradient(width * 0.5, height * 0.5, Math.min(width, height) * 0.12, width * 0.5, height * 0.5, Math.max(width, height) * 0.72);
  grad.addColorStop(0, "#e9dab6");
  grad.addColorStop(1, GROUND);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Едва заметная картографическая сетка (шаг в 2 ячейки) — помогает оценивать дистанции и масштаб.
  ctx.strokeStyle = "rgba(104, 80, 44, 0.065)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = cell * 2; gx < width; gx += cell * 2) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
  }
  for (let gy = cell * 2; gy < height; gy += cell * 2) {
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
  }
  ctx.stroke();

  const tile = (x: number, y: number) => (x < 0 || x >= map.tw || y < 0 || y >= map.th ? Terrain.Plain : data[y * map.tw + x]);

  // Падающая тень под приподнятыми картонными слоями (холмы и гребни) для тактильного объёма.
  ctx.fillStyle = "rgba(68, 49, 25, 0.16)";
  for (let y = 0; y < map.th; y++) {
    for (let x = 0; x < map.tw; x++) {
      const k = tile(x, y);
      if (k !== Terrain.Hill && k !== Terrain.Crest) continue;
      if (tile(x, y + 1) !== k) ctx.fillRect(x * cell + 3, (y + 1) * cell, cell, 4);
      if (tile(x + 1, y) !== k) ctx.fillRect((x + 1) * cell, y * cell + 3, 4, cell);
    }
  }

  for (let y = 0; y < map.th; y++) {
    for (let x = 0; x < map.tw; x++) {
      const colors = palette[tile(x, y) ?? Terrain.Plain];
      if (!colors) continue;
      ctx.fillStyle = colors[0];
      ctx.fillRect(x * cell, y * cell, cell, cell);
      // Лёгкая прибрежная кромка внутри береговых клеток воды.
      if (tile(x, y) === Terrain.Water) {
        const coastal =
          tile(x - 1, y) !== Terrain.Water ||
          tile(x + 1, y) !== Terrain.Water ||
          tile(x, y - 1) !== Terrain.Water ||
          tile(x, y + 1) !== Terrain.Water;
        if (coastal) {
          ctx.fillStyle = "rgba(219, 241, 236, 0.28)";
          ctx.fillRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4);
        }
      }
    }
  }

  for (let y = 0; y < map.th; y++) {
    for (let x = 0; x < map.tw; x++) {
      const kind = tile(x, y);
      const colors = palette[kind ?? Terrain.Plain];
      if (!colors) continue;
      const l = x * cell;
      const t = y * cell;
      const r = Math.min(width, l + cell);
      const b = Math.min(height, t + cell);
      ctx.strokeStyle = colors[1];
      ctx.lineWidth = kind === Terrain.Water ? 2.4 : 1.35;
      ctx.beginPath();
      if (tile(x, y - 1) !== kind) { ctx.moveTo(l, t); ctx.lineTo(r, t); }
      if (tile(x - 1, y) !== kind) { ctx.moveTo(l, t); ctx.lineTo(l, b); }
      if (tile(x, y + 1) !== kind) { ctx.moveTo(l, b); ctx.lineTo(r, b); }
      if (tile(x + 1, y) !== kind) { ctx.moveTo(r, t); ctx.lineTo(r, b); }
      ctx.stroke();

      // Светлая фаска по верхней/левой грани холмов, как у вырезанного картона.
      if (kind === Terrain.Hill || kind === Terrain.Crest) {
        ctx.strokeStyle = "rgba(255, 246, 224, 0.45)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (tile(x, y - 1) !== kind) { ctx.moveTo(l + 1, t + 1.5); ctx.lineTo(r - 1, t + 1.5); }
        if (tile(x - 1, y) !== kind) { ctx.moveTo(l + 1.5, t + 1); ctx.lineTo(l + 1.5, b - 1); }
        ctx.stroke();
      }

      ctx.strokeStyle = colors[2];
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const offset = ((x * 17 + y * 23) % 11) - 5;
      if (kind === Terrain.Water) {
        for (const dy of [12, 26]) {
          ctx.moveTo(l + 7, t + dy + offset);
          ctx.quadraticCurveTo(l + 14, t + dy - 3.5 + offset, l + 21, t + dy + offset);
          ctx.quadraticCurveTo(l + 27, t + dy + 3.5 + offset, l + 34, t + dy + offset);
        }
      } else if (kind === Terrain.Lowland) {
        ctx.moveTo(l + 10, t + 29); ctx.lineTo(l + 16, t + 20 + offset);
        ctx.moveTo(l + 19, t + 30); ctx.lineTo(l + 26, t + 21 + offset);
      } else if (tile(x, y + 1) !== kind || tile(x + 1, y) !== kind) {
        ctx.moveTo(l + 6, t + 32); ctx.lineTo(l + 25, t + 32);
      }
      ctx.stroke();
    }
  }

  // Тёплая фактура крафтовой бумаги.
  for (let y = 4; y < height; y += 6) {
    for (let x = 4; x < width; x += 7) {
      const n = (Math.imul(x + map.seed, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
      ctx.fillStyle = n & 1 ? "rgba(56,36,24,.048)" : "rgba(255,249,225,.14)";
      ctx.fillRect(x + (n % 5), y + ((n >>> 8) % 5), 1 + (n % 2), 1);
    }
  }

  // Штабная координатная разметка по краю карты (A, B, C… / 1, 2, 3…), как на настольной тактической карте.
  const step = cell * 4;
  ctx.save();
  ctx.font = '700 10px "Golos Text", system-ui, sans-serif';
  ctx.fillStyle = "rgba(84, 62, 34, 0.56)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let col = 0;
  for (let x = step * 0.5; x < width - 20; x += step) {
    const ch = String.fromCharCode(65 + (col % 26));
    ctx.fillText(ch, x, 13);
    ctx.fillText(ch, x, height - 13);
    col++;
  }
  let row = 1;
  for (let y = step * 0.5; y < height - 20; y += step) {
    ctx.fillText(String(row), 14, y);
    ctx.fillText(String(row), width - 14, y);
    row++;
  }
  ctx.restore();
}

/** Видимое месторождение стройматериалов или топлива. */
export function drawDeposit(
  g: Phaser.GameObjects.Graphics,
  resource: ResourceKind,
  x: number,
  y: number,
  ownerColor: number,
): void {
  const ink = 0x3a2d1e;
  g.fillStyle(0x4d3b2a, 0.25);
  g.fillEllipse(x + 2, y + 12, 38, 12);
  if (resource === "materials") {
    // Карьер стройматериалов: каменные блоки / брус в тёплой янтарной палитре.
    g.fillStyle(0xf8e7be, 1);
    g.fillRoundedRect(x - 15, y - 9, 30, 20, 4);
    g.lineStyle(2, ink, 1);
    g.strokeRoundedRect(x - 15, y - 9, 30, 20, 4);
    g.fillStyle(0xc58d3e, 1);
    g.fillRect(x - 11, y - 2, 10, 9);
    g.fillRect(x + 1, y - 2, 10, 9);
    g.fillRect(x - 5, y - 8, 10, 7);
    g.lineStyle(1.3, ink, 0.9);
    g.strokeRect(x - 11, y - 2, 10, 9);
    g.strokeRect(x + 1, y - 2, 10, 9);
    g.strokeRect(x - 5, y - 8, 10, 7);
  } else {
    // Месторождение топлива: капля/вышка в глубоком сине-бирюзовом тоне.
    g.fillStyle(0xddebe8, 1);
    g.fillCircle(x, y + 1, 15);
    g.lineStyle(2, ink, 1);
    g.strokeCircle(x, y + 1, 15);
    g.fillStyle(0x285662, 1);
    const drop = [
      new Phaser.Math.Vector2(x, y - 9),
      new Phaser.Math.Vector2(x + 7, y + 2),
      new Phaser.Math.Vector2(x + 4, y + 9),
      new Phaser.Math.Vector2(x - 4, y + 9),
      new Phaser.Math.Vector2(x - 7, y + 2),
    ];
    g.fillPoints(drop, true);
    g.strokePoints(drop, true);
  }
  // Цветная лента владельца сверху.
  g.fillStyle(ownerColor, 1);
  g.fillRect(x - 14, y - 13, 28, 4);
  g.lineStyle(1, ink, 0.8);
  g.strokeRect(x - 14, y - 13, 28, 4);
}

/** Силуэты всех 9 зданий + штаба как вырубленных картонных фишек. */
export function drawStructure(
  g: Phaser.GameObjects.Graphics,
  kind: BuildingKind | "hq",
  x: number,
  y: number,
  r: number,
  color: number,
  alpha = 1,
): void {
  const ink = 0x3d3022;
  const face = 0xf7e9c5;
  g.fillStyle(ink, alpha * 0.25);
  g.fillEllipse(x + r * 0.12, y + r * 0.73, r * 1.83, r * 0.39);
  g.lineStyle(Math.max(1, r * 0.055), ink, alpha);
  const polygon = (coords: number[][], fill: number) => {
    const points = coords.map(([dx, dy]) => new Phaser.Math.Vector2(x + dx! * r, y + dy! * r));
    g.fillStyle(fill, alpha);
    g.fillPoints(points, true);
    g.strokePoints(points, true);
  };
  const rect = (left: number, top: number, w: number, h: number, fill: number) => {
    g.fillStyle(fill, alpha);
    g.fillRect(x + left * r, y + top * r, w * r, h * r);
    g.strokeRect(x + left * r, y + top * r, w * r, h * r);
  };

  switch (kind) {
    case "hq":
      rect(-0.77, -0.16, 1.54, 0.83, face);
      rect(-0.66, 0.39, 1.32, 0.28, color);
      rect(-0.17, 0.12, 0.34, 0.55, ink);
      rect(-0.61, 0.06, 0.25, 0.22, color);
      rect(0.36, 0.06, 0.25, 0.22, color);
      polygon([[-0.88, -0.16], [-0.51, -0.69], [0.5, -0.69], [0.88, -0.16]], color);
      g.lineBetween(x, y - r * 0.58, x, y - r * 1.21);
      polygon([[0, -1.22], [0.58, -1.13], [0.46, -0.86], [0, -0.92]], color);
      break;
    case "extractor":
      // Буровая вышка / шахтный копёр с колесом и бункером.
      rect(-0.64, 0.14, 1.28, 0.48, face);
      rect(-0.56, 0.34, 1.12, 0.24, color);
      polygon([[-0.42, 0.14], [-0.12, -0.78], [0.12, -0.78], [0.42, 0.14]], color);
      g.lineBetween(x - r * 0.28, y - r * 0.22, x + r * 0.28, y - r * 0.22);
      g.fillStyle(face, alpha);
      g.fillCircle(x, y - r * 0.58, r * 0.2);
      g.strokeCircle(x, y - r * 0.58, r * 0.2);
      break;
    case "depot":
      rect(-0.66, -0.15, 1.33, 0.67, face);
      polygon([[-0.78, -0.14], [0, -0.6], [0.78, -0.14]], color);
      rect(-0.36, -0.01, 0.72, 0.53, color);
      for (const dy of [0.16, 0.34]) g.lineBetween(x - r * 0.34, y + r * dy, x + r * 0.34, y + r * dy);
      break;
    case "power":
      rect(-0.67, -0.26, 1.34, 0.81, color);
      rect(0.34, -0.67, 0.23, 0.42, face);
      polygon([[0.05, -0.19], [-0.3, 0.1], [-0.04, 0.1], [-0.17, 0.43], [0.35, 0.01], [0.08, 0.01]], face);
      break;
    case "barracks":
      // Казарма: широкий армейский корпус с двускатной крышей, воротами и шевроном.
      rect(-0.78, -0.14, 1.56, 0.74, face);
      polygon([[-0.86, -0.14], [0, -0.68], [0.86, -0.14]], color);
      rect(-0.22, 0.16, 0.44, 0.44, ink);
      rect(-0.62, 0.04, 0.28, 0.24, color);
      rect(0.34, 0.04, 0.28, 0.24, color);
      g.lineStyle(Math.max(1.6, r * 0.07), face, alpha);
      g.lineBetween(x - r * 0.22, y - r * 0.34, x, y - r * 0.48);
      g.lineBetween(x, y - r * 0.48, x + r * 0.22, y - r * 0.34);
      g.lineStyle(Math.max(1, r * 0.055), ink, alpha);
      break;
    case "radar":
      rect(-0.47, 0.18, 0.94, 0.35, color);
      polygon([[-0.11, 0.16], [0.06, -0.23], [0.27, 0.16]], face);
      polygon([[-0.62, -0.65], [-0.34, -0.15], [0.06, -0.13], [0.57, -0.47]], color);
      break;
    case "factory":
      // Завод с зубчатой крышей и трубами.
      rect(-0.74, -0.12, 1.48, 0.74, face);
      polygon([[-0.74, -0.12], [-0.45, -0.52], [-0.2, -0.12], [0.1, -0.52], [0.35, -0.12], [0.74, -0.12]], color);
      rect(0.42, -0.78, 0.22, 0.66, color);
      rect(-0.48, 0.14, 0.56, 0.48, ink);
      break;
    case "airfield":
      // Аэродром: ангар + полоса ВПП.
      rect(-0.84, 0.26, 1.68, 0.34, ink);
      g.lineStyle(Math.max(1.5, r * 0.07), face, alpha);
      g.lineBetween(x - r * 0.65, y + r * 0.43, x - r * 0.25, y + r * 0.43);
      g.lineBetween(x + r * 0.1, y + r * 0.43, x + r * 0.55, y + r * 0.43);
      g.lineStyle(Math.max(1, r * 0.055), ink, alpha);
      polygon([[-0.68, 0.24], [-0.54, -0.48], [0.54, -0.48], [0.68, 0.24]], color);
      rect(-0.28, -0.14, 0.56, 0.38, face);
      break;
    case "shipyard":
      // Верфь: причал и портовый кран.
      rect(-0.78, 0.18, 1.56, 0.4, color);
      rect(-0.62, -0.24, 0.72, 0.42, face);
      g.lineStyle(Math.max(2, r * 0.09), ink, alpha);
      g.lineBetween(x + r * 0.25, y + r * 0.18, x + r * 0.25, y - r * 0.72);
      g.lineBetween(x + r * 0.25, y - r * 0.72, x + r * 0.78, y - r * 0.48);
      g.lineStyle(Math.max(1, r * 0.055), ink, alpha);
      rect(0.6, -0.48, 0.22, 0.24, color);
      break;
    case "lab":
      rect(-0.66, -0.22, 1.32, 0.75, face);
      polygon([[-0.51, -0.22], [-0.36, -0.62], [0.36, -0.62], [0.51, -0.22]], color);
      rect(-0.34, 0.02, 0.67, 0.28, color);
      g.lineBetween(x, y + r * 0.03, x, y + r * 0.28);
      break;
    case "market":
      rect(-0.63, -0.17, 1.26, 0.72, face);
      polygon([[-0.79, -0.13], [-0.58, -0.59], [0.58, -0.59], [0.79, -0.13]], color);
      for (const dx of [-0.45, 0, 0.45]) g.lineBetween(x + r * dx, y - r * 0.58, x + r * dx * 1.2, y - r * 0.14);
      rect(-0.4, 0.09, 0.8, 0.2, color);
      break;
  }
}

/**
 * Картонная фишка юнита с различимым силуэтом роли (для всех 10 ролей и всех 8 фракций).
 * Сборщик дополнительно показывает ящик/цистерну груза в кузове.
 */
export function drawUnitToken(
  g: Phaser.GameObjects.Graphics,
  role: UnitRole,
  x: number,
  y: number,
  color: number,
  alpha = 1,
  carrying?: { resource: ResourceKind; amount: number } | null,
): void {
  const ink = 0x2c2419;
  const paper = 0xfaf0d2;
  const isAir = role === "drone" || role === "aircraft";
  g.fillStyle(ink, alpha * (isAir ? 0.18 : 0.28));
  g.fillEllipse(x + (isAir ? 6 : 2), y + (isAir ? 13 : 8), isAir ? 18 : 22, 8);
  g.lineStyle(1.6, ink, alpha);

  switch (role) {
    case "harvester": {
      // Грузовик-сборщик: кузов + кабина + видимый груз!
      g.fillStyle(paper, alpha);
      g.fillRoundedRect(x - 12, y - 7, 24, 14, 3);
      g.strokeRoundedRect(x - 12, y - 7, 24, 14, 3);
      g.fillStyle(color, alpha);
      g.fillRect(x + 3, y - 5, 7, 10);
      g.strokeRect(x + 3, y - 5, 7, 10);
      if (carrying && carrying.amount > 0) {
        g.fillStyle(carrying.resource === "fuel" ? 0x2a7684 : 0xd09234, alpha);
        g.fillRect(x - 10, y - 5, 11, 10);
        g.strokeRect(x - 10, y - 5, 11, 10);
      } else {
        g.fillStyle(0xe6d6ad, alpha);
        g.fillRect(x - 10, y - 4, 11, 8);
        g.strokeRect(x - 10, y - 4, 11, 8);
      }
      break;
    }
    case "armor": {
      // Бронетехника: гусеничный корпус + башня + пушка.
      g.fillStyle(color, alpha);
      g.fillRoundedRect(x - 13, y - 9, 26, 18, 4);
      g.strokeRoundedRect(x - 13, y - 9, 26, 18, 4);
      g.fillStyle(paper, alpha);
      g.fillCircle(x - 1, y, 6.5);
      g.strokeCircle(x - 1, y, 6.5);
      g.lineStyle(2.6, ink, alpha);
      g.lineBetween(x + 3, y, x + 15, y);
      break;
    }
    case "drone": {
      // Разведдрон: X-рама с четырьмя роторами.
      g.lineStyle(2, ink, alpha);
      g.lineBetween(x - 8, y - 8, x + 8, y + 8);
      g.lineBetween(x + 8, y - 8, x - 8, y + 8);
      g.fillStyle(paper, alpha);
      for (const [dx, dy] of [[-8, -8], [8, -8], [-8, 8], [8, 8]] as const) {
        g.fillCircle(x + dx, y + dy, 3.5);
        g.strokeCircle(x + dx, y + dy, 3.5);
      }
      g.fillStyle(color, alpha);
      g.fillCircle(x, y, 4.5);
      g.strokeCircle(x, y, 4.5);
      break;
    }
    case "aircraft": {
      // Самолёт-штурмовик: стреловидное крыло + фюзеляж.
      const wing = [
        new Phaser.Math.Vector2(x, y - 13),
        new Phaser.Math.Vector2(x + 4, y - 3),
        new Phaser.Math.Vector2(x + 15, y + 4),
        new Phaser.Math.Vector2(x + 3, y + 5),
        new Phaser.Math.Vector2(x + 5, y + 11),
        new Phaser.Math.Vector2(x, y + 9),
        new Phaser.Math.Vector2(x - 5, y + 11),
        new Phaser.Math.Vector2(x - 3, y + 5),
        new Phaser.Math.Vector2(x - 15, y + 4),
        new Phaser.Math.Vector2(x - 4, y - 3),
      ];
      g.fillStyle(color, alpha);
      g.fillPoints(wing, true);
      g.strokePoints(wing, true);
      g.fillStyle(paper, alpha);
      g.fillCircle(x, y - 3, 2.5);
      break;
    }
    case "naval": {
      // Морской катер: заострённый корпус + надстройка + орудие.
      const hull = [
        new Phaser.Math.Vector2(x - 15, y + 2),
        new Phaser.Math.Vector2(x - 10, y - 6),
        new Phaser.Math.Vector2(x + 8, y - 6),
        new Phaser.Math.Vector2(x + 17, y),
        new Phaser.Math.Vector2(x + 8, y + 7),
        new Phaser.Math.Vector2(x - 10, y + 7),
      ];
      g.fillStyle(paper, alpha);
      g.fillPoints(hull, true);
      g.strokePoints(hull, true);
      g.fillStyle(color, alpha);
      g.fillRect(x - 7, y - 4, 12, 8);
      g.strokeRect(x - 7, y - 4, 12, 8);
      g.lineStyle(2, ink, alpha);
      g.lineBetween(x + 5, y, x + 13, y);
      break;
    }
    default: {
      // Пехотная картонная фишка (инженер, разведчик, шпион, линейный боец).
      g.fillStyle(paper, alpha);
      g.fillCircle(x, y, 10.5);
      g.strokeCircle(x, y, 10.5);
      g.fillStyle(color, alpha);
      g.fillCircle(x, y, 7.5);
      g.fillStyle(paper, alpha);
      if (role === "engineer") {
        g.fillRect(x - 4, y - 1.5, 8, 3);
        g.fillRect(x - 1.5, y - 4, 3, 8);
      } else if (role === "scout") {
        const tri = [
          new Phaser.Math.Vector2(x, y - 4.5),
          new Phaser.Math.Vector2(x + 4, y + 3.5),
          new Phaser.Math.Vector2(x - 4, y + 3.5),
        ];
        g.fillPoints(tri, true);
      } else if (role === "spy") {
        const dia = [
          new Phaser.Math.Vector2(x, y - 4.5),
          new Phaser.Math.Vector2(x + 4, y),
          new Phaser.Math.Vector2(x, y + 4.5),
          new Phaser.Math.Vector2(x - 4, y),
        ];
        g.fillPoints(dia, true);
      } else {
        g.fillRect(x - 4, y - 2, 8, 4);
      }
      break;
    }
  }
}
