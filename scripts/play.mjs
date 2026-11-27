#!/usr/bin/env node
// Запуск игры в один клик. Одна реализация для Play.cmd, Play-Online.cmd и `npm run play`.
//
// Что делает:
//   1. проверяет Node и установленные зависимости (ничего сам не устанавливает);
//   2. смотрит, свободны ли порты клиента и сервера комнат;
//   3. собирает клиент из текущих исходников в .play/dist (рабочий packages/client/dist не трогает);
//   4. поднимает статическую раздачу сборки (vite preview) и, в сетевом режиме, сервер комнат;
//   5. проверяет по HTTP, что страница, assets и (в сети) /api/health реально отвечают;
//   6. открывает браузер, если запуск ручной, и держит окно до Ctrl+C.
//
// Граница: процесс останавливает только то, что запустил сам. Занятый чужим приложением порт —
// понятная ошибка без убийства чужих процессов. Уже работающий наш клиент/сервер переиспользуется.

import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_DIR = path.join(REPO_ROOT, "packages", "client");
const SERVER_ENTRY = path.join(REPO_ROOT, "packages", "server", "src", "main.ts");
const WORK_DIR = path.join(REPO_ROOT, ".play");
const BUILD_DIR = path.join(WORK_DIR, "dist");
const LOG_DIR = path.join(WORK_DIR, "logs");
const RUNTIME_FILE = path.join(WORK_DIR, "runtime.json");
const VITE_BIN = path.join(REPO_ROOT, "node_modules", "vite", "bin", "vite.js");
const HOST = "127.0.0.1";
const REQUIRED_NODE_MAJOR = 24;
const DEFAULT_CLIENT_PORT = 5173;
const DEFAULT_SERVER_PORT = 4281;
/** Признак штатного приложения в HTML: контейнер игры из index.html. */
const CLIENT_MARKER = 'id="game"';

function usage() {
  return [
    "Запуск и остановка игры CardboardRTS.",
    "",
    "  node scripts/play.mjs              одиночная игра",
    "  node scripts/play.mjs --online     игра + сервер комнат 127.0.0.1:4281",
    "  node scripts/play.mjs --stop       остановить запущенные процессы CardboardRTS",
    "  node scripts/play.mjs --restart    перезапустить и пересобрать свежую версию",
    "",
    "Флаги:",
    "  --online             поднять сервер комнат вместе с клиентом",
    "  --stop               остановить клиент/сервер этого проекта и выйти",
    "  --restart            сначала остановить старые процессы проекта, затем пересобрать и запустить",
    "  --no-open            не открывать браузер (для автомата и проверок)",
    "  --client-port <n>    порт клиента (по умолчанию 5173)",
    "  --server-port <n>    порт сервера комнат (по умолчанию 4281)",
    "  --skip-build         не собирать клиент заново, если сборка в .play/dist уже есть",
    "  --timeout <ms>       сколько ждать готовности (по умолчанию 120000)",
    "  -h, --help           эта справка",
    "",
    "Остановка: Ctrl+C в окне запуска или двойной клик по Stop.cmd.",
  ].join("\n");
}

function portNumber(raw, flag) {
  const value = String(raw ?? "").trim();
  if (!/^\d{1,5}$/.test(value)) throw new Error(`${flag} ждёт номер порта, получено: ${raw ?? "(пусто)"}`);
  const port = Number(value);
  if (port < 1024 || port > 65535) throw new Error(`${flag}: порт ${port} вне диапазона 1024..65535`);
  return port;
}

function positiveInt(raw, flag) {
  const value = String(raw ?? "").trim();
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new Error(`${flag} ждёт положительное целое, получено: ${raw ?? "(пусто)"}`);
  return Number(value);
}

function parseArgs(argv) {
  const opts = {
    online: false,
    stop: false,
    restart: false,
    open: true,
    clientPort: DEFAULT_CLIENT_PORT,
    serverPort: DEFAULT_SERVER_PORT,
    skipBuild: false,
    timeoutMs: 120_000,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.indexOf("=");
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : null;
    const next = (name) => {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`${name} ждёт значение`);
      return value;
    };
    switch (flag) {
      case "--online":
        opts.online = true;
        break;
      case "--stop":
        opts.stop = true;
        break;
      case "--restart":
        opts.restart = true;
        break;
      case "--no-open":
        opts.open = false;
        break;
      case "--skip-build":
        opts.skipBuild = true;
        break;
      case "--client-port":
        opts.clientPort = portNumber(next(flag), flag);
        break;
      case "--server-port":
        opts.serverPort = portNumber(next(flag), flag);
        break;
      case "--timeout":
        opts.timeoutMs = positiveInt(next(flag), flag);
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`Неизвестный аргумент: ${raw}\n\n${usage()}`);
    }
  }
  if (opts.online && opts.clientPort === opts.serverPort) {
    throw new Error("Порт клиента и порт сервера комнат должны различаться.");
  }
  return opts;
}

