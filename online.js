
/* =====================================
   CHESSKING V8 - ONLINE MULTIPLAYER
   FILE: online.js
===================================== */

(() => {
  "use strict";

  let socket = null;
  let connected = false;
  let matched = false;
  let roomId = null;
  let playerColor = null;
  let onlineGame = null;

  const $ = id => document.getElementById(id);

  function updateStatus(message) {
    if ($("onlineStatus")) {
      $("onlineStatus").textContent = message;
    }

    if (window.ChessKingUpdateOnlineStatus) {
      window.ChessKingUpdateOnlineStatus(message);
    }
  }

  function updatePlayerStatus(message) {
    if ($("playerStatus")) {
      $("playerStatus").textContent = message;
    }
  }

  function connectServer() {
    if (socket && connected) return;

    if (typeof io === "undefined") {
      updateStatus("Socket.IO library not loaded.");
      return;
    }

    // Set your deployed server URL here.
    const SERVER_URL = "https://YOUR-SERVER-URL";

    if (SERVER_URL.includes("YOUR-SERVER-URL")) {
      updateStatus("Online server has not been configured yet.");
      return;
    }

    socket = io(SERVER_URL, {
      transports: ["websocket", "polling"],
      reconnection: true,
      timeout: 10000
    });

    socket.on("connect", () => {
      connected = true;
      updateStatus("Connected. Finding opponent...");
    });

    socket.on("disconnect", () => {
      connected = false;
      matched = false;
      updateStatus("Disconnected from server.");
      updatePlayerStatus("Offline");
    });

    socket.on("connect_error", error => {
      updateStatus("Connection error: " + error.message);
    });

    socket.on("match-found", data => {
      roomId = data.roomId;
      playerColor = data.color;
      matched = true;

      onlineGame = new Chess();

      updateStatus(
        "Opponent found! You play " +
        (playerColor === "w" ? "White" : "Black")
      );

      updatePlayerStatus("Online match");

      if (window.Telegram?.WebApp) {
        window.Telegram.WebApp.HapticFeedback?.notificationOccurred("success");
      }
    });

    socket.on("move", data => {
      if (!onlineGame || !matched) return;

      if (typeof data.san === "string") {
        const move = onlineGame.move(data.san);

        if (move) {
          renderOnlineBoard();
          checkOnlineResult();
        }
      } else if (data.from && data.to) {
        const move = onlineGame.move({
          from: data.from,
          to: data.to,
          promotion: data.promotion || "q"
        });

        if (move) {
          renderOnlineBoard();
          checkOnlineResult();
        }
      }
    });

    socket.on("opponent-left", () => {
      matched = false;
      updateStatus("Opponent left the match.");
      updatePlayerStatus("Match ended");
    });

    socket.on("game-over", data => {
      matched = false;
      updateStatus(
        data && data.result
          ? "Game over: " + data.result
          : "Game over"
      );
    });
  }

  function findOpponent() {
    if (matched) {
      updateStatus("You are already in a match.");
      return;
    }

    connectServer();

    if (!socket || !connected) {
      updateStatus("Connecting to server...");
      return;
    }

    updateStatus("Searching for opponent...");

    socket.emit("find-match");
  }

  function renderOnlineBoard() {
    if (!onlineGame) return;

    const boardElement = $("chessBoard");

    if (!boardElement) return;

    boardElement.innerHTML = "";

    const pieces = {
      wk: "♔", wq: "♕", wr: "♖",
      wb: "♗", wn: "♘", wp: "♙",
      bk: "♚", bq: "♛", br: "♜",
      bb: "♝", bn: "♞", bp: "♟"
    };

    let position = onlineGame.board();

    if (playerColor === "b") {
      position = position.slice().reverse().map(row =>
        row.slice().reverse()
      );
    }

    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const square = document.createElement("div");

        square.className =
          "square " +
          ((row + col) % 2 === 0 ? "light" : "dark");

        const piece = position[row][col];

        if (piece) {
          const span = document.createElement("span");

          span.className =
            "piece " +
            (piece.color === "w"
              ? "white-piece"
              : "black-piece");

          span.textContent = pieces[piece.color + piece.type];

          square.appendChild(span);
        }

        boardElement.appendChild(square);
      }
    }

    if ($("moveStatus")) {
      $("moveStatus").textContent =
        "Move: " + Math.ceil(onlineGame.history().length / 2);
    }

    if ($("turnStatus")) {
      $("turnStatus").textContent =
        onlineGame.turn() === "w" ? "White" : "Black";
    }

    if ($("gameStatus")) {
      $("gameStatus").textContent =
        onlineGame.turn() === playerColor
          ? "Your turn"
          : "Opponent's turn";
    }
  }

  function makeOnlineMove(square) {
    if (!matched || !onlineGame || !socket) return;

    if (onlineGame.turn() !== playerColor) return;

    if (!window.onlineSelectedSquare) {
      const piece = onlineGame.get(square);

      if (piece && piece.color === playerColor) {
        window.onlineSelectedSquare = square;
        updateStatus("Piece selected: " + square);
      }

      return;
    }

    const move = onlineGame.move({
      from: window.onlineSelectedSquare,
      to: square,
      promotion: "q"
    });

    window.onlineSelectedSquare = null;

    if (!move) {
      updateStatus("Invalid move.");
      return;
    }

    socket.emit("make-move", {
      roomId: roomId,
      move: {
        from: move.from,
        to: move.to,
        promotion: move.promotion || "q"
      }
    });

    renderOnlineBoard();
    checkOnlineResult();
  }

  function checkOnlineResult() {
    if (!onlineGame || !onlineGame.game_over()) return;

    matched = false;

    if (onlineGame.in_checkmate()) {
      updateStatus(
        onlineGame.turn() !== playerColor
          ? "You win!"
          : "You lose!"
      );
    } else {
      updateStatus("Draw!");
    }
  }

  function leaveMatch() {
    if (socket && matched) {
      socket.emit("leave-match", { roomId });
    }

    matched = false;
    roomId = null;
    playerColor = null;
    onlineGame = null;

    window.onlineSelectedSquare = null;

    updateStatus("You left the match.");
    updatePlayerStatus("Ready");
  }

  window.ChessKingStartOnline = connectServer;
  window.ChessKingOnlineMove = makeOnlineMove;

  window.ChessKingOnline = {
    connectServer,
    findOpponent,
    leaveMatch,
    makeOnlineMove
  };

  if ($("findMatchBtn")) {
    $("findMatchBtn").addEventListener("click", findOpponent);
  }

  console.log("ChessKing V8 Online Module Loaded");

})();
