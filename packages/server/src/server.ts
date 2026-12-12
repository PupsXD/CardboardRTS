// HTTP-обёртка комнаты: разбор запроса, лимит тела, CORS для локального клиента,
// стандартные ошибки. Правила игры здесь не живут — только транспорт.

import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { RoomError, badRequest, methodNotAllowed, notFound, tooLarge, unauthorized } from "./errors.ts";
import type { RoomManager } from "./manager.ts";
import { normalizeCode } from "./manager.ts";
import { Fronts } from "./fronts.ts";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

export const DEFAULT_PORT = 4281;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_MAX_BODY_BYTES = 128 * 1024;
const SWEEP_INTERVAL_MS = 250;

export interface RoomServerOptions<S, V, P> {
  site?: string;
  manager: RoomManager<S, V, P>;
  maxBodyBytes?: number;
  /** Кому отдавать CORS-заголовки. По умолчанию только localhost/127.0.0.1/::1. */
  allowOrigin?: (origin: string) => boolean;
  log?: (line: string) => void;
}

export interface ListenResult {
  url: string;
  host: string;
  port: number;
}

export interface RoomServer<S, V, P> {
  server: Server;
  manager: RoomManager<S, V, P>;
  listen(port?: number, host?: string): Promise<ListenResult>;
  sweep(now?: number): number;
  close(): Promise<void>;
}

interface RoomRoute {
  code: string;
  action: "join" | "state" | "plan" | "ready" | "start";
}