// ------------------------------------------------------------------ процессы

/** Дочерние процессы этого запуска. Только их мы имеем право останавливать. */
const owned = [];
const ownedMeta = [];
/** Окно держим живым этим таймером: убираем его только в штатной остановке. */
let keepAlive = null;
let stopping = false;
let stoppingUp = false;
let runtimeWritten = false;

function writeRuntimeState(clientPort, serverPort) {
  mkdirSync(WORK_DIR, { recursive: true });
  const payload = {
    launcherPid: process.pid,
    repoRoot: REPO_ROOT,
    clientPort,
    serverPort,
    startedAt: new Date().toISOString(),
    children: ownedMeta.filter((entry) => entry.pid > 0),
  };
  writeFileSync(RUNTIME_FILE, JSON.stringify(payload, null, 2), "utf8");
  runtimeWritten = true;
}

function clearRuntimeState() {
  if (!runtimeWritten) return;
  runtimeWritten = false;
  try {
    if (existsSync(RUNTIME_FILE)) {
      const raw = JSON.parse(readFileSync(RUNTIME_FILE, "utf8"));
      if (raw?.launcherPid === process.pid) rmSync(RUNTIME_FILE, { force: true });
    }
  } catch {
    // файл уже удалён или занят
  }
}

function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  if (process.platform === "win32") {
    const res = spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return res.status === 0;
  }
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

function isRepoGameCommand(cmd) {
  if (!cmd) return false;
  const norm = cmd.toLowerCase().replaceAll("\\", "/");
  const rootNorm = REPO_ROOT.toLowerCase().replaceAll("\\", "/");
  if (!norm.includes(rootNorm)) return false;
  return (
    norm.includes("vite/bin/vite.js") ||
    norm.includes("packages/server/src/main.ts") ||
    norm.includes("scripts/play.mjs")
  );
}

/** Ищет процессы именно этого проекта (по runtime.json и портам клиента/сервера) и безопасно останавливает их. */
function stopProjectProcesses(clientPort, serverPort) {
  const candidates = new Set();
  if (existsSync(RUNTIME_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(RUNTIME_FILE, "utf8"));
      if (Number.isInteger(saved?.launcherPid)) candidates.add(saved.launcherPid);
      for (const child of saved?.children ?? []) {
        if (Number.isInteger(child?.pid)) candidates.add(child.pid);
      }
      if (Number.isInteger(saved?.clientPort)) clientPort = saved.clientPort;
      if (Number.isInteger(saved?.serverPort)) serverPort = saved.serverPort;
    } catch {
      // повреждённый runtime.json просто очистим ниже
    }
  }

  const stopped = [];
  if (process.platform === "win32") {
    const ports = [...new Set([clientPort, serverPort, DEFAULT_CLIENT_PORT, DEFAULT_SERVER_PORT])];
    const ps = [
      `$ports = @(${ports.join(",")})`,
      `$cand = New-Object System.Collections.Generic.HashSet[int]`,
      ...([...candidates].map((pid) => `[void]$cand.Add(${pid})`)),
      `$conns = Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue`,
      `foreach ($c in $conns) { if ($c.OwningProcess -gt 0) { [void]$cand.Add([int]$c.OwningProcess) } }`,
      `$out = @()`,
      `foreach ($pidVal in $cand) {`,
      `  if ($pidVal -eq ${process.pid}) { continue }`,
      `  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$pidVal" -ErrorAction SilentlyContinue`,
      `  if ($p) { $out += [PSCustomObject]@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; cmd = [string]$p.CommandLine } }`,
      `}`,
      `$out | ConvertTo-Json -Compress`,
    ].join("; ");
    const res = spawnSync("powershell", ["-NoProfile", "-Command", ps], {
      windowsHide: true,
      encoding: "utf8",
    });
    const raw = (res.stdout ?? "").trim();
    let list = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        list = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        list = [];
      }
    }
    const toKill = new Map();
    for (const item of list) {
      if (item && isRepoGameCommand(item.cmd)) {
        toKill.set(item.pid, item.cmd);
        if (item.ppid > 0 && item.ppid !== process.pid) {
          const pCheck = spawnSync(
            "powershell",
            ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${item.ppid}" -ErrorAction SilentlyContinue).CommandLine`],
            { windowsHide: true, encoding: "utf8" },
          );
          const parentCmd = (pCheck.stdout ?? "").trim();
          if (isRepoGameCommand(parentCmd)) toKill.set(item.ppid, parentCmd);
        }
      }
    }
    for (const [pid, cmd] of toKill) {
      if (killPidTree(pid)) {
        const label = cmd.toLowerCase().includes("vite")
          ? "клиент (vite preview)"
          : cmd.toLowerCase().includes("server")
            ? "сервер комнат"
            : "окно запуска (play.mjs)";
        stopped.push({ pid, label });
      }
    }
  } else {
    for (const pid of candidates) {
      if (pid === process.pid) continue;
      const res = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
      const cmd = (res.stdout ?? "").trim();
      if (isRepoGameCommand(cmd) && killPidTree(pid)) stopped.push({ pid, label: "процесс CardboardRTS" });
    }
  }

  try {
    rmSync(RUNTIME_FILE, { force: true });
  } catch {
    // не страшно
  }
  return stopped;
}

