import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "node:net";

export async function playFront(host = "127.0.0.1", port = 4291) {
  const open = !process.argv.includes("--no-open");
  const origin = `http://${host}:${port}`;
  const url = origin + "/?mode=front&site=1";
  // A second double-click must not wipe a live build or reset an ongoing match.
  const occupied = await new Promise((ok, fail) => {
    const probe = createServer();
    probe.once("error", (err) => (err.code === "EADDRINUSE" ? ok(true) : fail(err)));
    probe.listen(port, host, () => probe.close(() => ok(false)));
  });
  if (occupied) {
    const status = await fetch(origin + "/api/health", { redirect: "error", signal: AbortSignal.timeout(2000) })
      .then((r) => r.json())
      .catch(() => null);
    if (status?.site !== "cardboard-front") throw Error("Порт " + port + " занят. Другие программы не остановлены.");
    console.log("Игра уже запущена · " + url);
    if (open && process.platform === "win32")
      spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { windowsHide: true, stdio: "ignore" }).unref();
    return;
  }
  if (Number(process.versions.node.split(".")[0]) < 24) throw Error("Нужен Node.js 24 или новее.");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const local = host === "127.0.0.1";
  const packed = existsSync(new URL("./server.mjs", import.meta.url));
  const outDir = packed ? resolve(root, "site") : resolve(root, ".play", local ? "front" : "front-lan");
  if (!packed) {
    const { build } = await import("vite");
    await build({ root: resolve(root, "packages/client"), build: { outDir, emptyOutDir: true } });
  }
  const { launchServer } = packed ? await import("./server.mjs") : await import("../packages/server/src/main.ts");
  await launchServer(
    [
      "--site",
      "--port",
      String(port),
      "--host",
      host,
      ...(local ? [] : ["--allow-external"]),
      ...(open ? ["--open"] : []),
    ],
    outDir,
  );
}
if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)))
  await playFront();
