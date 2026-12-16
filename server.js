
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(__dirname));

// Trang game ChessKing
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Kiểm tra server
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    game: "ChessKing V8 Boss AI",
    telegram: process.env.TELEGRAM_BOT_TOKEN
      ? "configured"
      : "not configured"
  });
});

// Telegram Bot
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GAME_URL = process.env.WEB_APP_URL;

async function telegramRequest(method, data = {}) {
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
    throw new Error(result.description || "Telegram API error");
  }

  return result;
}

async function handleMessage(message) {
  if (!message.text) return;

  const command = message.text.trim().split(/\s+/)[0];

  if (!/^\/start(@[\w]+)?$/i.test(command)) return;

  const name = message.from?.first_name || "Chessgold";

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
      "🏆 Play Chess, Win KING Token!\n\n" +
      "⚔️ Challenge the Boss and prove your skills!",
    reply_markup: {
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
  });
}

// Nhận lệnh Telegram bằng Long Polling
async function startTelegramBot() {
  if (!BOT_TOKEN) {
    console.log("Telegram bot: Missing TELEGRAM_BOT_TOKEN");
    return;
  }

  if (!GAME_URL || !GAME_URL.startsWith("https://")) {
    console.log("Telegram bot: Missing valid HTTPS WEB_APP_URL");
    return;
  }

  console.log("Telegram bot: Starting polling...");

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
      console.error("Telegram polling error:", error.message);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

// Khởi chạy server
app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("CHESSKING V8 - BOSS AI");
  console.log("Server port:", PORT);
  console.log("Status: RUNNING");
  console.log("================================");

  startTelegramBot();
});
