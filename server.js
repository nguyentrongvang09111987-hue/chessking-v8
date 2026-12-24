
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { Chess } = require("chess.js");

const app = express();

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GAME_URL = process.env.WEB_APP_URL;
const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID;
const COMMUNITY_CHAT_ID = process.env.COMMUNITY_CHAT_ID;
if (!ADMIN_TELEGRAM_ID) {
  throw new Error("Missing ADMIN_TELEGRAM_ID");
}

if (!process.env.DATABASE_URL) {
  throw new Error("Missing DATABASE_URL");
}

if (!BOT_TOKEN) {
  console.warn("TELEGRAM_BOT_TOKEN is not configured");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

// =====================================
// CORS
// =====================================
app.use((req, res, next) => {
  res.setHeader(
    "Access-Control-Allow-Origin",
    "https://chessking-v8.onrender.com"
  );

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
    // =====================================
  // REWARD CATALOG
  // =====================================
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reward_catalog (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cost INTEGER NOT NULL CHECK (cost > 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // =====================================
  // REDEMPTION ORDERS
  // =====================================
  await pool.query(`
    CREATE TABLE IF NOT EXISTS redemption_orders (
      id BIGSERIAL PRIMARY KEY,
      telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
      reward_id INTEGER NOT NULL REFERENCES reward_catalog(id),
      reward_name TEXT NOT NULL,
      cost INTEGER NOT NULL CHECK (cost > 0),
      status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
      player_note TEXT NOT NULL DEFAULT '',
      admin_note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      processed_at TIMESTAMPTZ
    )
  `);
    await pool.query(`
    ALTER TABLE redemption_orders
    DROP CONSTRAINT IF EXISTS redemption_orders_status_check,
    ADD CONSTRAINT redemption_orders_status_check
    
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'shipped', 'delivered', 'completed'))

  `);
  await pool.query(`
    ALTER TABLE redemption_orders
    ADD COLUMN IF NOT EXISTS recipient_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS recipient_phone TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS recipient_address TEXT NOT NULL DEFAULT ''
  `);
  
  await pool.query(`
    ALTER TABLE redemption_orders
    ADD COLUMN IF NOT EXISTS shipping_carrier TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS tracking_number TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
  `);


  await pool.query(`
    CREATE INDEX IF NOT EXISTS redemption_orders_player_idx
    ON redemption_orders (telegram_id, created_at DESC)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS redemption_orders_status_idx
    ON redemption_orders (status, created_at DESC)
  `);

  // Add initial gifts only if they do not already exist.
  await pool.query(`
    INSERT INTO reward_catalog
      (code, name, description, cost)
    VALUES
      ('pen', 'Bút', 'Bút viết ChessKing', 20),
      ('notebook', 'Vở', 'Vở ghi chép ChessKing', 30),
      ('book', 'Sách', 'Sách dành cho người chơi', 100)
    ON CONFLICT (code) DO NOTHING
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
    console.error("Telegram auth error:", error.message);

    res.status(401).json({
      error: "Telegram authentication failed"
    });
  }
}
// =====================================
// ADMIN AUTHORIZATION
// =====================================
function requireAdmin(req, res, next) {
  const telegramId = String(req.telegramUser.id);

  if (telegramId !== String(ADMIN_TELEGRAM_ID)) {
    return res.status(403).json({
      error: "Admin access denied"
    });
  }

  next();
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

// =====================================
// HOME AND HEALTH
// =====================================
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
// =====================================
// ADMIN CHECK API
// =====================================
app.get(
  "/api/admin/check",
  requireTelegram,
  requireAdmin,
  (req, res) => {
    res.json({
      success: true,
      isAdmin: true,
      message: "ChessKing Admin access granted"
    });
  }
);

// =====================================
// ADMIN DASHBOARD - PLAYER STATISTICS
// =====================================
app.get(
  "/api/admin/stats",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        WITH bounds AS (
          SELECT (
            date_trunc(
              'day',
              NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh'
            ) AT TIME ZONE 'Asia/Ho_Chi_Minh'
          ) AS start_today
        )
        SELECT
          (
            SELECT COUNT(*)::int
            FROM players
          ) AS total_players,

          (
            SELECT COUNT(*)::int
            FROM players, bounds
            WHERE players.created_at >= bounds.start_today
          ) AS new_players_today,

          (
            SELECT COUNT(DISTINCT game_sessions.telegram_id)::int
            FROM game_sessions, bounds
            WHERE game_sessions.created_at >= bounds.start_today
          ) AS active_players_today
      `);

      res.json({
        success: true,
        ...result.rows[0]
      });
    } catch (error) {
      console.error("Admin statistics error:", error);

      res.status(500).json({
        error: "Could not load admin statistics"
      });
    }
  }
);


// =====================================
// ADMIN - PLAYER LIST API
// =====================================
app.get(
  "/api/admin/players",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          telegram_id,
          first_name,
          token,
          unlocked,
          created_at
        FROM players
        ORDER BY created_at DESC
        LIMIT 100
      `);

      res.json({
        success: true,
        total: result.rows.length,
        players: result.rows
      });
    } catch (error) {
      console.error("Admin players error:", error);

      res.status(500).json({
        error: "Could not load player list"
      });
    }
  }
);

// =====================================
// PLAYER - REWARD CATALOG
// =====================================
app.get(
  "/api/rewards",
  requireTelegram,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT id, name, description, cost
        FROM reward_catalog
        WHERE active = TRUE
        ORDER BY cost ASC
      `);

      res.json({
        success: true,
        rewards: result.rows
      });
    } catch (error) {
      console.error("Reward catalog error:", error);

      res.status(500).json({
        error: "Could not load rewards"
      });
    }
  }
);

