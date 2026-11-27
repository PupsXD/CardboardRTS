// Токены мест и коды комнат. Только node:crypto, без внешних зависимостей.
// Токен живёт в памяти процесса и привязан к комнате; в ответах состояния его нет.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Без 0/O/1/I: код диктуют голосом и вводят руками. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const ROOM_CODE_LENGTH = 6;

export function newRoomCode(): string {
  let out = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

/** 256 бит энтропии, 43 символа base64url. */
export function newSeatToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Храним только отпечаток: утечка дампа памяти не выдаёт рабочие токены. */
export function tokenDigest(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export function digestMatches(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
