// Surfer Agent: demo relay (on YouTube watch pages only).
// Lets frame pairs grabbed from a gameplay video reach the local coach server,
// which a web page can't call directly. Only messages tagged "surfer-demo" from
// this same window are relayed, and only to the /demo and /playbook endpoints.
window.addEventListener("message", (e) => {
  if (e.source !== window || !e.data || e.data.source !== "surfer-demo") return;
  const { id, path, body } = e.data;
  if (path !== "/demo" && path !== "/playbook") return;
  chrome.runtime.sendMessage({ coach: { path, body } })
    .then((res) => window.postMessage({ source: "surfer-demo-reply", id, res }, location.origin))
    .catch((err) => window.postMessage({ source: "surfer-demo-reply", id, res: { error: String(err) } }, location.origin));
});