// =====================================
// PLAYER - CREATE REDEMPTION ORDER
// =====================================
/* app.post(
  "/api/redemptions",
  requireTelegram,
  async (req, res) => {
    let client;

    try {
      const rewardId = Number(req.body.rewardId);
      const playerNote = String(req.body.note || "").trim();

      if (
        !Number.isInteger(rewardId) ||
        rewardId < 1 ||
        playerNote.length > 500
      ) {
        return res.status(400).json({
          error: "Invalid redemption request"
        });
      }

      client = await pool.connect();
      await client.query("BEGIN");

      const telegramId = String(req.telegramUser.id);

      await getOrCreatePlayer(req.telegramUser, client);

      const rewardResult = await client.query(
        `SELECT id, name, cost
         FROM reward_catalog
         WHERE id = $1 AND active = TRUE
         FOR UPDATE`,
        [rewardId]
      );

      const reward = rewardResult.rows[0];

      if (!reward) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Reward is unavailable"
        });
      }

      const playerResult = await client.query(
        `SELECT token
         FROM players
         WHERE telegram_id = $1
         FOR UPDATE`,
        [telegramId]
      );

      const player = playerResult.rows[0];

      if (!player || player.token < reward.cost) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "Not enough Token"
        });
      }

      // Reserve Token when the order is submitted.
      await client.query(
        `UPDATE players
         SET token = token - $1,
             updated_at = NOW()
         WHERE telegram_id = $2`,
        [reward.cost, telegramId]
      );

      const orderResult = await client.query(
        `INSERT INTO redemption_orders
          (telegram_id, reward_id, reward_name, cost, player_note)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, reward_name, cost, status, created_at`,
        [
          telegramId,
          reward.id,
          reward.name,
          reward.cost,
          playerNote
        ]
      );

      const balanceResult = await client.query(
        `SELECT token FROM players WHERE telegram_id = $1`,
        [telegramId]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Redemption request submitted",
        order: orderResult.rows[0],
        token: balanceResult.rows[0].token
      });
    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      console.error("Create redemption error:", error);

      res.status(500).json({
        error: "Could not submit redemption request"
      });
    } finally {
      if (client) client.release();
    }
  }
); */

