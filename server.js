
/* =====================================
   CHESSKING V8 - MULTIPLAYER SERVER
   FILE: server/server.js
===================================== */

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { Chess } = require("chess.js");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || "*",
    methods: ["GET", "POST"]
  }
});

app.use(express.json());

// GAME STORAGE
const waitingPlayers = [];
const games = new Map();
const playerRooms = new Map();

app.get("/", (req, res) => {
  res.send("♛ ChessKing V8 Server is running!");
});

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    game: "ChessKing V8"
  });
});

// REMOVE PLAYER FROM WAITING QUEUE
function removeFromQueue(socketId) {
  const index = waitingPlayers.indexOf(socketId);

  if (index !== -1) {
    waitingPlayers.splice(index, 1);
  }
}

// END GAME
function endGame(roomId, message) {
  const gameData = games.get(roomId);

  if (!gameData) return;

  io.to(roomId).emit("game-over", {
    result: message
  });

  for (const playerId of gameData.players) {
    playerRooms.delete(playerId);
  }

  games.delete(roomId);
}

// FIND OPPONENT
function findMatch(socket) {
  removeFromQueue(socket.id);

  if (playerRooms.has(socket.id)) {
    socket.emit("match-found", {
      roomId: playerRooms.get(socket.id),
      color: games.get(playerRooms.get(socket.id))
        ?.players[0] === socket.id ? "w" : "b"
    });

    return;
  }

  let opponentId = waitingPlayers.shift();

  while (
    opponentId &&
    (!io.sockets.sockets.has(opponentId) ||
      opponentId === socket.id)
  ) {
    opponentId = waitingPlayers.shift();
  }

  // NO OPPONENT
  if (!opponentId) {
    waitingPlayers.push(socket.id);

    socket.emit("queue-status", {
      message: "Waiting for opponent..."
    });

    return;
  }

  const roomId =
    "chess_" + Date.now() + "_" +
    Math.random().toString(36).slice(2, 8);

  const opponent = io.sockets.sockets.get(opponentId);

  if (!opponent) {
    waitingPlayers.push(socket.id);
    return;
  }

  const chess = new Chess();

  const gameData = {
    chess,
    players: [opponentId, socket.id],
    createdAt: Date.now()
  };

  games.set(roomId, gameData);

  playerRooms.set(opponentId, roomId);
  playerRooms.set(socket.id, roomId);

  opponent.join(roomId);
  socket.join(roomId);

  opponent.emit("match-found", {
    roomId,
    color: "w"
  });

  socket.emit("match-found", {
    roomId,
    color: "b"
  });

  console.log("Match created:", roomId);
}

// HANDLE PLAYER MOVE
function handleMove(socket, data) {
  if (!data || !data.roomId || !data.move) return;

  const roomId = data.roomId;
  const gameData = games.get(roomId);

  if (!gameData) return;

  if (!gameData.players.includes(socket.id)) return;

  const currentTurn = gameData.chess.turn();

  const expectedColor =
    gameData.players[0] === socket.id ? "w" : "b";

  if (currentTurn !== expectedColor) {
    socket.emit("move-error", {
      message: "Not your turn."
    });

    return;
  }

  let result;

  try {
    result = gameData.chess.move({
      from: data.move.from,
      to: data.move.to,
      promotion: data.move.promotion || "q"
    });
  } catch (error) {
    result = null;
  }

  if (!result) {
    socket.emit("move-error", {
      message: "Invalid move."
    });

    return;
  }

  // SEND MOVE TO OPPONENT
  socket.to(roomId).emit("move", {
    from: result.from,
    to: result.to,
    promotion: result.promotion || "q",
    san: result.san
  });

  // CHECK GAME RESULT
  if (gameData.chess.game_over()) {
    let message = "Draw";

    if (gameData.chess.in_checkmate()) {
      message = "Checkmate";
    } else if (gameData.chess.in_draw()) {
      message = "Draw";
    } else if (gameData.chess.in_stalemate()) {
      message = "Stalemate";
    }

    endGame(roomId, message);
  }
}

// LEAVE MATCH
function leaveMatch(socket) {
  removeFromQueue(socket.id);

  const roomId = playerRooms.get(socket.id);

  if (!roomId) return;

  const gameData = games.get(roomId);

  if (gameData) {
    socket.to(roomId).emit("opponent-left");

    for (const playerId of gameData.players) {
      playerRooms.delete(playerId);

      const player = io.sockets.sockets.get(playerId);

      if (player) {
        player.leave(roomId);
      }
    }

    games.delete(roomId);
  }

  socket.leave(roomId);

  console.log("Player left:", socket.id);
}

// SOCKET CONNECTION
io.on("connection", socket => {
  console.log("Player connected:", socket.id);

  socket.on("find-match", () => {
    findMatch(socket);
  });

  socket.on("make-move", data => {
    handleMove(socket, data);
  });

  socket.on("leave-match", () => {
    leaveMatch(socket);
  });

  socket.on("disconnect", () => {
    removeFromQueue(socket.id);

    const roomId = playerRooms.get(socket.id);

    if (roomId) {
      const gameData = games.get(roomId);

      if (gameData) {
        socket.to(roomId).emit("opponent-left");

        for (const playerId of gameData.players) {
          playerRooms.delete(playerId);
        }

        games.delete(roomId);
      }
    }

    console.log("Player disconnected:", socket.id);
  });
});

// START SERVER
server.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("♛ CHESSKING V8 SERVER");
  console.log("Server port:", PORT);
  console.log("Status: RUNNING");
  console.log("================================");
});
