#!/usr/bin/env node
// Scrolls the mouse wheel at a point in shakedown instance N's Obsidian window, through
// CDP Input.dispatchMouseEvent (agent-browser's `mouse wheel` always fires at 0,0).
//
//   node scripts/shakedown/wheel.mjs N X Y DELTA_Y [STEPS]
//   node scripts/shakedown/wheel.mjs 1 700 500 -100 3   # three notches of zoom in at 700,500
//
// Negative DELTA_Y scrolls up (zooms a Windrose map in). Add ctrl=1 to the env for a
// pinch-style ctrl+wheel.
const [n, x, y, deltaY, steps = "1"] = process.argv.slice(2);
if (!n || !x || !y || !deltaY) {
  console.error("usage: wheel.mjs N X Y DELTA_Y [STEPS]");
  process.exit(1);
}
const port = 9300 + Number(n);
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === "page" && t.url.startsWith("app://obsidian.md"));
if (!page) {
  console.error(`no Obsidian window on port ${port}`);
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  pending.get(msg.id)?.(msg);
};
const send = (method, params) =>
  new Promise((resolve) => {
    const msgId = ++id;
    pending.set(msgId, resolve);
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
const modifiers = process.env.ctrl === "1" ? 2 : 0;
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Number(x), y: Number(y) });
for (let i = 0; i < Number(steps); i++) {
  await send("Input.dispatchMouseEvent", {
    type: "mouseWheel", x: Number(x), y: Number(y), deltaX: 0, deltaY: Number(deltaY), modifiers,
  });
  await new Promise((r) => setTimeout(r, 60));
}
ws.close();
console.log(`wheel ${deltaY} x${steps} at ${x},${y}`);