// =====================================
// PLAYER - MY REDEMPTION ORDERS
// =====================================
app.get(
  "/api/redemptions/mine",
  requireTelegram,
  async (req, res) => {
    try {
      const telegramId = String(req.telegramUser.id);

      const result = await pool.query(
        `SELECT
           id,
           reward_name,
           cost,
           status,
           player_note,
           
          shipping_carrier,
          tracking_number,
          shipped_at,
          delivered_at,

           admin_note,
           created_at,
           processed_at
         FROM redemption_orders
         WHERE telegram_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [telegramId]
      );

      res.json({
        success: true,
        orders: result.rows
      });
    } catch (error) {
      console.error("My redemption orders error:", error);

      res.status(500).json({
        error: "Could not load redemption orders"
      });
    }
  }
);

// =====================================
// ADMIN - REDEMPTION ORDER LIST
// =====================================
/* app.get(
  "/api/admin/redemptions",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const status = String(req.query.status || "all");

      if (!["all", "pending", "approved", "rejected"].includes(status)) {
        return res.status(400).json({
          error: "Invalid order status"
        });
      }

      const result = await pool.query(
        `SELECT
           o.id,
           o.telegram_id,
           p.first_name,
           p.token AS current_token,
           o.reward_name,
           o.cost,
           o.status,
           o.player_note,
           o.admin_note,
           o.created_at,
           o.processed_at
         FROM redemption_orders o
         JOIN players p ON p.telegram_id = o.telegram_id
         WHERE ($1 = 'all' OR o.status = $1)
         ORDER BY
           CASE WHEN o.status = 'pending' THEN 0 ELSE 1 END,
           o.created_at DESC
         LIMIT 100`,
        [status]
      );

      res.json({
        success: true,
        orders: result.rows
      });
    } catch (error) {
      console.error("Admin redemption list error:", error);

      res.status(500).json({
        error: "Could not load redemption orders"
      });
    }
    }
); */

// =====================================
// ADMIN - APPROVE OR REJECT ORDER
// =====================================
app.post(
  "/api/admin/redemptions/:id/decision",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    let client;

    try {
      const orderId = Number(req.params.id);
      const decision = String(req.body.decision || "");
      const adminNote = String(req.body.adminNote || "").trim();

      if (
        !Number.isSafeInteger(orderId) ||
        orderId < 1 ||
        !["approved", "rejected"].includes(decision) ||
        adminNote.length > 500
      ) {
        return res.status(400).json({
          error: "Invalid order decision"
        });
      }

      client = await pool.connect();
      await client.query("BEGIN");

      const orderResult = await client.query(
        `SELECT *
         FROM redemption_orders
         WHERE id = $1
         FOR UPDATE`,
        [orderId]
      );

      const order = orderResult.rows[0];

      if (!order) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Order not found"
        });
      }

      if (order.status !== "pending") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "This order has already been processed"
        });
      }

      // Refund Token only when Admin rejects the order.
      if (decision === "rejected") {
        await client.query(
          `UPDATE players
           SET token = token + $1,
               updated_at = NOW()
           WHERE telegram_id = $2`,
          [order.cost, order.telegram_id]
        );
      }

      await client.query(
        `UPDATE redemption_orders
         SET status = $1,
             admin_note = $2,
             processed_at = NOW()
         WHERE id = $3`,
        [decision, adminNote, orderId]
      );

      const balanceResult = await client.query(
        `SELECT token
         FROM players
         WHERE telegram_id = $1`,
        [order.telegram_id]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: decision === "approved"
          ? "Order approved"
          : "Order rejected and Token refunded",
        orderId,
        status: decision,
        token: balanceResult.rows[0]?.token ?? null
      });
    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      console.error("Admin redemption decision error:", error);

      res.status(500).json({
        error: "Could not process redemption order"
      });
    } finally {
      if (client) client.release();
    }
  }
);

// =====================================
// ADMIN - VIEW ALL REWARDS
// =====================================
app.get(
  "/api/admin/rewards",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT id, code, name, description, cost, active
        FROM reward_catalog
        ORDER BY id ASC
      `);

      res.json({
        success: true,
        rewards: result.rows
      });
    } catch (error) {
      console.error("Admin reward list error:", error);

      res.status(500).json({
        error: "Could not load admin rewards"
      });
    }
  }
);

