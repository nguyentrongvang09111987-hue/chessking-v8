const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { Chess } = require("chess.js");

const app = express();
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GAME_URL = process.env.WEB_APP_URL;

// =====================================
// CORS - ALLOW TELEGRAM GAME
// =====================================
app.use((req, res, next) => {
  const allowedOrigin = "https://chessking-v8.onrender.com";

  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, X-Telegram-Init-Data"
  );
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

if (!process.env.DATABASE_URL) {
  throw new Error("Missing DATABASE_URL");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

app.use(express.json({ limit: "100kb" }));
app.use(express.static(__dirname));

const LEVELS = [
  { reward: 5 },
  { reward: 15 },
  { reward: 30 },
  { reward: 60 },
  { reward: 120 }
];

// =====================================
// DATABASE
// =====================================
async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      telegram_id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL DEFAULT '',
      token INTEGER NOT NULL DEFAULT 0,
      unlocked INTEGER NOT NULL DEFAULT 1,
      legacy_imported BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_sessions (
      id UUID PRIMARY KEY,
      telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
      level INTEGER NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS game_sessions_player_idx
    ON game_sessions (telegram_id, created_at DESC)
  `);

  console.log("ChessKing database ready");
}

// =====================================
// TELEGRAM AUTHENTICATION
// =====================================
function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) {
    throw new Error("Telegram authentication unavailable");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date"));

  if (!hash || !authDate) {
    throw new Error("Invalid Telegram data");
  }

  const now = Math.floor(Date.now() / 1000);

  if (now - authDate > 86400 || authDate > now + 60) {
    throw new Error("Telegram login expired");
  }

  const entries = [];

  for (const [key, value] of params.entries()) {
    if (key !== "hash") {
      entries.push(`${key}=${value}`);
    }
  }

  entries.sort();

  const dataCheckString = entries.join("\n");

  const secretKey = crypto
    .createHmac("sha256", "WebAppData")
    .update(BOT_TOKEN)
    .digest();

  const calculatedHash = crypto
    .createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const a = Buffer.from(calculatedHash, "hex");
  const b = Buffer.from(hash, "hex");

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Telegram signature invalid");
  }

  const userText = params.get("user");

  if (!userText) {
    throw new Error("Telegram user missing");
  }

  const user = JSON.parse(userText);

  if (!user.id) {
    throw new Error("Telegram ID missing");
  }

  return user;
}

function requireTelegram(req, res, next) {
  try {
    const initData = req.get("X-Telegram-Init-Data");
    req.telegramUser = verifyTelegramInitData(initData);
    next();
  } catch (error) {
    res.status(401).json({
      error: "Telegram authentication failed"
    });
  }
}

// =====================================
// PLAYER PROFILE
// =====================================
async function getOrCreatePlayer(user, db = pool) {
  const id = String(user.id);
  const name = user.first_name || "ChessKing Player";

  await db.query(
    `INSERT INTO players (telegram_id, first_name)
     VALUES ($1, $2)
     ON CONFLICT (telegram_id)
     DO UPDATE SET
       first_name = EXCLUDED.first_name,
       updated_at = NOW()`,
    [id, name]
  );

  const result = await db.query(
    `SELECT telegram_id, first_name, token,
            unlocked, legacy_imported
     FROM players
     WHERE telegram_id = $1`,
    [id]
  );

  return result.rows[0];
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      status: "online",
      game: "ChessKing V8 Boss AI",
      database: "connected",
      telegram: BOT_TOKEN ? "configured" : "not configured"
    });
  } catch (error) {
    console.error("Health error:", error);

    res.status(500).json({
      status: "error",
      database: "disconnected"
    });
  }
});
