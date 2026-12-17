// CORS - ALLOW CHESSKING GAME
app.use((req, res, next) => {
  res.setHeader(
    'Access-Control-Allow-Origin',
    'https://chessking-v8.onrender.com'
  );

  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Telegram-Init-Data'
  );

  res.setHeader(
    'Access-Control-Allow-Methods',
    'GET, POST, OPTIONS'
  );

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});
// =====================================
// PROFILE API
// =====================================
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

// =====================================
// IMPORT OLD TOKEN - ONE TIME, MAX 5
// =====================================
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
        Math.min(5, Math.floor(Number(req.body.legacyToken) || 0))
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

// =====================================
// START GAME
// =====================================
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
      [sessionId, String(req.telegramUser.id), level]
    );

    res.json({
      success: true,
      sessionId,
      level
    });
  } catch (error) {
    console.error("Start game error:", error);

    res.status(500).json({
      error: "Could not start game"
    });
  }
});

// =====================================
// VERIFY CHESS MOVES
// =====================================
function verifyMoves(moves) {
  const chess = new Chess();
  let extraTurns = 0;

  for (let i = 0; i < moves.length; i++) {
    const item = moves[i];

    if (!item || typeof item !== "object") {
      throw new Error("Invalid move data");
    }

    if (item.type === "boss_extra_turn") {
      if (
        chess.turn() !== "w" ||
        chess.isGameOver() ||
        extraTurns >= 50
      ) {
        throw new Error("Invalid extra turn");
      }

      const fen = chess.fen().split(" ");
      fen[1] = "b";

      chess.load(fen.join(" "));

      extraTurns++;
      continue;
    }

    if (
      typeof item.from !== "string" ||
      typeof item.to !== "string" ||
      !/^[a-h][1-8]$/.test(item.from) ||
      !/^[a-h][1-8]$/.test(item.to)
    ) {
      throw new Error("Invalid move coordinates");
    }

    if (
      item.promotion &&
      !["q", "r", "b", "n"].includes(item.promotion)
    ) {
      throw new Error("Invalid promotion");
    }

    const move = chess.move({
      from: item.from,
      to: item.to,
      ...(item.promotion
        ? { promotion: item.promotion }
        : {})
    });

    if (!move) {
      throw new Error("Illegal move");
    }

    if (chess.isGameOver() && i !== moves.length - 1) {
      throw new Error("Moves after game end");
    }
  }

  if (!chess.isCheckmate() || chess.turn() !== "b") {
    throw new Error("Player victory not found");
  }

  return chess;
}

// =====================================
// FINISH GAME AND PAY TOKEN
// =====================================
app.post("/api/game/finish", requireTelegram, async (req, res) => {
  const client = await pool.connect();
  let transactionStarted = false;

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
    transactionStarted = true;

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
      transactionStarted = false;

      return res.status(400).json({
        error: "Game session invalid or already rewarded"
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
      transactionStarted = false;

      return res.status(403).json({
        error: "Player or level invalid"
      });
    }

    verifyMoves(moves);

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
    transactionStarted = false;

    res.json({
      success: true,
      reward,
      token: updated.rows[0].token,
      unlocked: updated.rows[0].unlocked
    });
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("Finish game error:", error);

    res.status(400).json({
      error: "Could not verify game result"
    });
  } finally {
    client.release();
  }
});
// =====================================
// HEALTH CHECK
// =====================================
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

// =====================================
// TELEGRAM BOT
// =====================================
let polling = false;
let lastUpdateId = 0;

async function sendTelegramMessage(chatId, text, keyboard = null) {
  if (!BOT_TOKEN) return;

  const body = {
    chat_id: chatId,
    text
  };

  if (keyboard) {
    body.reply_markup = keyboard;
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json();

  if (!data.ok) {
    console.error("Telegram send error:", data);
  }
}

async function handleTelegramUpdate(update) {
  const message = update.message;

  if (!message || !message.text) return;

  const chatId = message.chat.id;
  const text = message.text.trim();

  if (text === "/start" || text.startsWith("/start ")) {
    const firstName = message.from?.first_name || "Player";

    await sendTelegramMessage(
      chatId,
      `♟ Welcome ${firstName}!\n\n🏆 Play Chess and challenge the Boss!`,
      {
        inline_keyboard: [
          [
            {
              text: "▶️ Play Now",
              web_app: {
                url: GAME_URL
              }
            }
          ]
        ]
      }
    );
  }
}

async function startTelegramPolling() {
  if (!BOT_TOKEN || !GAME_URL) {
    console.log("Telegram bot configuration missing");
    return;
  }

  if (polling) return;

  polling = true;

  console.log("Telegram bot polling started");

  while (polling) {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=25`
      );

      const data = await response.json();

      if (!data.ok) {
        console.error("Telegram polling error:", data);
        await new Promise(resolve => setTimeout(resolve, 5000));
        continue;
      }

      for (const update of data.result || []) {
        lastUpdateId = update.update_id;

        try {
          await handleTelegramUpdate(update);
        } catch (error) {
          console.error("Telegram update error:", error);
        }
      }
    } catch (error) {
      console.error("Telegram polling failed:", error);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

// =====================================
// START SERVER
// =====================================
async function startServer() {
  try {
    await pool.query("SELECT 1");

    console.log("ChessKing database ready");

    app.listen(PORT, "0.0.0.0", () => {
      console.log("CHESSKING V8 - BOSS AI");
      console.log(`Server running on port ${PORT}`);
      console.log(`Game URL: ${GAME_URL || "not configured"}`);
    });

    startTelegramPolling();
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
}

startServer();
