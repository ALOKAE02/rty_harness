// Surfer Agent: background relay. Content scripts can't call the local coach
// server directly from a public page, so they ask this worker to do it.
// It only ever talks to the coach server on 127.0.0.1:8787.
const COACH = "http://127.0.0.1:8787";
const PATHS = new Set(["/calibrate", "/label", "/screen", "/train", "/stats", "/demo", "/playbook"]);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.coach || !PATHS.has(msg.coach.path)) return;
  const { path, body } = msg.coach;
  fetch(COACH + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
    .then((r) => r.json())
    .then(sendResponse)
    .catch((e) => sendResponse({ error: "coach server unreachable: " + (e.message || e) }));
  return true;
});