// =====================================
// ADMIN - UPDATE REWARD
// =====================================
app.post(
  "/api/admin/rewards/:id/update",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const rewardId = Number(req.params.id);
      const name = String(req.body.name || "").trim();
      const description = String(req.body.description || "").trim();
      const cost = Number(req.body.cost);
      const active = req.body.active;

      if (
        !Number.isSafeInteger(rewardId) ||
        rewardId < 1 ||
        !name ||
        name.length > 100 ||
        description.length > 500 ||
        !Number.isInteger(cost) ||
        cost < 1 ||
        cost > 1000000 ||
        typeof active !== "boolean"
      ) {
        return res.status(400).json({
          error: "Invalid reward information"
        });
      }

      const result = await pool.query(
        `UPDATE reward_catalog
         SET name = $1,
             description = $2,
             cost = $3,
             active = $4,
             updated_at = NOW()
         WHERE id = $5
         RETURNING id, code, name, description, cost, active`,
        [name, description, cost, active, rewardId]
      );

      if (!result.rows.length) {
        return res.status(404).json({
          error: "Reward not found"
        });
      }

      res.json({
        success: true,
        reward: result.rows[0]
      });
    } catch (error) {
      console.error("Admin update reward error:", error);

      res.status(500).json({
        error: "Could not update reward"
      });
    }
  }
);
// =====================================
// PLAYER - CREATE REDEMPTION ORDER
// =====================================
app.post(
  "/api/redemptions",
  requireTelegram,
  async (req, res) => {
    let client;

    try {
      const rewardId = Number(req.body.rewardId);
      const playerNote = String(req.body.note || "").trim();
      const recipientName = String(req.body.recipientName || "").trim();
      const recipientPhone = String(req.body.recipientPhone || "").trim();
      const shippingAddress = String(req.body.shippingAddress || "").trim();

      if (
        !recipientName ||
        recipientName.length > 100 ||
        !/^\+?[0-9]{9,15}$/.test(recipientPhone) ||
        !shippingAddress ||
        shippingAddress.length > 500
      ) {
        return res.status(400).json({
          error: "Vui lòng nhập đầy đủ và đúng thông tin nhận quà."
        });
      }
      if (
        !Number.isInteger(rewardId) ||
        rewardId < 1 ||
        playerNote.length > 500
      ) {
        return res.status(400).json({
          error: "Invalid redemption request"
        });
      }

      client = await pool.connect();
      await client.query("BEGIN");

      const telegramId = String(req.telegramUser.id);

      await getOrCreatePlayer(req.telegramUser, client);

      const rewardResult = await client.query(
        `SELECT id, name, cost
         FROM reward_catalog
         WHERE id = $1 AND active = TRUE
         FOR UPDATE`,
        [rewardId]
      );

      const reward = rewardResult.rows[0];

      if (!reward) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Reward is unavailable"
        });
      }

      const playerResult = await client.query(
        `SELECT token
         FROM players
         WHERE telegram_id = $1
         FOR UPDATE`,
        [telegramId]
      );

      const player = playerResult.rows[0];

      if (!player || player.token < reward.cost) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "Not enough Token"
        });
      }

      await client.query(
        `UPDATE players
         SET token = token - $1,
             updated_at = NOW()
         WHERE telegram_id = $2`,
        [reward.cost, telegramId]
      );

          const orderResult = await client.query(
        `INSERT INTO redemption_orders
          (
            telegram_id,
            reward_id,
            reward_name,
            cost,
            player_note,
            recipient_name,
            recipient_phone,
            recipient_address
          )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, reward_name, cost, status, created_at`,
        [
          telegramId,
          reward.id,
          reward.name,
          reward.cost,
          playerNote,
          recipientName,
          recipientPhone,
          shippingAddress
        ]
      );

      const balanceResult = await client.query(
        `SELECT token FROM players WHERE telegram_id = $1`,
        [telegramId]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Redemption request submitted",
        order: orderResult.rows[0],
        token: balanceResult.rows[0].token
      });

    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      console.error("Create redemption error:", error);

      res.status(500).json({
        error: "Could not submit redemption request"
      });

    } finally {
      if (client) client.release();
    }
  }
);
// =====================================
// PLAYER - VIEW MY REDEMPTION ORDERS
// =====================================

