
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// Phục vụ các file giao diện ChessKing
app.use(express.static(__dirname));

// Mở trang game
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Kiểm tra server
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    game: "ChessKing V8 Boss AI"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("CHESSKING V8 - BOSS AI");
  console.log("Server port:", PORT);
  console.log("Status: RUNNING");
  console.log("================================");
});
