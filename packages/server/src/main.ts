// Запуск локальной комнаты: только localhost по умолчанию.
// Внешний адрес — осознанное действие: --host 0.0.0.0 --allow-external.
//
// Граница: комнаты и токены живут в памяти процесса. Перезапуск = пустой сервер.
//
// Движок: по умолчанию стратегический матч CRTS-009 (@cardboard/sim, src/strategy).
// --engine tactical включает маленький эталонный сценарий — запасной путь для проверки транспорта.

import { RoomManager } from "./manager.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createRoomServer, DEFAULT_HOST, DEFAULT_PORT, isLocalOrigin } from "./server.ts";
import { createStrategicEngine } from "./strategic-adapter.ts";
import { createTacticalEngine } from "./tactical-adapter.ts";
import type { MatchEngine } from "./types.ts";

type EngineKind = "strategy" | "tactical";

interface CliOptions {
  site: boolean;
  open: boolean;
  port: number;
  host: string;
  allowExternal: boolean;
  engine: EngineKind;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let site = false;
  let open = false;
  let port = DEFAULT_PORT;
  let host = DEFAULT_HOST;
  let allowExternal = false;
  let engine: EngineKind = "strategy";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--port" || arg.startsWith("--port=")) {
      const value = arg.includes("=") ? arg.slice("--port=".length) : argv[++i];
      if (!value || !/^\d{1,5}$/.test(value) || Number(value) > 65535) {
        throw new Error("--port expects an integer 0..65535");
      }
      port = Number(value);
    } else if (arg === "--host" || arg.startsWith("--host=")) {
      const value = arg.includes("=") ? arg.slice("--host=".length) : argv[++i];
      if (!value) throw new Error("--host expects an address");
      host = value;
    } else if (arg === "--engine" || arg.startsWith("--engine=")) {
      const value = arg.includes("=") ? arg.slice("--engine=".length) : argv[++i];
      if (value !== "strategy" && value !== "tactical") throw new Error("--engine expects strategy or tactical");
      engine = value;
    } else if (arg === "--site") {
      site = true;
    } else if (arg === "--open") {
      open = true;
    } else if (arg === "--allow-external") {
      allowExternal = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node src/main.ts [--port 4281] [--host 127.0.0.1] [--engine strategy|tactical] [--allow-external] [--site] [--open]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { port, host, allowExternal, engine, site, open };
}

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

export async function launchServer(
  argv: readonly string[],
  siteFolder = fileURLToPath(new URL("../../../.play/front/", import.meta.url)),
): Promise<void> {
  const options = parseArgs(argv);
  if (!isLoopback(options.host) && !options.allowExternal) {
    console.error(
      `Refusing to bind ${options.host}: this server is for localhost playtests and has no accounts, TLS or abuse limits.\n` +
        "Pass --allow-external only if you understand that anyone who can reach the port can join rooms.",
    );
    process.exit(2);
  }

  const engine: MatchEngine<unknown, unknown, unknown> =
    options.engine === "tactical" ? createTacticalEngine() : createStrategicEngine();
  const manager = new RoomManager({ engine, now: Date.now });
  const app = createRoomServer({
    site: options.site ? siteFolder : undefined,
    manager,
    allowOrigin: options.allowExternal && !options.site ? () => true : isLocalOrigin,
    log: (line) => {
      if (!line.startsWith("GET /api/front/")) console.log(line);
    },
  });

  const bound = await app.listen(options.port, options.host);
  if (options.site) {
    const url = (bound.host === "0.0.0.0" ? `http://127.0.0.1:${bound.port}` : bound.url) + "/?mode=front&site=1";
    console.log("Общий фронт: " + url);
    if (options.open && process.platform === "win32") {
      const browser = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
        windowsHide: true,
        stdio: "ignore",
      });
      browser.on("error", () => console.warn("Откройте ссылку вручную."));
      browser.unref();
    }
  }
  console.log(`CardboardRTS room server: ${bound.url}`);
  console.log(
    options.engine === "tactical"
      ? "Engine: reference tactical scenario over @cardboard/sim (12 units per side, flat map)."
      : "Engine: strategic match over @cardboard/sim (economy, fog, victory). Bots use planStrategicBot from the shared sim.",
  );
  console.log("Memory boundary: rooms and seat tokens are lost when this process stops.");
  if (!isLoopback(options.host)) {
    console.warn("WARNING: listening on a non-loopback address. No auth accounts, TLS or rate limits.");
  }

  const shutdown = (): void => {
    void app.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.main ?? (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url))
  void launchServer(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
