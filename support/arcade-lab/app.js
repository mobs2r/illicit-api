import "./fx.js";
export const context = {
  token: "",
  account: "",
  name: "",
  avatar: "",
  skins: {},
  ball: "",
  trail: [],
  active: true,
  light: false,
  locale: "en",
  product: "omerta",
};
export const root = document.getElementById("game");
export function notice(message) {
  document.getElementById("notice").textContent = message;
}
export async function api(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "include",
    cache: "no-store",
    headers: {
      ...(context.token ? { Authorization: "Bearer " + context.token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response
    .json()
    .catch(() => ({ error: "The service did not return a valid response." }));
  if (!response.ok)
    throw Object.assign(new Error(data.error || "Request failed."), {
      status: response.status,
    });
  return data;
}
export function balance(value) {
  if (Number.isFinite(value))
    parent.postMessage(
      { type: "omerta-arcade-balance", balance: value },
      location.origin,
    );
}
window.addEventListener("message", (event) => {
  if (
    event.source !== parent ||
    event.origin !== location.origin ||
    event.data?.type !== "omerta-arcade-context"
  )
    return;
  const data = event.data;
  context.token = typeof data.token === "string" ? data.token : "";
  context.account = typeof data.account === "string" ? data.account : "";
  context.name = typeof data.name === "string" ? data.name : "";
  context.avatar =
    typeof data.avatar === "string" && /^https:\/\//.test(data.avatar)
      ? data.avatar
      : "";
  if (data.skins && typeof data.skins === "object")
    context.skins = Object.fromEntries(
      Object.entries(data.skins)
        .filter(
          ([id, url]) =>
            id.length < 80 &&
            typeof url === "string" &&
            url.startsWith("data:image/svg+xml,"),
        )
        .slice(0, 150),
    );
  context.ball =
    typeof data.ball === "string" && data.ball.startsWith("data:image/svg+xml,")
      ? data.ball
      : "";
  context.trail = Array.isArray(data.trail)
    ? data.trail.filter((color) => /^#[0-9a-f]{6}$/i.test(color)).slice(0, 8)
    : [];
  context.active = !!data.active;
  context.light = !!data.light;
  context.locale = ["en", "fr-CA", "es", "de", "ru", "zh-Hans", "ja", "uk", "ko"].includes(data.locale) ? data.locale : "en";
  context.product = data.product === "atlantis" ? "atlantis" : "omerta";
  document.title = context.product === "atlantis" ? "Atlantis Arcade" : "Omerta Arcade";
  document.body.classList.toggle("light", context.light);
  document.body.classList.toggle("atlantis", context.product === "atlantis");
  window.dispatchEvent(new Event("arcadecontext"));
});
parent.postMessage({ type: "omerta-arcade-ready" }, location.origin);
const mode = location.pathname.split("/").pop();
document.body.dataset.game = mode;
(async () => {
  try {
    const games = {
      feed: () => import("./feed.js"),
      chess: () => import("./chess.js"),
      place: () => import("./place.js"),
      rhythm: () => import("./rhythm.js"),
    };
    if (!games[mode]) throw new Error("Unknown game.");
    await (await games[mode]()).mount();
  } catch (error) {
    root.textContent = "The game could not open.";
    notice(error.message);
  }
})();
