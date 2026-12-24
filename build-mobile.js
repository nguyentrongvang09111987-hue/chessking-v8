const fs = require("fs");
const path = require("path");

const root = __dirname;
const www = path.join(root, "www");

const files = [
  "index.html",
  "style.css",
  "game.js",
  "ai.js",
  "online.js"
];

fs.mkdirSync(www, { recursive: true });

for (const file of files) {
  fs.copyFileSync(
    path.join(root, file),
    path.join(www, file)
  );

  console.log("Copied:", file);
}

fs.cpSync(
  path.join(root, "assets"),
  path.join(www, "assets"),
  { recursive: true }
);

console.log("ChessKing Mobile build completed!");
