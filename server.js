
/* =========================================
   CHESSKING V8 - PREMIUM 3D
   SERVER.JS - TELEGRAM + POSTGRESQL
========================================= */

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { Chess } = require("chess.js");

const app = express();

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GAME_URL = process.env.WEB_APP_URL;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

const LEVELS = [
  { reward: 5 },
  { reward: 15 },
  { reward: 30 },
  { reward: 60 },
  { reward: 120 }
];

app.use(express.json({ limit: "100kb" }));
app.use(express.static(__dirname));

/* =========================================
   DATABASE
========================================= */

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      telegram_id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL DEFAULT '',
      token INTEGER NOT NULL DEFAULT 0,
      unlocked INTEGER NOT NULL DEFAULT 1,
      legacy_imported BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_sessions (
      id UUID PRIMARY KEY,
      telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
      level INTEGER NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  console.log("ChessKing database ready");
}

/* =========================================
   TELEGRAM AUTHENTICATION
========================================= */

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

  if (
    a.length !== b.length ||
    !crypto.timingSafeEqual(a, b)
  ) {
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
    req.telegramUser = verifyTelegramInitData(
      req.get("X-Telegram-Init-Data")
    );

    next();
  } catch (error) {
    res.status(401).json({
      error: "Telegram authentication failed"
    });
  }
}

/* =========================================
   PLAYER PROFILE
========================================= */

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
    res.status(500).json({
      status: "error",
      database: "disconnected"
    });
  }
});

app.get("/api/profile", requireTelegram, async (req, res) => {
  try {
    const player = await getOrCreatePlayer(req.telegramUser);

    res.json({
      token: player.token,
      unlocked: player.unlocked,
      firstName: player.first_name,
      legacyImported: player.legacy_imported
    });
  } catch (error) {
    console.error("Profile error:", error);
    res.status(500).json({
      error: "Could not load profile"
    });
  }
});

/* =========================================
   IMPORT OLD TOKEN - ONCE ONLY
========================================= */

app.post(
  "/api/profile/import-legacy",
  requireTelegram,
  async (req, res) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const id = String(req.telegramUser.id);

      await getOrCreatePlayer(req.telegramUser, client);

      const result = await client.query(
        `SELECT token, legacy_imported
         FROM players
         WHERE telegram_id = $1
         FOR UPDATE`,
        [id]
      );

      const player = result.rows[0];

      if (player.legacy_imported) {
        await client.query("COMMIT");

        return res.json({
          success: true,
          imported: false,
          token: player.token
        });
      }

      const legacyToken = Math.max(
        0,
        Math.min(
          5,
          Math.floor(Number(req.body.legacyToken) || 0)
        )
      );

      const updated = await client.query(
        `UPDATE players
         SET token = token + $1,
             legacy_imported = TRUE,
             updated_at = NOW()
         WHERE telegram_id = $2
         RETURNING token`,
        [legacyToken, id]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        imported: true,
        token: updated.rows[0].token
      });

    } catch (error) {
      await client.query("ROLLBACK");

      console.error("Import error:", error);

      res.status(500).json({
        error: "Token import failed"
      });

    } finally {
      client.release();
    }
  }
);

/* =========================================
   START GAME
========================================= */