/* app.get(
  "/api/redemptions/mine",
  requireTelegram,
  async (req, res) => {
    try {
      const telegramId = String(req.telegramUser.id);

      const result = await pool.query(
        `SELECT *
         FROM redemption_orders
         WHERE telegram_id = $1
         ORDER BY id DESC`,
        [telegramId]
      );

      res.json({
        success: true,
        orders: result.rows
      });

    } catch (error) {
      console.error("My orders error:", error);

      res.status(500).json({
        error: "Could not load my orders"
      });
    }
  }
); */
// =========================================
// ADMIN - VIEW REDEMPTION ORDERS
// =========================================

app.get(
  "/api/admin/redemptions",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
const status = req.query.status === "all" ? null : req.query.status || null;

      if (
        status &&
  
!["pending", "approved", "rejected", "cancelled", "shipped", "delivered", "completed"].includes(status)

      ) {
        return res.status(400).json({
          error: "Invalid redemption status"
        });
      }

      const result = await pool.query(
        `
        SELECT
          r.id,
          r.telegram_id,
          p.first_name,
          r.reward_name,
          r.cost,
          r.status,
          r.player_note,
          r.recipient_name,
r.recipient_phone,
r.recipient_address,

          r.shipping_carrier,
          r.tracking_number,
          r.shipped_at,
          r.delivered_at,

          r.admin_note,
          r.created_at,
          r.processed_at
        FROM redemption_orders r
        LEFT JOIN players p
          ON p.telegram_id = r.telegram_id
        WHERE ($1::text IS NULL OR r.status = $1)
        ORDER BY r.created_at DESC
        LIMIT 100
        `,
        [status]
      );
console.log("SHIPPING CHECK:", result.rows.map(order => ({
  id: order.id,
  hasName: Boolean(order.recipient_name),
  hasPhone: Boolean(order.recipient_phone),
  hasAddress: Boolean(order.recipient_address)
})));
      res.json({
        success: true,
        orders: result.rows
      });

    } catch (error) {
      console.error("Admin redemption list error:", error);

      res.status(500).json({
        error: "Could not load redemption orders"
      });
    }
  }
);

// TELEGRAM - ORDER NOTIFICATION
async function notifyRedemptionOrder(telegramId, message) {
  if (!BOT_TOKEN) return false;

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          chat_id: String(telegramId),
          text: message
        }),
        signal: AbortSignal.timeout(5000)
      }
    );

    const data = await response.json();

    if (!response.ok || !data.ok) {
      console.error("Order notification failed");
      return false;
    }

    return true;

  } catch (error) {
    console.error("Order notification error");
    return false;
  }
}


