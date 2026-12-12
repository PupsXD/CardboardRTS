import { playFront } from "./play-front.mjs";
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline/promises";

const choices = Object.entries(networkInterfaces()).flatMap(([name, items]) =>
  (items ?? [])
    .filter(
      (i) => !i.internal && i.family === "IPv4" && /^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(i.address),
    )
    .map((i) => ({ address: i.address, name })),
);
if (!choices.length) throw Error("Нет адреса локальной сети. Для игры на этом ПК откройте Play-Front.cmd.");
console.log("Выберите доверенную сеть. Другие устройства в ней смогут подключиться к игре.");
choices.forEach((v, i) => console.log(`${i + 1}. ${v.name}  ${v.address}`));
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const picked = choices[Number(await prompt.question("Номер сети (Enter для отмены) > ")) - 1];
prompt.close();
if (picked) await playFront(picked.address, 4293);