export function createRoomServer<S, V, P>(opts: RoomServerOptions<S, V, P>): RoomServer<S, V, P> {
  const manager = opts.manager;
  const fronts = new Fronts(() => manager.nowMs());
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const allowOrigin = opts.allowOrigin ?? isLocalOrigin;
  const log = opts.log;

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (!res.headersSent) sendError(res, err, log);
      else res.destroy();
    });
  });

  let timer: NodeJS.Timeout | null = null;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    res.on("finish", () => {
      if (log) log(`${req.method ?? "?"} ${req.url ?? "?"} ${res.statusCode} ${Date.now() - started}ms`);
    });

    applyCors(req, res, allowOrigin);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    if (opts.site && req.method === "GET" && path === "/" && !url.search) {
      res.writeHead(302, { location: "/?mode=front&site=1" });
      res.end();
      return;
    }
    if (path === "/api/front") {
      requireMethod(req, ["GET", "POST"]);
      if (req.method === "GET") sendJson(res, 200, fronts.listing());
      else sendJson(res, 201, fronts.create(await readJson(req, 8192)));
      return;
    }
    const live = /^\/api\/front\/([A-Za-z0-9]{6})\/(join|command|control|start|state|leave)$/.exec(path);
    if (live) {
      const action = live[2];
      requireMethod(req, action === "state" ? ["GET"] : ["POST"]);
      const token = action === "join" ? "" : bearer(req);
      const payload = fronts.request(live[1], action, token, action === "state" ? {} : await readJson(req, 8192));
      const gzip = action === "state" && req.headers["accept-encoding"]?.split(",").some((v) => v.trim() === "gzip");
      sendJson(res, 200, payload, gzip);
      return;
    }
    if (
      opts.site &&
      req.method === "GET" &&
      (path === "/" || path === "/index.html" || /^\/assets\/[\w.-]+\.(js|css|webp|png|svg|woff2)$/.test(path))
    ) {
      const file = path === "/" ? "/index.html" : path;
      const mime: Record<string, string> = {
        ".html": "text/html",
        ".css": "text/css",
        ".js": "text/javascript",
        ".webp": "image/webp",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
      };
      const bytes = await readFile(join(opts.site, file)).catch(() => {
        throw notFound("Нет файла сборки");
      });
      res.writeHead(200, { "content-type": mime[extname(file)], "cache-control": "no-cache" });
      res.end(bytes);
      return;
    }

    if (path === "/api/health") {
      requireMethod(req, ["GET"]);
      sendJson(res, 200, {
        ok: true,
        rooms: manager.roomCount,
        now: manager.nowMs(),
        ...(opts.site ? { site: "cardboard-front" } : {}),
      });
      return;
    }

    if (path === "/api/rooms") {
      requireMethod(req, ["POST"]);
      const body = await readJson(req, maxBodyBytes);
      const created = manager.createRoom(body);
      sendJson(res, 201, {
        ...created,
        stateUrl: `/api/rooms/${created.summary.code}/state`,
      });
      return;
    }

    const route = parseRoomRoute(path);
    if (!route) throw notFound("Unknown route");

    switch (route.action) {
      case "join": {
        requireMethod(req, ["POST"]);
        await readJson(req, maxBodyBytes);
        const joined = manager.join(route.code);
        sendJson(res, 200, {
          ...joined,
          stateUrl: `/api/rooms/${joined.summary.code}/state`,
        });
        return;
      }
      case "state": {
        requireMethod(req, ["GET"]);
        const token = bearer(req);
        sendJson(res, 200, manager.snapshot(route.code, token));
        return;
      }
      case "plan": {
        requireMethod(req, ["PUT", "POST"]);
        const token = bearer(req);
        const body = await readJson(req, maxBodyBytes);
        sendJson(res, 200, manager.plan(route.code, token, body));
        return;
      }
      case "ready": {
        requireMethod(req, ["POST"]);
        const token = bearer(req);
        const body = await readJson(req, maxBodyBytes);
        sendJson(res, 200, manager.ready(route.code, token, body));
        return;
      }
      case "start": {
        requireMethod(req, ["POST"]);
        const token = bearer(req);
        await readJson(req, maxBodyBytes);
        sendJson(res, 200, manager.start(route.code, token));
        return;
      }
    }
  }

  return {
    server,
    manager,
    listen(port = DEFAULT_PORT, host = DEFAULT_HOST) {
      return new Promise<ListenResult>((resolve, reject) => {
        const onError = (err: Error): void => reject(err);
        server.once("error", onError);
        server.listen(port, host, () => {
          server.off("error", onError);
          const addr = server.address();
          if (addr === null || typeof addr === "string") {
            reject(new Error("Server did not bind a TCP port"));
            return;
          }
          timer = setInterval(() => {
            try {
              manager.sweep();
              fronts.sweep();
            } catch (err) {
              // Ошибка движка не должна убивать процесс: ход останется открытым, клиент увидит 500.
              if (log) log(`sweep failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
            }
          }, SWEEP_INTERVAL_MS);
          timer.unref();
          const shownHost = host.includes(":") ? `[${host}]` : host;
          resolve({ host, port: addr.port, url: `http://${shownHost}:${addr.port}` });
        });
      });
    },
    sweep(now?: number) {
      fronts.sweep(now);
      return manager.sweep(now);
    },
    async close() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (!server.listening) return;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

function parseRoomRoute(path: string): RoomRoute | null {
  const m = /^\/api\/rooms\/([A-Za-z0-9]{4,12})\/(join|state|plan|ready|start)$/.exec(path);
  if (!m) return null;
  return { code: normalizeCode(m[1]!), action: m[2] as RoomRoute["action"] };
}

function requireMethod(req: IncomingMessage, allowed: readonly string[]): void {
  const method = req.method ?? "";
  if (!allowed.includes(method)) throw methodNotAllowed(method, allowed);
}

function bearer(req: IncomingMessage): string {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header || !header.startsWith("Bearer ")) throw unauthorized();
  const token = header.slice("Bearer ".length).trim();
  if (token.length === 0) throw unauthorized();
  return token;
}

function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (over) {
        reject(tooLarge(limit));
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw.length === 0) {
        resolve({});
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        reject(badRequest("Body is not valid JSON"));
        return;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        reject(badRequest("Body must be a JSON object"));
        return;
      }
      resolve(parsed as Record<string, unknown>);
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown, gzip = false): void {
  const json = JSON.stringify(payload);
  const compressed = gzip && json.length > 2048;
  const body = compressed ? gzipSync(json, { level: 1 }) : json;
  res.writeHead(status, {
    ...(compressed ? { "content-encoding": "gzip" } : {}),
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendError(res: ServerResponse, err: unknown, log?: (line: string) => void): void {
  if (err instanceof RoomError) {
    sendJson(res, err.status, {
      error: { code: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) },
    });
    return;
  }
  if (log) log(`internal error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  sendJson(res, 500, { error: { code: "internal", message: "Internal server error" } });
}

function applyCors(req: IncomingMessage, res: ServerResponse, allowOrigin: (origin: string) => boolean): void {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || origin.length === 0) return;
  if (!allowOrigin(origin)) return;
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("vary", "origin");
  res.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS");
  res.setHeader("access-control-allow-headers", "authorization, content-type");
  res.setHeader("access-control-max-age", "600");
}

/** Локальный клиент: любая страница на localhost/127.0.0.1/::1, порт любой. */
export function isLocalOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}