app.post("/api/game/start", requireTelegram, async (req, res) => {
  try {
    const level = Number(req.body.level);

    if (!Number.isInteger(level) || level < 1 || level > 5) {
      return res.status(400).json({
        error: "Invalid level"
      });
    }

    const player = await getOrCreatePlayer(req.telegramUser);

    if (level > player.unlocked) {
      return res.status(403).json({
        error: "Level locked"
      });
    }

    const sessionId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO game_sessions
       (id, telegram_id, level)
       VALUES ($1, $2, $3)`,
      [
        sessionId,
        String(req.telegramUser.id),
        level
      ]
    );

    res.json({ sessionId });

  } catch (error) {
    console.error("Start game error:", error);

    res.status(500).json({
      error: "Could not start game"
    });
  }
});

/* =========================================
   VERIFY GAME AND REWARD
========================================= */

app.post("/api/game/finish", requireTelegram, async (req, res) => {
  const client = await pool.connect();

  try {
    const sessionId = req.body.sessionId;
    const moves = req.body.moves;

    if (
      typeof sessionId !== "string" ||
      !Array.isArray(moves) ||
      moves.length < 2 ||
      moves.length > 500
    ) {
      return res.status(400).json({
        error: "Invalid game result"
      });
    }

    await client.query("BEGIN");

    const id = String(req.telegramUser.id);

    const sessionResult = await client.query(
      `SELECT *
       FROM game_sessions
       WHERE id = $1
         AND telegram_id = $2
       FOR UPDATE`,
      [sessionId, id]
    );

    const session = sessionResult.rows[0];

    if (!session || session.completed) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "Game session invalid or already completed"
      });
    }

    const playerResult = await client.query(
      `SELECT *
       FROM players
       WHERE telegram_id = $1
       FOR UPDATE`,
      [id]
    );

    const player = playerResult.rows[0];

    if (!player || session.level > player.unlocked) {
      await client.query("ROLLBACK");

      return res.status(403).json({
        error: "Level locked"
      });
    }

    // Replay every move on the server.
    const chess = new Chess();

    for (let i = 0; i < moves.length; i++) {
      const item = moves[i];

      if (
        !item ||
        typeof item.from !== "string" ||
        typeof item.to !== "string"
      ) {
        throw new Error("Invalid move data");
      }

      if (chess.isGameOver()) {
        throw new Error("Moves after game end");
      }

      const move = chess.move({
        from: item.from,
        to: item.to,
        ...(item.promotion
          ? { promotion: item.promotion }
          : {})
      });

      if (!move) {
        throw new Error("Illegal chess move");
      }
    }

    // Player must win by checkmate.
    // This version verifies standard alternating chess moves.
    if (!chess.isCheckmate() || chess.turn() !== "b") {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "A valid player victory was not found"
      });
    }

    const reward = LEVELS[session.level - 1].reward;

    const newUnlocked = Math.min(
      5,
      Math.max(player.unlocked, session.level + 1)
    );

    await client.query(
      `UPDATE game_sessions
       SET completed = TRUE
       WHERE id = $1`,
      [sessionId]
    );

    const updated = await client.query(
      `UPDATE players
       SET token = token + $1,
           unlocked = $2,
           updated_at = NOW()
       WHERE telegram_id = $3
       RETURNING token, unlocked`,
      [reward, newUnlocked, id]
    );

    await client.query("COMMIT");

    res.json({
      success: true,
      reward,
      token: updated.rows[0].token,
      unlocked: updated.rows[0].unlocked
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Finish game error:", error);

    res.status(400).json({
      error: "Could not verify game result"
    });

  } finally {
    client.release();
  }
});

/* =========================================
   TELEGRAM BOT
========================================= */

async function telegramRequest(method, data = {}) {
  if (!BOT_TOKEN) {
    throw new Error("Missing bot token");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(
      result.description || "Telegram API error"
    );
  }

  return result;
}

async function handleMessage(message) {
  if (!message?.text) return;

  const command = message.text.trim().split(/\s+/)[0];

  if (!/^\/start(@[\w]+)?$/i.test(command)) return;

  const name = message.from?.first_name || "ChessKing";

  if (!GAME_URL) {
    await telegramRequest("sendMessage", {
      chat_id: message.chat.id,
      text: "ChessKing đang được bảo trì. Vui lòng quay lại sau nhé!"
    });

    return;
  }

  await telegramRequest("sendMessage", {
    chat_id: message.chat.id,

    text:
      `♟ Welcome ${name}!\n\n` +
      "🏆 Play Chess and challenge the Boss!",

    reply_markup: {
      inline_keyboard: [[
        {
          text: "▶️ Play Now",
          web_app: { url: GAME_URL }
        }
      ]]
    }
  });
}

async function startTelegramBot() {
  if (!BOT_TOKEN || !GAME_URL?.startsWith("https://")) {
    console.log("Telegram bot not started: check environment variables");
    return;
  }

  console.log("Telegram bot polling started");

  let offset = 0;

  while (true) {
    try {
      const result = await telegramRequest("getUpdates", {
        offset,
        timeout: 25,
        allowed_updates: ["message"]
      });

      for (const update of result.result) {
        offset = update.update_id + 1;

        try {
          await handleMessage(update.message);
        } catch (error) {
          console.error("Message error:", error.message);
        }
      }

    } catch (error) {
      console.error("Polling error:", error.message);

      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

/* =========================================
   START SERVER
========================================= */

async function startServer() {
  try {
    await initDatabase();

    app.listen(PORT, "0.0.0.0", () => {
      console.log("================================");
      console.log("CHESSKING V8 - BOSS AI");
      console.log("Server port:", PORT);
      console.log("Database: CONNECTED");
      console.log("Status: RUNNING");
      console.log("================================");

      startTelegramBot();
    });

  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
}

startServer();