// ADMIN - SHIP ORDER
app.post(
  "/api/admin/redemptions/:id/ship",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const orderId = Number(req.params.id);

      const carrier = String(
        req.body.shippingCarrier || ""
      ).trim();

      const tracking = String(
        req.body.trackingNumber || ""
      ).trim();

      if (
        !Number.isSafeInteger(orderId) ||
        orderId <= 0 ||
        !carrier ||
        !tracking ||
        carrier.length > 100 ||
        tracking.length > 100
      ) {
        return res.status(400).json({
          error: "Thông tin vận chuyển không hợp lệ."
        });
      }

      const result = await pool.query(
        `
        UPDATE redemption_orders
        SET status = 'shipped',
            shipping_carrier = $2,
            tracking_number = $3,
            shipped_at = NOW()
        WHERE id = $1
          AND status = 'approved'
          AND TRIM(recipient_name) <> ''
          AND TRIM(recipient_phone) <> ''
          AND TRIM(recipient_address) <> ''
          
        RETURNING id, status, telegram_id,

                  shipping_carrier,
                  tracking_number,
                  shipped_at
        `,
        [orderId, carrier, tracking]
      );

      if (result.rowCount === 0) {
        return res.status(409).json({
          error: "Đơn hàng không đủ điều kiện gửi."
        });
      }

      const notificationSent = await notifyRedemptionOrder(
        result.rows[0].telegram_id,
        `👑 CHESSKING - THÔNG BÁO GIAO HÀNG\n\n` +
        `📦 Đơn hàng #${orderId} đã được gửi.\n` +
        `🚚 Đơn vị vận chuyển: ${carrier}\n` +
        `🔎 Mã vận đơn: ${tracking}\n\n` +
        `Vui lòng xác nhận trong ChessKing khi nhận được quà.\n\n` +
        `Cảm ơn bạn đã chơi ChessKing!`
      );


        res.json({
        success: true,
        notificationSent: notificationSent,
        message: notificationSent
          ? "Đã gửi hàng và thông báo Telegram."
          : "Đã gửi hàng nhưng chưa gửi được thông báo Telegram.",
        order: result.rows[0]
      });

    } catch (error) {
      console.error("Ship order error:", error);

      res.status(500).json({
        error: "Không thể xác nhận gửi hàng."
      });
    }
  }
);

// PLAYER - CONFIRM RECEIVED
app.post(
  "/api/redemptions/:id/receive",
  requireTelegram,
  async (req, res) => {
    try {
      const orderId = Number(req.params.id);
      const telegramId = String(req.telegramUser.id);

      if (
        !Number.isSafeInteger(orderId) ||
        orderId <= 0
      ) {
        return res.status(400).json({
          error: "Mã đơn hàng không hợp lệ."
        });
      }

      const result = await pool.query(
        `
        UPDATE redemption_orders
        SET status = 'completed',
            delivered_at = NOW()
        WHERE id = $1
          AND telegram_id = $2
          AND status = 'shipped'
        RETURNING id, status, delivered_at, reward_name
        `,
        [orderId, telegramId]
      );

      if (result.rowCount === 0) {
        return res.status(409).json({
          error: "Không thể xác nhận đơn hàng này."
        });
      }
if (COMMUNITY_CHAT_ID && req.body?.shareToCommunity === true) {
  const playerName =
    req.telegramUser.first_name || "ChessKing Player";

  await notifyRedemptionOrder(
    COMMUNITY_CHAT_ID,
    `🎉 CHESSKING - VINH DANH NGƯỜI CHƠI\n\n` +
    `👑 Chúc mừng ${playerName}!\n\n` +
    `🎁 Đã nhận quà thành công: ${result.rows[0].reward_name}\n\n` +
    `♟️ Chơi cờ - Thắng Boss - Tích Token - Đổi quà thật!\n\n` +
    `🔥 Bạn sẽ là người tiếp theo?\n\n` +
    `👉 https://t.me/Chesskinggamebot`
  );
}
      res.json({
        success: true,
        message: "Đã xác nhận nhận quà thành công.",
        order: result.rows[0]
      });

    } catch (error) {
      console.error("Receive order error:", error);

      res.status(500).json({
        error: "Không thể xác nhận nhận quà."
      });
    }
  }
);



// =========================================
// ADMIN - APPROVE OR REJECT REDEMPTION
// =========================================

