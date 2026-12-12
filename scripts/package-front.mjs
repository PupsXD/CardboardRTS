// Standalone Node host. Package only the two builds, launchers, rules and license.
import { mkdir, mkdtemp, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = resolve(root, ".play");
await mkdir(dir, { recursive: true });
const dist = await mkdtemp(resolve(dir, "portable-"));
const scripts = resolve(dist, "scripts");
await build({ root: resolve(root, "packages/client"), build: { outDir: resolve(dist, "site"), emptyOutDir: false } });
await build({
  root,
  configFile: false,
  ssr: { noExternal: ["@cardboard/sim"] },
  build: {
    ssr: resolve(root, "packages/server/src/main.ts"),
    target: "node24",
    outDir: scripts,
    rolldownOptions: { output: { entryFileNames: "server.mjs" } },
  },
});
for (const name of ["Play-Front.cmd", "Play-Front-LAN.cmd", "scripts/play-front.mjs", "scripts/front-lan.mjs"])
  await copyFile(resolve(root, name), resolve(dist, name));
await copyFile(resolve(root, "node_modules/phaser/LICENSE.md"), resolve(dist, "Phaser-LICENSE.md"));
await writeFile(
  resolve(dist, "START.txt"),
  `CardboardRTS · Общий фронт

Распакуйте архив. На компьютере ведущего нужен Node.js 24 или новее.
Один компьютер: Play-Front.cmd или node scripts/play-front.mjs
Доверенная локальная сеть: Play-Front-LAN.cmd или node scripts/front-lan.mjs
Выберите адаптер своей сети. Для остальных игроков достаточно браузера.
Соберите группу, скопируйте ссылку и дождитесь друзей до начала общей игры.
По умолчанию одиночный запуск доступен только на этом компьютере.
Публичного сервиса у этой сборки нет. Данные матча живут до остановки сервера.
Для остановки нажмите Ctrl+C в окне запуска.

Вольные земли объединяют 36 независимых стран. Быстрый старт длится до 12 минут.
Можно выбрать лимит 5, 8, 12 или 20 минут. В «6 союзов по 6» победа общая.
Через 15 секунд без связи или 90 секунд без действий страну временно ведёт ИИ.
Кнопка «Вернуться» возвращает управление. Выход из боя освобождает место.
Нажмите Q или ✉ для переговоров. Через рынок можно обмениваться ресурсами.
Во вкладке «База» ищите новые залежи, которые обнаруживают каждые две минуты.

Сначала освойте топливо у базы и постройте электростанцию.
Склад увеличит груз. Богатые залежи у высот не истощаются.
Кнопка «?» в игре открывает правила и управление.
`,
  "utf8",
);
console.log("Сборка · " + dist);
if (process.platform === "win32") {
  const zip = resolve(dir, "CardboardRTS-Front.zip");
  execFileSync("tar.exe", ["-a", "-cf", zip, "-C", dist, "."], { windowsHide: true });
  console.log("Архив · " + zip);
}