function killOwned(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (!pid) return;
  killPidTree(pid);
}

function shutdown(code, note) {
  if (stoppingUp) return;
  stoppingUp = true;
  stopping = true;
  if (note) console.log(note);
  for (const child of owned.slice().reverse()) killOwned(child);
  clearRuntimeState();
  if (keepAlive) clearInterval(keepAlive);
  process.exitCode = code;
  // Страховка: если какой-то поток/канал держит событийный цикл, всё равно выходим.
  setTimeout(() => process.exit(code), 1500).unref();
}

/** Запуск фонового дочернего процесса без окна: вывод в .play/logs и кратко в консоль. */
function startOwned(name, args, options = {}) {
  mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, `${options.logName ?? name}.log`);
  const sink = createWriteStream(logFile, { flags: "w" });
  const child = spawn(process.execPath, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  owned.push(child);
  ownedMeta.push({ name, pid: child.pid ?? 0 });

  const prefix = `[${name}]`;
  let echoed = 0;
  const forward = (chunk) => {
    const text = chunk.toString();
    sink.write(text);
    if (echoed > 12) return;
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (echoed > 12) {
        console.log(`${prefix} … дальше только в ${path.relative(REPO_ROOT, logFile)}`);
        break;
      }
      console.log(`${prefix} ${line}`);
      echoed++;
    }
    if (echoed > 12) console.log(`${prefix} … дальше только в ${path.relative(REPO_ROOT, logFile)}`);
  };
  child.stdout.on("data", forward);
  child.stderr.on("data", forward);
  child.on("exit", (code, signal) => {
    sink.end();
    if (stopping) return;
    const reason = signal ? `сигнал ${signal}` : `код ${code}`;
    console.error(`\n${prefix} процесс завершился (${reason}). Лог: ${path.relative(REPO_ROOT, logFile)}`);
    shutdown(1, "Останавливаю остальные процессы, запущенные этим окном.");
  });
  child.on("error", (err) => {
    if (stopping) return;
    console.error(`\n${prefix} не запустился: ${err.message}`);
    shutdown(1, null);
  });
  return child;
}