/* app.post(
  "/api/admin/redemptions/:id/decision",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    const orderId = Number(req.params.id);
    const decision = String(req.body.decision || "");
    const adminNote = String(req.body.adminNote || "").slice(0, 500);

    if (!Number.isInteger(orderId) || orderId < 1) {
      return res.status(400).json({
        error: "Invalid order ID"
      });
    }

    if (!["approved", "rejected"].includes(decision)) {
      return res.status(400).json({
        error: "Decision must be approved or rejected"
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const orderResult = await client.query(
        `SELECT * FROM redemption_orders
         WHERE id = $1
         FOR UPDATE`,
        [orderId]
      );

      if (!orderResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({
          error: "Redemption order not found"
        });
      }

      const order = orderResult.rows[0];

      if (order.status !== "pending") {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: "This order has already been processed"
        });
      }

      if (decision === "rejected") {
        await client.query(
          `UPDATE players
           SET token = token + $1
           WHERE telegram_id = $2`,
          [order.cost, order.telegram_id]
        );
      }

      await client.query(
        `UPDATE redemption_orders
         SET status = $1,
             admin_note = $2,
             processed_at = NOW()
         WHERE id = $3`,
        [decision, adminNote, orderId]
      );

      const balanceResult = await client.query(
        `SELECT token FROM players
         WHERE telegram_id = $1`,
        [order.telegram_id]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: decision === "approved"
          ? "Order approved"
          : "Order rejected and Token refunded",
        token: balanceResult.rows[0]?.token ?? null
      });

    } catch (error) {
      await client.query("ROLLBACK");

      console.error("Redemption decision error:", error);

      res.status(500).json({
        error: "Could not process redemption order"
      });

    } finally {
      client.release();
    }
  }
); */
// ========================================
// ADMIN - CANCEL APPROVED ORDER
// ========================================

app.post(
  "/api/admin/redemptions/:id/cancel",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    const orderId = Number(req.params.id);

    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return res.status(400).json({
        error: "Invalid order ID"
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query("BEGIN");

      const result = await client.query(
        `UPDATE redemption_orders
         SET status = 'cancelled',
             processed_at = NOW(),
             admin_note = 'Cancelled by admin'
         WHERE id = $1
           AND status = 'approved'
         RETURNING telegram_id, cost`,
        [orderId]
      );

      if (result.rowCount === 0) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "Order cannot be cancelled"
        });
      }

      const order = result.rows[0];

      const refund = await client.query(
        `UPDATE players
         SET token = token + $1,
             updated_at = NOW()
         WHERE telegram_id = $2
         RETURNING token`,
        [order.cost, order.telegram_id]
      );

      if (refund.rowCount !== 1) {
        throw new Error("Refund failed");
      }

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Đã hủy đơn và hoàn lại Token",
        refunded: order.cost,
        token: refund.rows[0].token
      });

    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      console.error("Cancel order error:", error);

      res.status(500).json({
        error: "Could not cancel order"
      });

    } finally {
      if (client) client.release();
    }
  }
);
// =========================================
// ADMIN - VIEW REWARD CATALOG
// =========================================

/* app.get(
  "/api/admin/rewards",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          id,
          code,
          name,
          description,
          cost,
          active,
          created_at,
          updated_at
        FROM reward_catalog
        ORDER BY id ASC
      `);

      res.json({
        success: true,
        rewards: result.rows
      });

    } catch (error) {
      console.error("Admin rewards error:", error);

      res.status(500).json({
        error: "Could not load rewards"
      });
    }
  }
);
// =========================================
// ADMIN - UPDATE REWARD
// =========================================

app.post(
  "/api/admin/rewards/:id/update",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const rewardId = Number(req.params.id);
      const name = String(req.body.name || "").trim();
      const description = String(req.body.description || "").trim();
      const cost = Number(req.body.cost);
      const active = req.body.active;

      if (
        !Number.isInteger(rewardId) ||
        rewardId < 1 ||
        !name ||
        name.length > 100 ||
        description.length > 500 ||
        !Number.isInteger(cost) ||
        cost < 1 ||
        cost > 1000000 ||
        typeof active !== "boolean"
      ) {
        return res.status(400).json({
          error: "Invalid reward information"
        });
      }

      const result = await pool.query(
        `UPDATE reward_catalog
         SET name = $1,
             description = $2,
             cost = $3,
             active = $4,
             updated_at = NOW()
         WHERE id = $5
         RETURNING id, code, name, description, cost, active`,
        [name, description, cost, active, rewardId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Reward not found"
        });
      }

      res.json({
        success: true,
        message: "Reward updated successfully",
        reward: result.rows[0]
      });

    } catch (error) {
      console.error("Update reward error:", error);

      res.status(500).json({
        error: "Could not update reward"
      });
    }
  }
); */
// =========================================
// ADMIN - ADD NEW REWARD
// =========================================

