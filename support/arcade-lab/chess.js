import { Chess } from "./chess-engine.js";
import { root, notice, context, api } from "./app.js";
import { pieceSVG } from "./pieces.js";
const FX = window.ArcadeFX;
export function castleTarget(game, from, to) {
  const king = game.get(from),
    rook = game.get(to);
  if (
    king?.type === "k" &&
    rook?.type === "r" &&
    king.color === rook.color &&
    from[1] === to[1]
  ) {
    const target = (to[0] === "h" ? "g" : to[0] === "a" ? "c" : "") + from[1];
    if (
      game
        .moves({ square: from, verbose: true })
        .some((move) => move.to === target && /[kq]/.test(move.flags))
    )
      return target;
  }
  return to;
}
export function chessMatchIsActive(mode, room, resigned, gameOver, plies) {
  if (mode === "online") return !!room?.side && ["waiting", "playing"].includes(room.status);
  return !resigned && !gameOver && plies > 0;
}
export function mount() {
  const game = new Chess();
  let selected = null,
    flipped = false,
    pending = null,
    generation = 0,
    thinking = false,
    resigned = false,
    room = null,
    drag = null,
    polling = false,
    shownPly = 0,
    motion = null,
    dropped = false;
  root.innerHTML =
    '<header><div><h1>Chess</h1><small>Drag a piece to move · Free play</small></div><div class="controls"><label class="sr-only" for="opponent">Opponent</label><select id="opponent"><option value="computer">Computer</option><option value="local">Two players · this device</option><option value="online">Multiplayer · 10 minutes</option></select><button id="flip">Flip</button><button id="newGame">New game</button></div></header><div class="chess-layout"><div class="chess-stage"><div id="opponentProfile" class="chess-person"></div><div id="board" class="chess-board" role="group" aria-label="Chess board"></div><div id="playerProfile" class="chess-person"></div></div><aside class="panel"><div id="onlineTools" hidden><button id="createRoom">Create room</button><label for="roomCode">Room code</label><input id="roomCode" maxlength="18" autocomplete="off" spellcheck="false"><button id="joinRoom">Join room</button><button id="copyRoom" hidden>Copy invitation</button></div><div id="chessStatus" role="status" aria-live="polite"></div><div id="promotion" hidden aria-label="Choose promotion"></div><p class="muted">Castle by dragging your king two squares, or onto its rook.</p><h2>Moves</h2><ol id="moves"></ol><button id="resign">Resign</button></aside></div>';
  const board = document.getElementById("board"),
    opponent = document.getElementById("opponent");
  let opponentMode = opponent.value;
  function matchActive() {
    return chessMatchIsActive(opponentMode, room, resigned, game.isGameOver(), game.history().length);
  }
  function syncMatchGuard() {
    parent.postMessage({ type: "omerta-arcade-session", game: "chess", active: matchActive() }, location.origin);
  }
  window.addEventListener("beforeunload", (event) => {
    if (!matchActive()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  const names = {
    p: "pawn",
    r: "rook",
    n: "knight",
    b: "bishop",
    q: "queen",
    k: "king",
  };
  const roomKey = () =>
    context.account ? "omerta-chess-room:" + context.account : null;
  const status = () =>
    opponent.value === "online"
      ? !context.token
        ? "Sign in for multiplayer."
        : !room
          ? "Create a room or enter an invitation code."
          : room.result ||
            (room.status === "waiting"
              ? "Waiting for an opponent…"
              : (game.turn() === "w" ? "White" : "Black") +
                " to move" +
                (game.isCheck() ? " · Check" : "") +
                (room.side === game.turn() ? " · Your turn" : ""))
      : resigned
        ? "Game ended by resignation."
        : game.isCheckmate()
          ? (game.turn() === "w" ? "Black" : "White") + " wins by checkmate."
          : game.isDraw()
            ? "Draw."
            : (game.turn() === "w" ? "White" : "Black") +
              " to move" +
              (game.isCheck() ? " · Check" : "") +
              (thinking ? " · Thinking…" : "");
  function person(id, p, clock) {
    const el = document.getElementById(id);
    el.replaceChildren();
    const avatar = document.createElement("img");
    if (p?.avatar && /^https:\/\//.test(p.avatar)) {
      avatar.src = p.avatar;
      avatar.alt = "";
      avatar.referrerPolicy = "no-referrer";
      el.append(avatar);
    } else {
      const icon = document.createElement("span");
      icon.className = "chess-avatar";
      icon.textContent = "♟";
      el.append(icon);
    }
    const name = document.createElement("strong");
    name.textContent = p?.name || "Waiting for opponent";
    el.append(name);
    if (Number.isFinite(clock)) {
      const time = document.createElement("span");
      time.className = "chess-clock";
      time.textContent =
        Math.floor(clock / 60000) +
        ":" +
        String(Math.floor(clock / 1000) % 60).padStart(2, "0");
      el.append(time);
    }
  }
  function profiles() {
    const me = { name: context.name || "You", avatar: context.avatar || "" },
      white = room?.white || me,
      black =
        room?.black ||
        (opponent.value === "computer"
          ? { name: "Computer" }
          : opponent.value === "local"
            ? { name: "Black" }
            : null);
    person(
      "opponentProfile",
      flipped ? white : black,
      flipped ? room?.whiteMs : room?.blackMs,
    );
    person(
      "playerProfile",
      flipped ? black : white,
      flipped ? room?.blackMs : room?.whiteMs,
    );
  }
  function canPlay() {
    return (
      !thinking &&
      !resigned &&
      !game.isGameOver() &&
      !pending &&
      (opponent.value === "online"
        ? room?.status === "playing" && room.side === game.turn()
        : opponent.value !== "computer" || game.turn() === "w")
    );
  }
  function render() {
    const focus = document.activeElement?.dataset.square;
    board.replaceChildren();
    const last = game.history({ verbose: true }).at(-1),
      legal = selected ? game.moves({ square: selected, verbose: true }) : [];
    for (let row = 0; row < 8; row++)
      for (let col = 0; col < 8; col++) {
        const file = flipped ? 7 - col : col,
          rank = flipped ? row + 1 : 8 - row,
          square = String.fromCharCode(97 + file) + rank,
          piece = game.get(square),
          button = document.createElement("button");
        button.className = "square" + ((file + rank) % 2 === 0 ? " dark" : "");
        button.dataset.square = square;
        button.classList.toggle("selected", selected === square);
        button.classList.toggle(
          "legal",
          legal.some((move) => move.to === square),
        );
        button.classList.toggle(
          "last",
          last?.from === square || last?.to === square,
        );
        button.classList.toggle(
          "in-check",
          !!piece &&
            piece.type === "k" &&
            piece.color === game.turn() &&
            game.isCheck(),
        );
        button.setAttribute(
          "aria-label",
          square +
            (piece
              ? " " +
                (piece.color === "w" ? "White" : "Black") +
                " " +
                names[piece.type]
              : " empty"),
        );
        button.innerHTML =
          (piece ? pieceSVG(piece.type, piece.color) : "") +
          (col === 0 ? '<small class="coord-rank">' + rank + "</small>" : "") +
          (row === 7 ? '<small class="coord-file">' + square[0] + "</small>" : "");
        button.onclick = (event) => {
          if (event.detail === 0) pick(square);
        }; // Keyboard remains available; pointers drag.
        button.onpointerdown = (event) => {
          if (
            event.button !== 0 ||
            !canPlay() ||
            !piece ||
            piece.color !== game.turn()
          )
            return;
          event.preventDefault();
          selected = square;
          const rect = button.getBoundingClientRect(),
            ghost = document.createElement("div");
          ghost.className = "chess-drag";
          ghost.innerHTML = pieceSVG(piece.type, piece.color);
          ghost.style.width = rect.width + "px";
          ghost.style.height = rect.height + "px";
          document.body.append(ghost);
          drag = {
            from: square,
            ghost,
            source: button,
            pointer: event.pointerId,
          };
          button.classList.add("drag-source");
          button.setPointerCapture(event.pointerId);
          position(event);
          const moves = game.moves({ square, verbose: true });
          [...board.children].forEach((el) =>
            el.classList.toggle(
              "legal",
              moves.some((move) => move.to === el.dataset.square),
            ),
          );
        };
        button.onpointermove = (event) => {
          if (drag) position(event);
        };
        button.onpointerup = (event) => {
          if (!drag) return;
          const from = drag.from,
            to = document
              .elementFromPoint(event.clientX, event.clientY)
              ?.closest(".square")?.dataset.square;
          clearDrag();
          selected = from;
          if (to && to !== from) {
            dropped = true;
            pick(to);
            dropped = false;
          } else {
            selected = null;
            render();
          }
        };
        button.onpointercancel = () => {
          clearDrag();
          selected = null;
          render();
        };
        button.onkeydown = (event) => {
          const dir = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -8,
            ArrowDown: 8,
          }[event.key];
          if (dir) {
            event.preventDefault();
            board.children[
              Math.max(0, Math.min(63, row * 8 + col + dir))
            ].focus();
          }
        };
        board.append(button);
      }
    const ply = game.history().length;
    if (last && ply === shownPly + 1) {
      motion = { move: last, since: performance.now(), dropped };
      celebrate(last);
    }
    shownPly = ply;
    if (motion) animate(motion);
    if (focus)
      [...board.children]
        .find((el) => el.dataset.square === focus)
        ?.focus({ preventScroll: true });
    document.getElementById("chessStatus").textContent = status();
    const list = document.getElementById("moves");
    list.replaceChildren();
    const moves = game.history();
    for (let i = 0; i < moves.length; i += 2) {
      const li = document.createElement("li");
      li.textContent = moves[i] + "  " + (moves[i + 1] || "");
      list.append(li);
    }
    list.scrollTop = list.scrollHeight;
    document.getElementById("resign").disabled =
      thinking ||
      resigned ||
      game.isGameOver() ||
      (opponent.value === "online" &&
        (!room?.side || room.status === "finished"));
    document.getElementById("onlineTools").hidden = opponent.value !== "online";
    document.getElementById("createRoom").disabled = !context.token || thinking || matchActive();
    document.getElementById("joinRoom").disabled = !context.token || thinking || matchActive();
    document.getElementById("newGame").disabled = thinking || matchActive();
    opponent.disabled = thinking || matchActive();
    document.getElementById("resign").textContent = room?.status === "waiting" ? "Cancel room" : "Resign";
    document.getElementById("copyRoom").hidden = !room;
    profiles();
    syncMatchGuard();
  }
  // Re-applied on every render while in flight: a bot or status render can
  // rebuild the board mid-slide, so the animation resumes at its elapsed time.
  function animate(current) {
    const duration = current.dropped ? 180 : 280,
      elapsed = performance.now() - current.since;
    if (elapsed >= duration || FX?.reduced()) {
      motion = null;
      return;
    }
    const at = (square) => board.querySelector('[data-square="' + square + '"]');
    const slide = (from, to) => {
      const start = at(from),
        end = at(to),
        piece = end?.querySelector("svg");
      if (!start || !end || !piece) return;
      const a = start.getBoundingClientRect(),
        b = end.getBoundingClientRect();
      end.classList.add("arriving");
      const frames = current.dropped
        ? [{ transform: "scale(1.16)" }, { transform: "scale(.96)", offset: 0.6 }, { transform: "scale(1)" }]
        : [
            { transform: "translate(" + (a.left - b.left) + "px," + (a.top - b.top) + "px) scale(1.08)" },
            { transform: "translate(0,0) scale(1)" },
          ];
      const run = piece.animate(frames, { duration, easing: "cubic-bezier(.2,.8,.2,1)" });
      run.currentTime = elapsed;
      run.finished.then(() => end.classList.remove("arriving"), () => {});
    };
    const { move } = current;
    slide(move.from, move.to);
    if (!current.dropped && /[kq]/.test(move.flags)) {
      const rank = move.from[1],
        kingside = move.flags.includes("k");
      slide((kingside ? "h" : "a") + rank, (kingside ? "f" : "d") + rank);
    }
  }
  function celebrate(move) {
    if (!FX) return;
    const target = board.querySelector('[data-square="' + move.to + '"]');
    if (move.captured) {
      FX.burst(target, { kind: "spark", count: 22, speed: 340 });
      FX.ring(target, { radius: 42 });
      FX.haptic(14);
    }
    if (game.isCheckmate()) {
      const loser = game.turn(),
        mine =
          opponent.value === "local" ||
          (opponent.value === "computer" && loser === "b") ||
          (opponent.value === "online" && room?.side && room.side !== loser);
      if (mine) {
        FX.celebrate();
        FX.float("Checkmate", board, { size: 30, rise: 70, duration: 1600 });
      } else FX.shake(board, 8);
    } else if (game.isCheck()) {
      FX.shake(board, 4);
      FX.ring(board.querySelector(".in-check"), { radius: 56, width: 5, color: "#ff6b5e" });
    } else if (game.isDraw()) FX.ring(board, { radius: 260, width: 6, life: 0.9 });
  }
  function position(e) {
    if (drag) {
      drag.ghost.style.left = e.clientX + "px";
      drag.ghost.style.top = e.clientY + "px";
    }
  }
  function clearDrag() {
    if (drag) {
      drag.source.classList.remove("drag-source");
      drag.ghost.remove();
      drag = null;
    }
  }
  function applyRoom(data) {
    clearDrag();
    room = data;
    game.reset();
    if (data.pgn) game.loadPgn(data.pgn);
    selected = null;
    pending = null;
    document.getElementById("promotion").hidden = true;
    document.getElementById("roomCode").value = data.id;
    try {
      if (roomKey()) localStorage.setItem(roomKey(), data.id);
    } catch {}
    render();
  }
  async function readRoom() {
    if (
      !room ||
      polling ||
      thinking ||
      drag ||
      pending ||
      opponent.value !== "online" ||
      !context.token
    )
      return;
    polling = true;
    try {
      const id = room.id,
        data = await api("/api/chess/rooms/" + id);
      if (
        room?.id === id &&
        opponent.value === "online" &&
        !drag &&
        !thinking &&
        !pending
      ) {
        if (data.pgn === room.pgn && data.status === room.status) {
          room = data;
          document.getElementById("chessStatus").textContent = status();
          profiles();
        } else applyRoom(data);
      }
    } catch (e) {
      notice(e.message);
    } finally {
      polling = false;
    }
  }
  async function commit(move) {
    if (opponent.value === "online") {
      const turn = generation;
      thinking = true;
      render();
      try {
        const data = await api("/api/chess/rooms/" + room.id, {
          action: "move",
          ply: game.history().length,
          ...move,
        });
        if (turn === generation) {
          applyRoom(data);
          notice("");
        }
      } catch (e) {
        if (turn === generation) notice(e.message);
      } finally {
        if (turn === generation) {
          thinking = false;
          await readRoom();
          render();
        }
      }
      return;
    }
    try {
      game.move(move);
      selected = null;
      pending = null;
      document.getElementById("promotion").hidden = true;
      render();
      queueBot();
    } catch {
      selected = null;
      notice("That move is not legal.");
      render();
    }
  }
  function pick(square) {
    if (!canPlay()) return;
    if (selected) {
      square = castleTarget(game, selected, square);
      const moves = game
        .moves({ square: selected, verbose: true })
        .filter((move) => move.to === square);
      if (moves.length) {
        if (moves.some((move) => move.promotion)) {
          pending = { from: selected, to: square };
          const choices = document.getElementById("promotion");
          choices.replaceChildren();
          choices.hidden = false;
          for (const type of ["q", "r", "b", "n"]) {
            const b = document.createElement("button");
            b.innerHTML = pieceSVG(type, game.turn());
            b.style.width = "48px";
            b.setAttribute("aria-label", "Promote to " + names[type]);
            b.onclick = () => commit({ ...pending, promotion: type });
            choices.append(b);
          }
          choices.firstElementChild.focus();
          return;
        }
        commit({ from: selected, to: square });
        return;
      }
    }
    selected = game.get(square)?.color === game.turn() ? square : null;
    render();
  }
  function evaluate() {
    if (game.isCheckmate()) return game.turn() === "w" ? -100000 : 100000;
    if (game.isDraw()) return 0;
    const v = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
    return game
      .board()
      .flat()
      .filter(Boolean)
      .reduce((s, p) => s + (p.color === "w" ? 1 : -1) * v[p.type], 0);
  }
  function queueBot() {
    if (
      opponent.value !== "computer" ||
      game.turn() !== "b" ||
      game.isGameOver() ||
      resigned
    )
      return;
    thinking = true;
    render();
    const turn = ++generation;
    setTimeout(() => {
      if (turn !== generation) return;
      let best = null,
        score = Infinity;
      for (const move of game
        .moves({ verbose: true })
        .filter((m) => !m.promotion || m.promotion === "q")) {
        game.move(move);
        let value = evaluate();
        if (!game.isGameOver()) {
          value = -Infinity;
          for (const reply of game.moves()) {
            game.move(reply);
            value = Math.max(value, evaluate());
            game.undo();
          }
        }
        game.undo();
        if (value < score) {
          score = value;
          best = move;
        }
      }
      thinking = false;
      if (best) game.move(best);
      render();
    }, 180);
  }
  function reset() {
    generation++;
    clearDrag();
    thinking = false;
    resigned = false;
    selected = null;
    pending = null;
    room = null;
    game.reset();
    document.getElementById("promotion").hidden = true;
    notice("");
    render();
  }
  async function roomAction(create) {
    if (!context.token || thinking || matchActive()) return;
    const turn = generation,
      code = document.getElementById("roomCode").value.trim().toLowerCase();
    thinking = true;
    render();
    try {
      const data = await api(
        create ? "/api/chess/rooms" : "/api/chess/rooms/" + code,
        create ? {} : { action: "join" },
      );
      if (turn !== generation) return;
      flipped = data.side === "b";
      applyRoom(data);
      notice("");
    } catch (e) {
      if (turn === generation) notice(e.message);
    } finally {
      if (turn === generation) {
        thinking = false;
        render();
      }
    }
  }
  document.getElementById("createRoom").onclick = () => roomAction(true);
  document.getElementById("joinRoom").onclick = () => roomAction(false);
  document.getElementById("copyRoom").onclick = async () => {
    try {
      await navigator.clipboard.writeText(room.id);
      notice("Room code copied.");
    } catch {
      document.getElementById("roomCode").select();
    }
  };
  document.getElementById("newGame").onclick = () => {
    if (thinking || matchActive()) {
      notice("Finish or resign before starting another game.");
      return;
    }
    reset();
  };
  opponent.onchange = () => {
    if (thinking || matchActive()) {
      opponent.value = opponentMode;
      notice("Finish or resign before changing opponents.");
      return;
    }
    opponentMode = opponent.value;
    reset();
    if (opponent.value === "online") {
      try {
        const id = localStorage.getItem(roomKey());
        if (id) document.getElementById("roomCode").value = id;
      } catch {}
    }
  };
  document.getElementById("flip").onclick = () => {
    clearDrag();
    flipped = !flipped;
    render();
  };
  document.getElementById("resign").onclick = async () => {
    if (thinking) return;
    if (opponent.value === "online" && room) {
      thinking = true;
      render();
      try {
        applyRoom(
          await api("/api/chess/rooms/" + room.id, { action: "resign" }),
        );
      } catch (e) {
        notice(e.message);
      } finally {
        thinking = false;
        render();
      }
      return;
    }
    generation++;
    thinking = false;
    resigned = true;
    render();
  };
  let token = context.token;
  window.addEventListener("arcadecontext", () => {
    if (context.token !== token) {
      token = context.token;
      reset();
    } else {
      profiles();
      syncMatchGuard();
    }
  });
  setInterval(() => {
    if (context.active && !document.hidden) readRoom();
  }, 1500);
  render();
}
