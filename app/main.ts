import ChessBoard from "./lib/chessboard/chessboard";
import Peer from "./lib/peer";
import { Chess, type Square } from "chess.js";

import "./main.css";

type Phase =
  | { kind: "loading" }
  | { kind: "waiting"; link: string }
  | { kind: "connecting" }
  | { kind: "playing" }
  | { kind: "reconnecting" }
  | { kind: "error" }
  | { kind: "gameOver"; result: string };

type Model = {
  phase: Phase;
  role: "host" | "guest";
  moves: string[];
  selected: string | null;
  pendingPromotion: { from: string; to: string } | null;
};

type Msg =
  | { type: "wsOpen"; id: string }
  | { type: "connect" }
  | { type: "data"; data: string }
  | { type: "reconnecting" }
  | { type: "reconnected" }
  | { type: "close" }
  | { type: "squareClick"; square: string }
  | { type: "promote"; piece: string }
  | { type: "share" }
  | { type: "reset" };

const MOVE_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

function colorOf(role: Model["role"]): "w" | "b" {
  return role === "host" ? "w" : "b";
}

function replay(moves: string[]): Chess {
  const game = new Chess();
  for (const move of moves) {
    game.move({
      from: move.slice(0, 2),
      to: move.slice(2, 4),
      promotion: move[4] || undefined,
    });
  }
  return game;
}

function gameOverResult(game: Chess, color: "w" | "b"): string | null {
  if (!game.isGameOver()) {
    return null;
  }
  if (game.isCheckmate()) {
    return game.turn() === color ? "You lost" : "You won";
  }
  if (game.isStalemate()) {
    return "Draw by stalemate";
  }
  if (game.isThreefoldRepetition()) {
    return "Draw by threefold repetition";
  }
  if (game.isInsufficientMaterial()) {
    return "Draw by insufficient material";
  }
  if (game.isDrawByFiftyMoves()) {
    return "Draw by 50-move rule";
  }
  return "Draw";
}

