
/* =====================================
   CHESSKING V8 - ARTIFICIAL INTELLIGENCE
   FILE: ai.js
===================================== */

(() => {
  "use strict";

  const PIECE_VALUES = {
    p: 100,
    n: 320,
    b: 330,
    r: 500,
    q: 900,
    k: 20000
  };

  const LEVEL_SETTINGS = {
    1: { depth: 1, randomness: 0.65 },
    2: { depth: 1, randomness: 0.35 },
    3: { depth: 2, randomness: 0.18 },
    4: { depth: 2, randomness: 0.07 },
    5: { depth: 3, randomness: 0 }
  };

  function evaluateBoard(game) {
    const board = game.board();
    let score = 0;

    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const piece = board[row][col];

        if (!piece) continue;

        let value = PIECE_VALUES[piece.type];

        // Encourage center control
        const centerDistance =
          Math.abs(3.5 - row) + Math.abs(3.5 - col);

        if (piece.type === "p") {
          value += (piece.color === "b" ? row : 7 - row) * 8;
        }

        if (["n", "b"].includes(piece.type)) {
          value += (7 - centerDistance) * 5;
        }

        if (piece.color === "b") {
          score += value;
        } else {
          score -= value;
        }
      }
    }

    return score;
  }

  function evaluateMove(move) {
    let score = 0;

    if (move.captured) {
      score += PIECE_VALUES[move.captured] * 1.2;
      score -= PIECE_VALUES[move.piece] * 0.08;
    }

    if (move.promotion) {
      score += PIECE_VALUES[move.promotion] - PIECE_VALUES.p;
    }

    if (move.san && move.san.includes("+")) {
      score += 40;
    }

    if (move.san && move.san.includes("#")) {
      score += 100000;
    }

    const file = move.to.charCodeAt(0) - 97;
    const rank = Number(move.to[1]) - 1;

    const centerDistance =
      Math.abs(3.5 - file) + Math.abs(3.5 - rank);

    score += (7 - centerDistance) * 3;

    return score;
  }

  function orderMoves(moves) {
    return moves.slice().sort((a, b) => {
      return evaluateMove(b) - evaluateMove(a);
    });
  }

  function minimax(game, depth, alpha, beta, maximizing) {
    if (depth === 0 || game.game_over()) {
      return evaluateBoard(game);
    }

    const moves = orderMoves(
      game.moves({ verbose: true })
    );

    if (maximizing) {
      let bestScore = -Infinity;

      for (const move of moves) {
        game.move(move);

        const score = minimax(
          game,
          depth - 1,
          alpha,
          beta,
          false
        );

        game.undo();

        bestScore = Math.max(bestScore, score);
        alpha = Math.max(alpha, score);

        if (beta <= alpha) break;
      }

      return bestScore;
    }

    let bestScore = Infinity;

    for (const move of moves) {
      game.move(move);

      const score = minimax(
        game,
        depth - 1,
        alpha,
        beta,
        true
      );

      game.undo();

      bestScore = Math.min(bestScore, score);
      beta = Math.min(beta, score);

      if (beta <= alpha) break;
    }

    return bestScore;
  }

  function chooseMove(game, level = 1) {
    if (!game || game.game_over()) return null;

    const settings =
      LEVEL_SETTINGS[level] || LEVEL_SETTINGS[1];

    const moves = game.moves({ verbose: true });

    if (moves.length === 0) return null;

    const ordered = orderMoves(moves);

    // Easy levels sometimes make a less optimal move
    if (
      settings.randomness > 0 &&
      Math.random() < settings.randomness
    ) {
      const candidates = ordered.slice(
        0,
        Math.min(ordered.length, 5)
      );

      const chosen =
        candidates[Math.floor(Math.random() * candidates.length)];

      return {
        from: chosen.from,
        to: chosen.to,
        promotion: chosen.promotion || "q"
      };
    }

    let bestMove = null;
    let bestScore = -Infinity;

    for (const move of ordered) {
      game.move(move);

      const score = minimax(
        game,
        settings.depth - 1,
        -Infinity,
        Infinity,
        false
      );

      game.undo();

      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
    }

    if (!bestMove) {
      bestMove = moves[
        Math.floor(Math.random() * moves.length)
      ];
    }

    return {
      from: bestMove.from,
      to: bestMove.to,
      promotion: bestMove.promotion || "q"
    };
  }

  window.ChessKingAI = {
    chooseMove,
    evaluateBoard,
    LEVEL_SETTINGS
  };

  console.log("ChessKing V8 AI Loaded");

})();