/** Сборка клиента: ждём окончания, вывод пишем в лог и показываем только при ошибке. */
function buildClient() {
  return new Promise((resolve, reject) => {
    mkdirSync(LOG_DIR, { recursive: true });
    const logFile = path.join(LOG_DIR, "build.log");
    const sink = createWriteStream(logFile, { flags: "w" });
    const child = spawn(
      process.execPath,
      [VITE_BIN, "build", "--outDir", BUILD_DIR, "--emptyOutDir", "--logLevel", "info"],
      { cwd: CLIENT_DIR, env: process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let tail = "";
    const collect = (chunk) => {
      const text = chunk.toString();
      sink.write(text);
      tail = (tail + text).slice(-4000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (err) => {
      sink.end();
      reject(new Error(`Сборка клиента не запустилась: ${err.message}`));
    });
    child.on("exit", (code, signal) => {
      sink.end();
      if (code === 0 && existsSync(path.join(BUILD_DIR, "index.html"))) return resolve();
      const reason = signal ? `сигнал ${signal}` : `код ${code}`;
      reject(new Error(`Сборка клиента не удалась (${reason}). Лог: ${path.relative(REPO_ROOT, logFile)}\n${tail.trim()}`));
    });
  });
}

// ------------------------------------------------------------------ проверки портов

function portIsOpen(port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    const done = (result) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function get(url, timeoutMs = 5000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "*/*" } });
  const body = await res.text();
  return { status: res.status, ok: res.ok, body };
}

/** "free" — порт никто не слушает; "app" — отвечает наше приложение; "foreign" — что-то чужое. */
async function probeClient(port) {
  if (!(await portIsOpen(port))) return "free";
  try {
    const res = await get(`http://${HOST}:${port}/`);
    if (res.ok && res.body.includes(CLIENT_MARKER)) return "app";
  } catch {
    // порт слушают, но HTTP не ответил — считаем чужим
  }
  return "foreign";
}

async function probeServer(port) {
  if (!(await portIsOpen(port))) return "free";
  try {
    const res = await get(`http://${HOST}:${port}/api/health`);
    if (res.ok) {
      const parsed = JSON.parse(res.body);
      if (parsed && parsed.ok === true) return "app";
    }
  } catch {
    // не наш сервер
  }
  return "foreign";
}

async function clientReady(port, checkAssets) {
  const res = await get(`http://${HOST}:${port}/`);
  if (!res.ok || !res.body.includes(CLIENT_MARKER)) return false;
  if (!checkAssets) return true;
  const assets = [...res.body.matchAll(/(?:src|href)="(\/[^"]+)"/g)]
    .map((match) => match[1])
    .filter((url) => url !== "/" && !url.startsWith("/api"))
    .slice(0, 2);
  for (const asset of assets) {
    const assetRes = await get(`http://${HOST}:${port}${asset}`, 15000);
    if (!assetRes.ok || assetRes.body.length === 0) return false;
  }
  return true;
}

async function serverReady(port) {
  const res = await get(`http://${HOST}:${port}/api/health`);
  if (!res.ok) return false;
  const parsed = JSON.parse(res.body);
  return Boolean(parsed && parsed.ok === true);
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    if (stoppingUp) throw new Error("Запуск отменён.");
    try {
      if (await check()) return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(`${label}: не дождался готовности за ${Math.round(timeoutMs / 1000)} с. ${lastError}`.trim());
}

// ------------------------------------------------------------------ среда

function checkEnvironment() {
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(major) || major < REQUIRED_NODE_MAJOR) {
    throw new Error(
      `Нужен Node ${REQUIRED_NODE_MAJOR}+, а запущен ${process.version}.\n` +
        `Поставьте Node ${REQUIRED_NODE_MAJOR}+ с https://nodejs.org и запустите файл снова.`,
    );
  }
  const missing = [];
  if (!existsSync(VITE_BIN)) missing.push("vite");
  if (!existsSync(path.join(REPO_ROOT, "node_modules", "phaser"))) missing.push("phaser");
  if (missing.length > 0) {
    throw new Error(
      `Не установлены зависимости: ${missing.join(", ")}.\n` +
        `В корне проекта один раз выполните: npm install\nПапка проекта: ${REPO_ROOT}`,
    );
  }
}

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    console.log(`Браузер не открылся автоматически. Откройте вручную: ${url}`);
  }
}

