import { SECTOR, STEP_MS, TINT, Terrain, areaAt, createFront, works } from "@cardboard/sim";
import type { Contact, District, FrontMode, FrontView, Point } from "@cardboard/sim";

import { drawRelief, summit } from "./relief";
export type Roster = { team: number; home: number; name: string; bot: boolean; control?: string }[];
const img = (file: string) => {
  const a = new Image();
  a.src = "/assets/" + file;
  return a;
};
const troops = img("army-atlas.png"),
  scenery = img("scenery-atlas.png"),
  paper = img("paper-ground.webp");
export const artReady = Promise.all([troops, scenery, paper].map((i) => i.decode()));
type Ctx = CanvasRenderingContext2D;
const ink = "#392e24",
  ivory = "#ffefc8";
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b));
function line(c: Ctx, pts: readonly Point[], color: string, width: number, fill?: string) {
  c.beginPath();
  for (const [x, y] of pts) c.lineTo(x, y);
  c.lineWidth = width;
  c.strokeStyle = color;
  if (fill) {
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  }
  if (width) c.stroke();
}
function circle(c: Ctx, x: number, y: number, r: number, color: string, stroke?: string, width = 1) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  if (stroke) {
    c.lineWidth = width;
    c.strokeStyle = stroke;
    c.stroke();
  }
}
function sprite(c: Ctx, sheet: HTMLImageElement, i: number, x: number, y: number, s: number) {
  c.drawImage(sheet, (i % 4) * 128, Math.floor(i / 4) * 128, 128, 128, x - s / 2, y - s * 0.8, s, s);
}
function label(c: Ctx, x: number, y: number, text: string, bg = ink, color = ivory, size = 12) {
  c.font = `bold ${size}px "Segoe UI",sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const l = Math.ceil(c.measureText(text).width / 2) + 6;
  c.fillStyle = bg;
  c.beginPath();
  c.roundRect(x - l, y - size / 2 - 3, 2 * l, size + 6, 3);
  c.fill();
  c.fillStyle = color;
  c.fillText(text, x, y);
}
function flag(c: Ctx, x: number, y: number, col: string, t: number, scale: number) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  const a = Math.sin(t / 340 + x) * 2;
  line(
    c,
    [
      [0, 0],
      [0, -51],
    ],
    ink,
    3,
  );
  circle(c, 0, -52, 3, "#f1bc53", ink);
  line(
    c,
    [
      [1, -49],
      [16, -51 + a],
      [34, -48 + a],
      [28, -39],
      [35, -31 + a],
      [16, -33 + a],
      [1, -31],
    ],
    ink,
    1.4,
    col,
  );
  line(
    c,
    [
      [5, -45],
      [16, -46 + a],
      [26, -44 + a],
    ],
    "#ffffff83",
    2,
  );
  c.restore();
}
function hut(c: Ctx, x: number, y: number, col: string, size: number, factory = false) {
  c.save();
  c.translate(x, y);
  c.scale(size, size);
  const poly = (p: Point[], f: string) => line(c, p, ink, 1.4, f);
  poly(
    [
      [-24, -1],
      [7, 10],
      [34, 0],
      [5, -10],
    ],
    "#44362642",
  );
  if (factory)
    poly(
      [
        [7, -20],
        [7, -44],
        [14, -44],
        [14, -19],
      ],
      "#956452",
    );
  poly(
    [
      [-22, -20],
      [-2, -13],
      [-2, 5],
      [-22, -2],
    ],
    "#d29f68",
  );
  poly(
    [
      [-2, -13],
      [22, -21],
      [22, -4],
      [-2, 5],
    ],
    "#f9dda4",
  );
  poly(
    [
      [-22, -20],
      [-13, -34],
      [-2, -13],
    ],
    "#fae7b5",
  );
  poly(
    [
      [-13, -34],
      [12, -42],
      [26, -21],
      [-2, -12],
    ],
    col,
  );
  line(
    c,
    [
      [-25, -19],
      [-13, -35],
      [12, -43],
    ],
    "#fff2d6",
    2,
  );
  poly(
    [
      [-15, -4],
      [-15, -16],
      [-9, -14],
      [-9, -3],
    ],
    "#51392a",
  );
  for (let i = 3; i < 19; i += 8)
    poly(
      [
        [i, -10 - i / 3],
        [i + 4, -11 - i / 3],
        [i + 4, -6 - i / 3],
        [i, -5 - i / 3],
      ],
      "#4b514a",
    );
  c.restore();
}
function facility(c: Ctx, d: District, x: number, y: number, col: string, scale: number) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  const poly = (a: Point[], color: string) => line(c, a, ink, 1.4, color);
  if (d.building === "fort") {
    poly(
      [
        [-22, -15],
        [0, -24],
        [22, -15],
        [22, 0],
        [0, 9],
        [-22, 0],
      ],
      "#bc9564",
    );
    poly(
      [
        [-22, -15],
        [0, -24],
        [22, -15],
        [0, -6],
      ],
      "#765442",
    );
    poly(
      [
        [-22, -15],
        [-16, -12],
        [-16, -7],
        [-10, -5],
        [-10, -10],
        [-5, -8],
        [-5, -3],
        [0, -1],
        [0, 9],
        [-22, 0],
      ],
      "#f0cf91",
    );
    for (let i = 0; i < 3; i++)
      line(
        c,
        [
          [4 + i * 6, -3 - i * 2],
          [4 + i * 6, 1 - i * 2],
        ],
        ink,
        2.4,
      );
    flag(c, 0, -12, col, 0, 0.64);
  } else if (d.building === "airfield") {
    poly(
      [
        [-30, 4],
        [-14, 10],
        [34, -16],
        [18, -22],
      ],
      "#696b67",
    );
    c.setLineDash([5, 4]);
    line(
      c,
      [
        [-21, 5],
        [25, -18],
      ],
      ivory,
      2,
    );
    c.setLineDash([]);
    hut(c, -12, -8, col, 0.68);
    poly(
      [
        [9, -8],
        [13, -13],
        [18, -12],
        [14, -7],
        [23, -2],
        [20, 0],
        [10, -4],
        [4, -1],
        [1, -3],
        [6, -7],
        [1, -16],
        [4, -16],
      ],
      ivory,
    );
  } else if (d.building === "extractor") {
    poly(
      [
        [-18, -2],
        [-15, -7],
        [17, -7],
        [21, 0],
        [18, 4],
        [-16, 4],
      ],
      "#ae8551",
    );
    line(
      c,
      [
        [-12, -3],
        [0, -40],
        [13, -3],
        [-7, -23],
        [6, -23],
        [-12, -3],
      ],
      ink,
      3,
    );
    line(
      c,
      [
        [-3, -39],
        [18, -39],
        [18, -19],
      ],
      ink,
      2,
    );
    poly(
      [
        [12, -19],
        [23, -19],
        [22, -10],
        [13, -10],
      ],
      col,
    );
    line(
      c,
      [
        [-5, -12],
        [7, -12],
      ],
      ivory,
      2,
    );
  } else {
    hut(c, -9, -5, "#866445", 0.9, true);
    hut(c, 10, 3, col, 0.88, true);
    for (let i = 0; i < 3; i++) circle(c, 18 + i * 4, -38 - i * 5, 3 + i, "#fcf2dcab");
  }
  c.restore();
}
function material(c: Ctx, x: number, y: number, fuel: boolean, scale: number) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  if (fuel) {
    for (const [a, b] of [
      [-8, 0],
      [4, 4],
    ]) {
      c.fillStyle = "#60575a";
      c.fillRect(a - 7, b - 16, 14, 17);
      c.strokeStyle = ink;
      c.lineWidth = 1.5;
      c.strokeRect(a - 7, b - 16, 14, 17);
      c.fillStyle = "#e9a934";
      c.fillRect(a - 7, b - 11, 14, 6);
      c.beginPath();
      c.ellipse(a, b - 16, 7, 3, 0, 0, 2 * Math.PI);
      c.fillStyle = "#8d8074";
      c.fill();
      c.stroke();
    }
  } else {
    for (const [a, b] of [
      [-9, 0],
      [3, 0],
      [-3, -11],
    ]) {
      c.fillStyle = "#c68b4f";
      c.fillRect(a - 6, b - 7, 12, 11);
      c.strokeStyle = ink;
      c.lineWidth = 1.3;
      c.strokeRect(a - 6, b - 7, 12, 11);
      line(
        c,
        [
          [a - 4, b + 2],
          [a + 4, b - 5],
        ],
        "#ffe3a2",
        2,
      );
    }
  }
  c.restore();
}
function token(c: Ctx, u: Contact, x: number, y: number, s: number, team: number, t: number, moving: boolean) {
  const color = TINT[team];
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = "#332e253b";
  c.beginPath();
  c.ellipse(1, 4, 10, 4, 0, 0, 2 * Math.PI);
  c.fill();
  if (u.role === "line" || u.role === "scout") {
    if (team >= 4) c.filter = team === 4 ? "hue-rotate(35deg) saturate(1.7)" : "hue-rotate(-35deg)";
    const frame = (team === 4 ? 1 : team === 5 ? 0 : team) + (moving && Math.floor(t / 150 + u.id) % 2 ? 4 : 0);
    sprite(c, troops, frame, 0, moving ? Math.sin(t / 65 + u.id) * 1.8 : 0, u.role === "line" ? 29 : 24);
    c.filter = "none";
    if (u.role === "scout") circle(c, 0, -20, 3, "#ffd770", ink);
  } else if (u.role === "aircraft") {
    line(
      c,
      [
        [0, -22],
        [4, -9],
        [18, 1],
        [18, 6],
        [4, 1],
        [3, 9],
        [7, 15],
        [-7, 15],
        [-3, 9],
        [-4, 1],
        [-18, 6],
        [-18, 1],
        [-4, -9],
      ],
      ink,
      1.6,
      color,
    );
    circle(c, 0, -5, 3, ivory);
  } else {
    c.fillStyle = ink;
    c.fillRect(-15, -6, 32, 12);
    for (let i = -11; i < 16; i += 10) circle(c, i, 3, 4, "#827568", ink, 2);
    line(
      c,
      [
        [-15, -12],
        [10, -12],
        [17, -6],
        [17, 0],
        [-15, 0],
      ],
      ink,
      1.6,
      color,
    );
    if (u.role === "armor") {
      line(
        c,
        [
          [1, -15],
          [22, -19],
        ],
        ink,
        4,
      );
      circle(c, 0, -13, 7, color, ink, 2);
    } else if (u.cargo) material(c, -5, -11, false, 0.65);
    else
      line(
        c,
        [
          [-14, -10],
          [2, -10],
          [2, -5],
          [-14, -5],
        ],
        ink,
        1,
        "#e3c18d",
      );
  }
  c.restore();
}

export class Field {
  economic = false;
  surveyTarget = -1;
  canvas: HTMLCanvasElement;
  mini: HTMLCanvasElement;
  map: ReturnType<typeof createFront>;
  roster: Roster;
  v!: FrontView;
  cx = 0;
  cy = 0;
  zoom = 0.15;
  width = 0;
  height = 0;
  selected = new Set<number>();
  inspect = -1;
  hover = -1;
  box: number[] | null = null;
  draft: Point[] = [];
  keys = new Set<string>();
  private tiles = document.createElement("canvas");
  private prev = new Map<number, Contact>();
  private stamp = 0;
  private receipt?: { at: number; text: string };
  private last = 0;
  private scale = 1;
  constructor(
    canvas: HTMLCanvasElement,
    mini: HTMLCanvasElement,
    mode: FrontMode,
    count: number,
    seed: number,
    roster: Roster,
  ) {
    this.canvas = canvas;
    this.mini = mini;
    this.map = createFront(mode, count, seed);
    this.roster = roster;
    this.texture();
    this.resize();
  }
  get n() {
    return this.map.n;
  }
  get size() {
    return this.n * SECTOR;
  }
  get team() {
    return this.v.me.team;
  }
  get areas() {
    return this.map.areas;
  }
  get army() {
    return this.v.units.filter((u) => u.seat === this.v.me.id && u.role !== "hq" && u.role !== "harvester");
  }
  private texture() {
    const t = this.tiles,
      { tw, terrain } = this.map.board;
    t.width = t.height = tw * 24;
    const c = t.getContext("2d")!;
    c.fillStyle = "#e7d8ab";
    c.fillRect(0, 0, t.width, t.height);
    c.globalAlpha = 0.57;
    c.drawImage(paper, 0, 0, t.width, t.height);
    c.globalAlpha = 1;
    let seed = this.map.seed;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    drawRelief(c, this.map, random);
    for (let i = 0; i < terrain.length; i++) {
      const x = (i % tw) * 24 + 12,
        y = Math.floor(i / tw) * 24 + 12,
        k = terrain[i];

      if (random() < 0.5) {
        for (let l = 0; l < 4; l++) {
          const px = x + random() * 14,
            py = y + random() * 9;
          line(
            c,
            [
              [px, py],
              [px + 3, py - 1],
            ],
            "#70503238",
            1,
          );
        }
      }
    }
    for (let i = 0; i < terrain.length; i++) {
      const x = (i % tw) * 24 + 12,
        y = Math.floor(i / tw) * 24 + 12,
        k = terrain[i];
      if (k === Terrain.Rough && random() < 0.83)
        sprite(c, scenery, random() < 0.64 ? 4 : 5, x, y + 5, 23 + random() * 17);
      if (k === Terrain.Hill && random() < 0.27) sprite(c, scenery, 3, x, y, 19 + random() * 17);
      if (k === Terrain.Plain && random() < 0.052) sprite(c, scenery, 7, x, y, 12 + random() * 13);
    }
  }
  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    this.scale = Math.min(2, window.devicePixelRatio || 1);
    this.width = w;
    this.height = h;
    this.canvas.width = w * this.scale;
    this.canvas.height = h * this.scale;
  }
  update(v: FrontView) {
    if (this.v && v.me.deliveries > this.v.me.deliveries) {
      const [mat, fuel] = v.me.received.map((n, i) => n - this.v.me.received[i]);
      this.receipt = {
        at: performance.now(),
        text: [mat ? `+${mat} мат.` : "", fuel ? `+${fuel} топл.` : ""].filter(Boolean).join("  "),
      };
    }
    if (this.v && v.tick !== this.v.tick) this.prev = new Map(this.v.units.map((u) => [u.id, u]));
    if (!this.v || this.v.tick !== v.tick) this.stamp = performance.now();
    this.v = v;
    v.control.forEach(([owner, live, road, building, pressure, contender, reserves, survey, active, resource], i) => {
      Object.assign(this.areas[i], {
        owner,
        connected: !!live,
        road: !!road,
        building,
        pressure,
        contender,
        reserves,
        survey,
        active: !!active,
      });
      this.areas[i].resource = resource === 2 ? "fuel" : resource === 1 ? "materials" : null;
    });
    this.selected = new Set(this.army.filter((u) => this.selected.has(u.id)).map((u) => u.id));
  }
  focus(id: number) {
    const d = this.areas[id];
    this.cx = d.x;
    this.cy = d.y;
    this.zoom = clamp(Math.min(this.height / 3250, this.width / 3700), 0.105, 0.24);
    this.inspect = id;
  }
  world(x: number, y: number): Point {
    return [
      clamp(Math.round(this.cx + (x - this.width / 2) / this.zoom), 0, this.size - 1),
      clamp(Math.round(this.cy + (y - this.height / 2) / this.zoom), 0, this.size - 1),
    ];
  }
  screen(x: number, y: number): Point {
    return [(x - this.cx) * this.zoom + this.width / 2, (y - this.cy) * this.zoom + this.height / 2];
  }
  zoomAt(f: number, x = this.width / 2, y = this.height / 2) {
    const [a, b] = this.world(x, y);
    this.zoom = clamp(this.zoom * f, Math.min(this.width, this.height) / this.size, 0.42);
    this.cx = a - (x - this.width / 2) / this.zoom;
    this.cy = b - (y - this.height / 2) / this.zoom;
  }
  area(x: number, y: number) {
    return areaAt(this.n, ...this.world(x, y));
  }
  draw(t: number) {
    if (!this.v) return;
    const delta = Math.min(t - this.last, 55);
    this.last = t;
    const { width: w, height: h, zoom: z, scale } = this;
    const speed = (delta * 0.75) / z;
    const k = (s: string) => Number(this.keys.has(s));
    const padX = Math.min(this.size / 2, Math.max(0, w / 2 - 22) / z);
    const padY = Math.min(this.size / 2, Math.max(0, h / 2 - 22) / z);
    this.cx = clamp(this.cx + (k("KeyD") - k("KeyA")) * speed, padX, this.size - padX);
    this.cy = clamp(this.cy + (k("KeyS") - k("KeyW")) * speed, padY, this.size - padY);
    const c = this.canvas.getContext("2d")!;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.lineJoin = "round";
    c.lineCap = "round";
    c.clearRect(0, 0, w, h);
    const [left, top] = this.screen(0, 0);
    c.drawImage(this.tiles, left, top, this.size * z, this.size * z);
    const cell = SECTOR * z;
    for (const d of this.areas) {
      const [x, y] = this.screen(d.x, d.y);
      if (x < -cell || y < -cell || x > w + cell || y > h + cell) continue;
      this.district(c, d, x, y, cell, t);
    }
    for (const at of this.v.scans) {
      const [x, y] = this.screen(...at);
      circle(c, x, y, 2 * cell, "#6ee7d51a", "#126b70", 2);
      line(
        c,
        [
          [x, y],
          [x + Math.cos(t / 600) * cell * 2, y + Math.sin(t / 600) * cell * 2],
        ],
        "#126b70aa",
        2,
      );
    }
    const ratio = clamp((t - this.stamp) / STEP_MS, 0, 1);
    const size = clamp(z * 5.7, 0.62, 1.65);
    const units = this.v.units.filter((u) => u.role !== "hq").sort((a, b) => a.y - b.y);
    const shown = new Set<string>();
    for (const u of units) {
      const was = this.prev.get(u.id) ?? u;
      const [x, y] = this.screen(was.x + (u.x - was.x) * ratio, was.y + (u.y - was.y) * ratio);
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
      const team = this.roster[u.seat].team;
      const mine = u.seat === this.v.me.id,
        sel = this.selected.has(u.id);
      if (this.economic && mine && u.role === "harvester" && u.path?.length) {
        c.setLineDash([5, 4]);
        line(c, [[x, y], ...u.path.map((p) => this.screen(...p))], "#7c3d1c", 2.5);
        c.setLineDash([]);
      }
      if (sel && u.path?.length) {
        const path = u.path.map((p) => this.screen(...p));
        const key = String(u.path[u.path.length - 1].map((n) => Math.round(n / 800)));
        c.setLineDash([6, 5]);
        line(c, [[x, y], ...path], shown.has(key) ? "#17385430" : "#2249799c", shown.has(key) ? 1 : 2.5);
        c.setLineDash([]);
        shown.add(key);
        circle(c, ...path[path.length - 1], 3, "#284f91", ivory);
      }
      if (cell < 62) {
        circle(c, x, y, sel ? 4 : 2.3, TINT[team], sel ? ivory : ink);
        continue;
      }
      if (sel) circle(c, x, y, 11 * size, "#fff4c48a", "#fff8db", 3.5);
      if (sel || mine || team !== this.team)
        circle(
          c,
          x,
          y,
          10 * size,
          "#fff0",
          sel ? "#124477" : mine ? "#fff1c4" : this.v.diplomacy.peaceful.includes(u.seat) ? "#bdff96" : "#9d362c",
          1.6,
        );
      token(c, u, x, y, size, team, t, was.x !== u.x || was.y !== u.y);
      if (u.hp < u.max || (sel && cell > 125)) {
        c.fillStyle = ink;
        c.fillRect(x - 9, y + 8 * size, 18, 4);
        c.fillStyle = u.hp / u.max < 0.36 ? "#fb7048" : mine ? "#a8dc70" : "#e7cc88";
        c.fillRect(x - 8, y + 8 * size + 1, (16 * u.hp) / u.max, 2);
      }
    }
    if (this.economic && this.receipt && t - this.receipt.at < 1450) {
      const home = this.areas[this.v.me.home],
        [x, y] = this.screen(home.x, home.y);
      const age = Math.max(0, (t - this.receipt.at) / 1450);
      c.save();
      c.globalAlpha = Math.min(1, (1 - age) * 4);
      label(c, x, y + cell * 0.42 - 18 * age, this.receipt.text, "#205548", "#fff4d5", 13);
      c.restore();
    }
    for (const e of this.v.fx) {
      if (e.t === "attack" && e.from) {
        const a = this.screen(...e.from),
          b = this.screen(...e.at);
        if (ratio < 0.62) {
          line(c, [a, b], "#99331a99", 3);
          line(c, [a, b], "#fffad2", 1.5);
          circle(c, ...b, 3 + ratio * 10, "#fb9227c9", ivory);
        }
      }
      if (e.t === "death" && ratio < 1) circle(c, ...this.screen(...e.at), ratio * 17, "#ad39195c", "#ffebab", 2);
    }
    for (const p of this.v.pings) {
      const [x, y] = this.screen(...p.at);
      circle(c, x, y, 14 + ((t / 24) % 35), "#fff1a333", "#b02f23", 3);
      label(c, x, y - 24, this.roster[p.seat].name, "#9f332c");
    }
    if (this.box) {
      const [x, y, a, b] = this.box;
      c.fillStyle = "#7cb2ee47";
      c.fillRect(x, y, a - x, b - y);
      c.strokeStyle = ink;
      c.lineWidth = 1.5;
      c.strokeRect(x, y, a - x, b - y);
    }
    if (this.draft.length)
      line(
        c,
        this.draft.map((p) => this.screen(...p)),
        "#1b528e",
        4,
      );
    this.minimap();
  }

  private district(c: Ctx, d: District, x: number, y: number, size: number, t: number) {
    const l = x - size / 2,
      b = y - size / 2;
    const team = this.roster[d.owner]?.team;
    const col = TINT[team] ?? "#957855";
    const own = d.owner === this.v.me.id;
    const small = size < 75,
      scale = clamp(size / 190, 0.65, 1.55);
    if (team != null) {
      c.fillStyle = col + (d.connected ? (own ? "2c" : "19") : "11");
      c.fillRect(l, b, size, size);
      if (!d.connected) {
        for (let i = 1; i < 6; i++)
          line(
            c,
            [
              [l, b + (i * size) / 6],
              [l + (i * size) / 6, b],
            ],
            "#352e2440",
            1,
          );
      }
    }
    if (d.road) {
      for (const path of [
        [
          [l, y],
          [l + size, y],
        ],
        [
          [x, b],
          [x, b + size],
        ],
      ] as Point[][]) {
        line(c, path, "#8a693b88", 16 * scale);
        line(c, path, "#f6dda4", 13 * scale);
        c.setLineDash([6, 7]);
        line(c, path, "#987c57a6", 1.3);
        c.setLineDash([]);
      }
    }
    c.setLineDash([3, 5]);
    c.strokeStyle = "#60473366";
    c.lineWidth = 1;
    c.strokeRect(l, b, size, size);
    c.setLineDash([]);
    if (team != null) {
      for (const [a, dy] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ]) {
        const next = this.areas[d.id + a + dy * this.n];
        if (
          !next ||
          Math.abs(next.x - d.x) + Math.abs(next.y - d.y) !== SECTOR ||
          this.roster[next.owner]?.team !== team
        ) {
          const dx = (a * size) / 2,
            yy = (dy * size) / 2;
          line(
            c,
            [
              [x + dx - yy, y + yy + dx],
              [x + dx + yy, y + yy - dx],
            ],
            col,
            small ? 2 : 3.2,
          );
        }
      }
    }
    if (d.id === this.inspect || d.id === this.hover) {
      c.strokeStyle = d.id === this.inspect ? "#674323" : "#ece1bc";
      c.lineWidth = 2;
      c.strokeRect(l + 4, b + 4, size - 8, size - 8);
    }
    if (this.economic && d.id === this.surveyTarget) {
      c.save();
      c.strokeStyle = "#216354";
      c.lineWidth = 3;
      c.setLineDash([9, 5]);
      c.strokeRect(l + 7, b + 7, size - 14, size - 14);
      c.restore();
      if (size > 118)
        label(c, x, b + 21, d.survey >= 0 ? "Строится" : d.resource ? "Освоить" : "Тракт", ivory, "#215449");
    }
    if (d.star) {
      summit(c, x, y, size, team == null ? "#ffd55b" : col, d.id);
      y += size * 0.275;
      const r = small ? 5 : 11 * scale;
      circle(c, x, y, r + 2, col, ink, 1.5);
      const star = Array.from(
        { length: 10 },
        (_, i): Point => [
          x + Math.sin((i * Math.PI) / 5) * (i % 2 ? 0.48 : 1) * r,
          y - Math.cos((i * Math.PI) / 5) * (i % 2 ? 0.48 : 1) * r,
        ],
      );
      line(c, star, ink, 1.5, "#ffd256");
    } else if (d.home >= 0) {
      if (small) circle(c, x, y, 6, col, own ? ivory : ink, 2);
      else {
        const hq = this.v.units.find((u) => u.seat === d.home && u.role === "hq");
        const modules = this.v.bases[d.home];
        const r = size * 0.32;
        const s = Math.min(1.05, size / 205);
        for (const [i, job] of (["plant", "depot", "market", "barracks"] as const).entries()) {
          const building = own && this.v.me.project?.job === job;
          if (!building && !modules.includes(job)) continue;
          const ax = x + (i % 2 ? 1 : -1) * r,
            ay = y + (i < 2 ? -0.19 : 0.31) * size;
          c.save();
          c.translate(ax, ay);
          c.scale(s, s);
          if (building) {
            c.globalAlpha = 0.6;
            c.setLineDash([4, 3]);
            c.strokeStyle = ink;
            c.strokeRect(-22, -29, 46, 36);
            c.setLineDash([]);
          }
          if (job === "plant") {
            hut(c, 0, 0, "#967357", 0.85, true);
            line(
              c,
              [
                [-5, -38],
                [2, -50],
                [9, -50],
                [4, -42],
                [10, -42],
                [-2, -28],
                [1, -38],
              ],
              ink,
              1.3,
              "#ffd044",
            );
          } else if (job === "depot") {
            hut(c, 2, 0, "#638c7a", 0.9);
            material(c, -14, 5, false, 0.7);
          } else if (job === "market") {
            hut(c, 0, 0, "#b8422f", 0.9);
            for (let j = 0; j < 3; j++)
              line(
                c,
                [
                  [-6 + j * 8, -29],
                  [1 + j * 8, -16],
                ],
                ivory,
                3,
              );
          } else {
            for (const a of [-9, 7])
              line(
                c,
                [
                  [a - 12, 0],
                  [a, -24],
                  [a + 14, -17],
                  [a + 19, 2],
                  [a + 4, 7],
                ],
                ink,
                1.4,
                col,
              );
          }
          c.restore();
        }
        flag(c, x + 2, y - 21 * scale, col, t, 1.16 * scale);
        hut(c, x - 12 * scale, y - 3 * scale, col, 1.12 * scale);
        hut(c, x + 14 * scale, y + 6 * scale, col, 0.74 * scale);
        const ties = this.v.diplomacy;
        const ally = ties.allies.includes(d.home);
        const peace = ties.peaceful.includes(d.home);
        const target = ties.pacts.some((p) => p.kind === "coalition" && p.targets.includes(d.home));
        const name = this.roster[d.home].name,
          cap = Math.max(6, Math.floor(size / 9) - 2);
        label(
          c,
          x,
          y - size * 0.4,
          (own ? "⌂  " : ally ? "◆ " : peace ? "○ " : target ? "⚑ " : "") +
            (name.length > cap ? name.slice(0, cap - 1) + "…" : name),
          own ? "#263849" : ally ? "#075846" : peace ? "#175680" : target ? "#9e3024" : ink,
          ally ? "#cbffda" : peace ? "#d4f5ff" : target ? "#ffe2ac" : "#fff4d9",
          size > 155 ? 13 : 11,
        );
        if (hq && hq.hp < hq.max) {
          c.fillStyle = ink;
          c.fillRect(x - 25, y + 18, 50, 6);
          c.fillStyle = "#ea8c54";
          c.fillRect(x - 24, y + 19, (48 * hq.hp) / hq.max, 4);
        }
      }
    } else if (!small) {
      if (d.building) {
        facility(c, d, x, y, col, scale);
        if (size > 115)
          label(
            c,
            x,
            y + 22 * scale,
            !d.connected
              ? "Нет связи"
              : !d.active
                ? "Нет энергии"
                : works[d.building].name + (d.rich ? " ×2" : d.reserves > 0 ? " · " + d.reserves : ""),
            d.active ? ink : "#913524",
          );
      }
      if (d.resource) {
        const ax = d.building ? x - 32 * scale : x,
          ay = d.building ? y - 7 * scale : y;
        material(c, ax, ay, d.resource === "fuel", scale);
        if (!d.building && size >= 112)
          label(
            c,
            x,
            y + 15,
            d.survey >= 0
              ? "Стройка"
              : (d.resource === "fuel" ? "Топливо" : "Материалы") +
                  (d.rich ? " ×2" : d.reserves > 0 ? " · " + d.reserves : ""),
            d.rich ? "#ffd46f" : "#efe0bd",
            ink,
            11,
          );
        if (this.economic && d.survey >= 0) {
          c.setLineDash([4, 3]);
          circle(c, x, y, 32, "#fff4c229", TINT[this.roster[d.survey].team], 3);
          c.setLineDash([]);
        }
      }
      if (team != null) flag(c, l + 12, b + size - 12, col, t, 0.58 * scale);
    } else if (d.resource) circle(c, x, y, 3.8, d.resource === "fuel" ? "#414040" : "#b57332", ivory);
    if (d.pressure > 0) {
      c.fillStyle = ink;
      c.fillRect(x - size / 3, b + 6, (size * 2) / 3, 6);
      c.fillStyle = TINT[this.roster[d.contender].team];
      c.fillRect(x - size / 3, b + 7, (((size * 2) / 3) * d.pressure) / (d.star ? 6 : 3), 4);
    }
  }

  private minimap() {
    const c = this.mini.getContext("2d")!,
      s = this.mini.width,
      d = s / this.n;
    c.fillStyle = "#e1cf9f";
    c.fillRect(0, 0, s, s);
    for (const a of this.areas) {
      const x = (a.x / this.size) * s,
        y = (a.y / this.size) * s;
      if (a.owner >= 0) {
        c.fillStyle = TINT[this.roster[a.owner].team];
        c.fillRect(x - d / 2, y - d / 2, d + 0.5, d + 0.5);
      }
      if (a.star)
        line(
          c,
          [
            [x - 6, y + 4],
            [x, y - 6],
            [x + 6, y + 4],
            [x - 6, y + 4],
          ],
          ink,
          1.8,
          "#ffcf47",
        );
      if (this.economic && a.resource && !a.building && this.v.discoveries.includes(a.id))
        circle(c, x, y, 4, a.resource === "fuel" ? "#184965" : "#bb632a", "#fff897", 2);
      if (this.economic && a.rich) circle(c, x, y, 3, a.resource === "fuel" ? "#192936" : "#ff973c", ivory);
      if (this.economic && a.id === this.surveyTarget) circle(c, x, y, 5, "#f8eab1", "#205548", 2);
      if (this.economic && a.owner === this.v.me.id && a.building === "extractor" && (!a.active || a.pressure))
        circle(c, x, y, 5, "#b53123", ivory, 2);
      if (a.home === this.v.me.id) circle(c, x, y, 5, "white", ink, 2);
    }
    for (const u of this.v.units)
      if (this.roster[u.seat].team !== this.team) {
        circle(
          c,
          (u.x / this.size) * s,
          (u.y / this.size) * s,
          2.4,
          this.v.diplomacy.peaceful.includes(u.seat) ? "#e0f9b9" : "#9f261e",
        );
      }
    for (const p of this.v.pings)
      circle(c, (p.at[0] / this.size) * s, (p.at[1] / this.size) * s, 7, "#fbfbdb", "#963528", 3);
    const a = (this.width / this.zoom / this.size) * s,
      b = (this.height / this.zoom / this.size) * s;
    for (const [color, width] of [
      [ink, 5],
      ["white", 2],
    ] as const) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.strokeRect((this.cx / this.size) * s - a / 2, (this.cy / this.size) * s - b / 2, a, b);
    }
  }
}
