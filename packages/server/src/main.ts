// Запуск локальной комнаты: только localhost по умолчанию.
// Внешний адрес — осознанное действие: --host 0.0.0.0 --allow-external.
//
// Граница: комнаты и токены живут в памяти процесса. Перезапуск = пустой сервер.
//
// Движок: по умолчанию стратегический матч CRTS-009 (@cardboard/sim, src/strategy).
// --engine tactical включает маленький эталонный сценарий — запасной путь для проверки транспорта.

import { RoomManager } from "./manager.ts";
import { createRoomServer, DEFAULT_HOST, DEFAULT_PORT, isLocalOrigin } from "./server.ts";
import { createStrategicEngine } from "./strategic-adapter.ts";
import { createTacticalEngine } from "./tactical-adapter.ts";
import type { MatchEngine } from "./types.ts";

type EngineKind = "strategy" | "tactical";

interface CliOptions {
  port: number;
  host: string;
  allowExternal: boolean;
  engine: EngineKind;
}

function parseArgs(argv: readonly string[]): CliOptions {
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
    } else if (arg === "--allow-external") {
      allowExternal = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node src/main.ts [--port 4281] [--host 127.0.0.1] [--engine strategy|tactical] [--allow-external]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { port, host, allowExternal, engine };
}

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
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
    manager,
    allowOrigin: options.allowExternal ? () => true : isLocalOrigin,
    log: (line) => console.log(line),
  });

  const bound = await app.listen(options.port, options.host);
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

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
