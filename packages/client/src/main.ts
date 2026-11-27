import Phaser from "phaser";
import { BattleScene } from "./BattleScene";
import { StrategyScene } from "./strategy/StrategyScene";
import { createRoom, joinRoom, loadRoom, normalizeServerUrl, roomState, saveRoom } from "./strategy/netRoom";
import type { RoomHandles, RoomSnapshot } from "./strategy/netRoom";
import { DEFAULT_SERVER, setupFromRoom, showRoomLobby, showStartScreen, setupFromParams, hideStartScreen } from "./startScreen";
import type { StrategySetup } from "./strategy/session";

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: "game",
  backgroundColor: "#2a2017",
  scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
  scene: [],
  render: { antialias: true },
});

game.scene.add("strategy", StrategyScene, false);
game.scene.add("battle", BattleScene, false);

const startBattle = () => {
  game.scene.stop("strategy");
  if (!game.scene.isActive("battle")) game.scene.start("battle");
};

const startNet = (handles: RoomHandles, snapshot: RoomSnapshot) => {
  game.scene.stop("strategy");
  game.scene.stop("battle");
  hideStartScreen();
  game.scene.start("strategy", { setup: setupFromRoom(snapshot), net: { handles, snapshot } });
};

const menuHandlers = {
  onStartStrategy: (setup: StrategySetup) => game.scene.start("strategy", { setup }),
  onStartBattle: startBattle,
  onStartNet: startNet,
};

const openMenu = (notice?: string) => {
  game.scene.stop("strategy");
  game.scene.stop("battle");
  showStartScreen(menuHandlers, notice);
};

(window as unknown as { __showMenu: (notice?: string) => void }).__showMenu = openMenu;

/** Вход в комнату из адресной строки: ?mode=net&room=CODE[&server=...] или ?mode=net&create=1&players=2. */
async function openNetFromParams(params: URLSearchParams): Promise<void> {
  const server = normalizeServerUrl(params.get("server") ?? DEFAULT_SERVER);
  const code = params.get("room")?.trim();
  try {
    if (code) {
      const saved = loadRoom(code);
      const handles = saved && saved.server === server ? saved : await joinRoom(server, code);
      saveRoom(handles);
      const snapshot = await roomState(handles);
      if (snapshot.phase !== "lobby" && snapshot.view) startNet(handles, snapshot);
      else showRoomLobby(handles, menuHandlers, snapshot);
      return;
    }
    if (params.get("create") === "1") {
      const handles = await createRoom(server, {
        expectedPlayers: Math.max(2, Math.min(8, Number(params.get("players")) || 2)),
        botsFill: params.get("bots") === "1",
        planSeconds: Math.max(10, Math.min(600, Number(params.get("seconds")) || 60)),
      });
      saveRoom(handles);
      showRoomLobby(handles, menuHandlers);
      return;
    }
  } catch (err) {
    openMenu(err instanceof Error ? err.message : String(err));
    return;
  }
  openMenu();
}

const params = new URLSearchParams(window.location.search);
if (params.get("mode") === "battle") {
  startBattle();
} else if (params.get("mode") === "strategy") {
  game.scene.start("strategy", { setup: setupFromParams(params) });
} else if (params.get("mode") === "net") {
  void openNetFromParams(params);
} else {
  openMenu();
}

// Для отладки и замеров из консоли браузера.
(window as unknown as { __game: Phaser.Game }).__game = game;