app.post(
  "/api/admin/rewards",
  requireTelegram,
  requireAdmin,
  async (req, res) => {
    try {
      const code = String(req.body.code || "").trim().toLowerCase();
      const name = String(req.body.name || "").trim();
      const description = String(req.body.description || "").trim();
      const cost = Number(req.body.cost);

      if (
        !/^[a-z0-9_-]{2,50}$/.test(code) ||
        !name ||
        name.length > 100 ||
        description.length > 500 ||
        !Number.isInteger(cost) ||
        cost < 1 ||
        cost > 1000000
      ) {
        return res.status(400).json({
          error: "Invalid reward information"
        });
      }

      const result = await pool.query(
        `INSERT INTO reward_catalog
          (code, name, description, cost, active)
         VALUES ($1, $2, $3, $4, TRUE)
         RETURNING id, code, name, description, cost, active`,
        [code, name, description, cost]
      );

      res.json({
        success: true,
        message: "New reward added",
        reward: result.rows[0]
      });

    } catch (error) {
      console.error("Add reward error:", error);

      if (error.code === "23505") {
        return res.status(409).json({
          error: "Reward code already exists"
        });
      }

      res.status(500).json({
        error: "Could not add reward"
      });
    }
  }
);
// =========================================
// PLAYER - MY REDEMPTION HISTORY
// =========================================

/* app.get(
  "/api/redemptions/mine",
  requireTelegram,
  async (req, res) => {
    try {
      const telegramId = String(req.telegramUser.id);

      const result = await pool.query(
        `SELECT
           id,
           reward_name,
           cost,
           status,
           player_note,
           admin_note,
           created_at,
           processed_at
         FROM redemption_orders
         WHERE telegram_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [telegramId]
      );

      res.json({
        success: true,
        orders: result.rows
      });

    } catch (error) {
      console.error("My redemptions error:", error);

      res.status(500).json({
        error: "Could not load redemption history"
      });
    }
  }
); */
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
    let client;

    try {
      client = await pool.connect();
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
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      console.error("Import error:", error);

      res.status(500).json({
        error: "Token import failed"
      });
    } finally {
      if (client) client.release();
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
  let client;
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

    client = await pool.connect();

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
    if (client && transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Finish game error:", error);

    res.status(400).json({
      error: "Could not verify game result"
    });
  } finally {
    if (client) client.release();
  }
});

// =====================================
// TELEGRAM BOT
// =====================================
let polling = false;
let lastUpdateId = 0;

async function sendTelegramMessage(chatId, messageText, keyboard = null) {
  if (!BOT_TOKEN) return;

  const body = {
    chat_id: chatId,
    text: messageText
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
if (
  text === "/groupid" ||
  text === "/groupid@Chesskinggamebot"
) {
  if (
    String(message.from?.id) === String(ADMIN_TELEGRAM_ID) &&
    ["group", "supergroup"].includes(message.chat.type)
  ) {
    await sendTelegramMessage(
      chatId,
      "👑 CHESSKING COMMUNITY\n\nChat ID: " + chatId
    );
  }

  return;
}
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
    await initDatabase();

    app.listen(PORT, "0.0.0.0", () => {
      console.log("=================================");
      console.log("CHESSKING V8 - BOSS AI");
      console.log(`Server running on port ${PORT}`);
      console.log(`Game URL: ${GAME_URL || "not configured"}`);
      console.log("Database ready");
      console.log("=================================");
    });

    startTelegramPolling();
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
}

startServer();