document.addEventListener("DOMContentLoaded", () => {
  const id = location.hash.slice(1);
  const role: Model["role"] = id === "" ? "host" : "guest";

  let model: Model = {
    phase: role === "host" ? { kind: "loading" } : { kind: "connecting" },
    role,
    moves: [],
    selected: null,
    pendingPromotion: null,
  };

  const peer = new Peer(id);
  const board = new ChessBoard("board", {
    orientation: colorOf(role),
    onSquareClick: (square) => {
      dispatch({ type: "squareClick", square });
    },
  });

  function dispatch(msg: Msg): void {
    model = update(model, msg);
    view(model);
  }

  function update(current: Model, msg: Msg): Model {
    switch (msg.type) {
      case "wsOpen": {
        if (current.phase.kind !== "loading") {
          return current;
        }
        return {
          ...current,
          phase: { kind: "waiting", link: location.href.split("#")[0] + "#" + msg.id },
        };
      }

      case "connect": {
        if (current.phase.kind === "error" || current.phase.kind === "gameOver") {
          return current;
        }
        return { ...current, phase: { kind: "playing" } };
      }

      case "reconnecting": {
        if (current.phase.kind !== "playing") {
          return current;
        }
        return { ...current, phase: { kind: "reconnecting" } };
      }

      case "reconnected": {
        if (current.phase.kind !== "reconnecting") {
          return current;
        }
        return { ...current, phase: { kind: "playing" } };
      }

      case "close": {
        if (current.phase.kind === "gameOver") {
          return current;
        }
        return {
          ...current,
          phase: { kind: "error" },
          selected: null,
          pendingPromotion: null,
        };
      }

      case "data": {
        if (current.phase.kind !== "playing" && current.phase.kind !== "reconnecting") {
          return current.phase.kind === "error"
            ? current
            : { ...current, phase: { kind: "error" }, selected: null, pendingPromotion: null };
        }
        const match = MOVE_PATTERN.exec(msg.data);
        const game = replay(current.moves);
        const myColor = colorOf(current.role);
        if (!match || game.isGameOver() || game.turn() === myColor) {
          return { ...current, phase: { kind: "error" }, selected: null, pendingPromotion: null };
        }
        try {
          game.move({ from: match[1], to: match[2], promotion: match[3] });
        } catch {
          return { ...current, phase: { kind: "error" }, selected: null, pendingPromotion: null };
        }
        const result = gameOverResult(game, myColor);
        return {
          ...current,
          phase: result ? { kind: "gameOver", result } : current.phase,
          moves: [...current.moves, msg.data],
          selected: null,
          pendingPromotion: null,
        };
      }

      case "squareClick": {
        if (current.phase.kind !== "playing" || current.pendingPromotion !== null) {
          return current;
        }
        const game = replay(current.moves);
        const myColor = colorOf(current.role);
        if (game.isGameOver() || game.turn() !== myColor) {
          return current.selected === null ? current : { ...current, selected: null };
        }

        if (current.selected === null) {
          if (game.moves({ square: msg.square as Square }).length > 0) {
            return { ...current, selected: msg.square };
          }
          return current;
        }

        if (msg.square === current.selected) {
          return { ...current, selected: null };
        }

        const clickedPiece = game.get(msg.square as Square);
        const selectedPiece = game.get(current.selected as Square);
        if (!selectedPiece) {
          return { ...current, selected: null };
        }

        if (clickedPiece && clickedPiece.color === selectedPiece.color) {
          return {
            ...current,
            selected: game.moves({ square: msg.square as Square }).length > 0 ? msg.square : null,
          };
        }

        const isLegal = game
          .moves({ square: current.selected as Square, verbose: true })
          .some((m) => m.to === msg.square);
        if (!isLegal) {
          return current;
        }

        if (selectedPiece.type === "p" && (msg.square[1] === "1" || msg.square[1] === "8")) {
          return {
            ...current,
            pendingPromotion: { from: current.selected, to: msg.square },
          };
        }

        const encoded = current.selected + msg.square;
        game.move({ from: current.selected, to: msg.square });
        peer.send(encoded);
        const result = gameOverResult(game, myColor);
        return {
          ...current,
          phase: result ? { kind: "gameOver", result } : current.phase,
          moves: [...current.moves, encoded],
          selected: null,
          pendingPromotion: null,
        };
      }

      case "promote": {
        if (current.phase.kind !== "playing" || current.pendingPromotion === null) {
          return current;
        }
        const { from, to } = current.pendingPromotion;
        const game = replay(current.moves);
        const myColor = colorOf(current.role);
        const encoded = from + to + msg.piece;
        game.move({ from, to, promotion: msg.piece });
        peer.send(encoded);
        const result = gameOverResult(game, myColor);
        return {
          ...current,
          phase: result ? { kind: "gameOver", result } : current.phase,
          moves: [...current.moves, encoded],
          selected: null,
          pendingPromotion: null,
        };
      }

      case "share": {
        if (current.phase.kind === "waiting" && typeof navigator.share === "function") {
          navigator.share({ title: "WebRTC Chess", url: current.phase.link }).catch(() => {});
        }
        return current;
      }

      case "reset": {
        location.assign(location.origin + location.pathname);
        return current;
      }
    }
  }

  function view(current: Model): void {
    const game = replay(current.moves);
    board.setPosition(game.fen());
    board.unselectAllSquares();
    if (current.selected !== null) {
      board.selectSquare(current.selected);
    }
    if (current.phase.kind === "playing" && current.pendingPromotion !== null) {
      board.askPromotion(colorOf(current.role), (piece) => {
        dispatch({ type: "promote", piece });
      });
    }

    const info = document.getElementById("info") as HTMLElement;
    const boardElement = document.getElementById("board") as HTMLElement;

    if (current.phase.kind === "playing") {
      info.classList.add("hidden");
      boardElement.classList.remove("blur");
      return;
    }

    let message: string | undefined;
    let link: string | undefined;
    let action: { label: string; onClick: () => void } | undefined;

    switch (current.phase.kind) {
      case "loading":
      case "connecting":
      case "reconnecting":
        break;
      case "waiting":
        message = "Start session by sharing link";
        link = current.phase.link;
        if (typeof navigator.share === "function") {
          action = { label: "Share", onClick: () => dispatch({ type: "share" }) };
        }
        break;
      case "error":
        message = "Something went wrong";
        action = { label: "Start afresh", onClick: () => dispatch({ type: "reset" }) };
        break;
      case "gameOver":
        message = current.phase.result;
        action = { label: "Play again", onClick: () => dispatch({ type: "reset" }) };
        break;
    }

    const spinner = document.getElementById("spinner") as HTMLElement;
    const messageElement = document.getElementById("message") as HTMLElement;
    const linkElement = document.getElementById("link") as HTMLElement;
    const actionElement = document.getElementById("action") as HTMLButtonElement;

    spinner.classList.toggle("hidden", Boolean(message));
    messageElement.textContent = message ?? "";
    messageElement.classList.toggle("hidden", !message);
    linkElement.textContent = link ?? "";
    linkElement.classList.toggle("hidden", !link);
    actionElement.textContent = action?.label ?? "";
    actionElement.onclick = action?.onClick ?? null;
    actionElement.classList.toggle("hidden", !action);

    info.classList.remove("hidden");
    boardElement.classList.add("blur");
  }

  peer.onWSOpen = (peerId) => {
    dispatch({ type: "wsOpen", id: peerId });
  };
  peer.onConnect = () => {
    dispatch({ type: "connect" });
  };
  peer.onData = (data) => {
    dispatch({ type: "data", data });
  };
  peer.onReconnecting = () => {
    dispatch({ type: "reconnecting" });
  };
  peer.onReconnected = () => {
    dispatch({ type: "reconnected" });
  };
  peer.onClose = () => {
    dispatch({ type: "close" });
  };

  view(model);
  peer.signal();
});