// ------------------------------------------------------------------ основной сценарий

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    return;
  }

  if (opts.stop) {
    const stopped = stopProjectProcesses(opts.clientPort, opts.serverPort);
    if (stopped.length === 0) {
      console.log(`CardboardRTS не запущен — порты ${opts.clientPort} и ${opts.serverPort} свободны.`);
    } else {
      console.log("Остановлены процессы CardboardRTS:");
      for (const item of stopped) console.log(`  - ${item.label} (PID ${item.pid})`);
    }
    return;
  }

  if (opts.restart) {
    const stopped = stopProjectProcesses(opts.clientPort, opts.serverPort);
    if (stopped.length > 0) {
      console.log(`Остановлено прежних процессов CardboardRTS: ${stopped.length}.`);
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  checkEnvironment();

  console.log(opts.online ? "CardboardRTS: игра + сервер комнат." : "CardboardRTS: одиночная игра.");
  console.log(`Папка проекта: ${REPO_ROOT}`);

  // 1. Порты: сначала выясняем, свободны ли, чтобы не собирать клиент впустую при чужом порте.
  const clientState = await probeClient(opts.clientPort);
  if (clientState === "foreign") {
    throw new Error(
      `Порт ${opts.clientPort} занят другим приложением, а не этой игрой.\n` +
        "Ничего не останавливаю. Освободите порт или запустите с другим: --client-port <номер>.",
    );
  }
  let serverState = "off";
  if (opts.online) {
    serverState = await probeServer(opts.serverPort);
    if (serverState === "foreign") {
      throw new Error(
        `Порт ${opts.serverPort} занят другим приложением, а не сервером комнат CardboardRTS.\n` +
          "Ничего не останавливаю. Освободите порт или запустите с другим: --server-port <номер>.",
      );
    }
  }

  // 2. Клиент: уже работающий переиспользуем и рабочие файлы не трогаем.
  const clientUrl = `http://${HOST}:${opts.clientPort}/`;
  const reuseClient = clientState === "app";
  if (reuseClient) {
    console.log(`Клиент уже запущен на ${clientUrl} — переиспользую, второй не поднимаю.`);
  } else {
    const haveBuild = existsSync(path.join(BUILD_DIR, "index.html"));
    if (opts.skipBuild && haveBuild) {
      console.log(`Сборка уже есть в ${path.relative(REPO_ROOT, BUILD_DIR)} — собирать не буду (--skip-build).`);
    } else {
      console.log("Собираю клиент из текущих исходников…");
      await buildClient();
      console.log(`Сборка готова: ${path.relative(REPO_ROOT, BUILD_DIR)}`);
    }
    startOwned(
      "клиент",
      [
        VITE_BIN,
        "preview",
        "--host",
        HOST,
        "--port",
        String(opts.clientPort),
        "--strictPort",
        "--outDir",
        BUILD_DIR,
        "--logLevel",
        "warn",
      ],
      { cwd: CLIENT_DIR, logName: "client" },
    );
  }

  // 3. Сервер комнат: только в сетевом режиме и только свой экземпляр.
  const serverUrl = `http://${HOST}:${opts.serverPort}`;
  if (opts.online) {
    if (serverState === "app") {
      console.log(`Сервер комнат уже слушает ${serverUrl} — переиспользую.`);
    } else {
      startOwned("сервер", [SERVER_ENTRY, "--port", String(opts.serverPort), "--host", HOST], {
        cwd: REPO_ROOT,
        logName: "server",
      });
    }
  } else if (serverState === "app") {
    console.log(`Рядом уже работает сервер комнат ${serverUrl}: сетевая игра доступна.`);
  }

  // 4. Успех показываем только после фактической проверки по HTTP.
  await waitFor(() => clientReady(opts.clientPort, !reuseClient), opts.timeoutMs, "Клиент");
  if (opts.online) {
    await waitFor(() => serverReady(opts.serverPort), opts.timeoutMs, "Сервер комнат");
  }
  if (owned.length > 0) writeRuntimeState(opts.clientPort, opts.serverPort);

  console.log("");
  console.log(`Готово. Игра: ${clientUrl}`);
  if (opts.online) {
    console.log(`Сервер комнат: ${serverUrl} (адрес в меню игры уже такой)`);
    console.log("Сетевая партия: «Создать комнату»; второй игрок открывает тот же адрес и входит по коду.");
  } else {
    console.log("Сетевая игра в этом режиме не поднимается (для неё есть Play-Online.cmd).");
  }
  console.log(`Логи: ${path.relative(REPO_ROOT, LOG_DIR)}`);
  console.log("Остановить: Ctrl+C в этом окне, закрытие окна или двойной клик по Stop.cmd.");
  console.log("");

  if (opts.open) openBrowser(clientUrl);

  // Держим окно живым, пока не нажмут Ctrl+C или не упадёт наш процесс.
  // Таймер не даёт событийному циклу завершиться; штатная остановка его снимает.
  keepAlive = setInterval(() => {}, 60_000);
  await new Promise(() => {});
}

process.on("SIGINT", () => shutdown(0, "\nОстанавливаю процессы, запущенные этим окном…"));
process.on("SIGTERM", () => shutdown(0, "\nОстанавливаю процессы, запущенные этим окном…"));
process.on("SIGBREAK", () => shutdown(0, "\nОкно закрывается — останавливаю процессы…"));
process.on("SIGHUP", () => shutdown(0, "\nОкно закрывается — останавливаю процессы…"));
process.on("exit", () => {
  for (const child of owned.slice().reverse()) killOwned(child);
  clearRuntimeState();
});
process.on("uncaughtException", (err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  shutdown(1, null);
});

main().then(
  () => {
    if (!stoppingUp) shutdown(process.exitCode ?? 0, null);
  },
  (err) => {
    console.error("\n" + (err instanceof Error ? err.message : String(err)));
    shutdown(1, null);
  },
);
