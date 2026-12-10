// Pause After Ad v1.1
//
// A tab gets "marked" when:
//   1. auto mode is on and Chrome opens a link in a BACKGROUND tab from another
//      tab (middle-click, Cmd/Ctrl-click, right-click > "Open link in new tab"),
//   2. or you use the extension's own context-menu item (works even if auto is off).
// The content script in a marked tab asks "should I pause?" when it loads, then
// pauses the video once any ads finish. Marks are kept in session storage so they
// survive the service worker going to sleep, and expire after 5 minutes.

const MARK_TTL_MS = 5 * 60 * 1000;

// All mark reads/writes go through one queue, so a tab's "should I pause?"
// question is always answered after the tab's creation has been processed,
// even when the page loads almost instantly.
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

async function getMarks() {
  const { marks = {} } = await chrome.storage.session.get("marks");
  const now = Date.now();
  for (const id of Object.keys(marks)) {
    if (now - marks[id] > MARK_TTL_MS) delete marks[id];
  }
  return marks;
}

async function markTab(tabId) {
  const marks = await getMarks();
  marks[tabId] = Date.now();
  await chrome.storage.session.set({ marks });
}

async function unmarkTab(tabId) {
  const marks = await getMarks();
  if (!(tabId in marks)) return;
  delete marks[tabId];
  await chrome.storage.session.set({ marks });
}

async function isAutoOn() {
  const { autoMode = true } = await chrome.storage.local.get("autoMode");
  return autoMode;
}

async function refreshBadge() {
  const on = await isAutoOn();
  await chrome.action.setBadgeText({ text: on ? "" : "OFF" });
  await chrome.action.setBadgeBackgroundColor({ color: "#777" });
  await chrome.action.setTitle({
    title: on
      ? "Pause After Ad: auto mode ON (click to turn off)"
      : "Pause After Ad: auto mode OFF (click to turn on)"
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "open-and-pause",
    title: "Open link in new tab + pause video",
    contexts: ["link"]
  });
  refreshBadge();
});
chrome.runtime.onStartup.addListener(refreshBadge);

// Toolbar icon toggles auto mode.
chrome.action.onClicked.addListener(async () => {
  await chrome.storage.local.set({ autoMode: !(await isAutoOn()) });
  refreshBadge();
});

// Auto mode: a link opened from another tab into a background tab.
// openerTabId is set for links opened from a page; Cmd+T, bookmarks, restored
// sessions etc. have none. Foreground opens (Cmd+Shift-click, normal clicks on
// target=_blank links) are left alone, since you are about to watch those.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.active) return;
  enqueue(async () => {
    if (tab.openerTabId === undefined) {
      // Some paths (e.g. tabs opened by other extensions) only get their
      // opener attached a moment after creation, so look once more.
      await new Promise((r) => setTimeout(r, 50));
      try {
        tab = await chrome.tabs.get(tab.id);
      } catch (e) {
        return; // tab already closed
      }
      if (tab.openerTabId === undefined || tab.active) return;
    }
    if (!(await isAutoOn())) return;
    await markTab(tab.id);
  });
});

// Manual context-menu item (original behaviour).
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "open-and-pause") return;
  const newTab = await chrome.tabs.create({
    url: info.linkUrl,
    active: false,
    openerTabId: tab?.id,
    index: tab ? tab.index + 1 : undefined
  });
  await enqueue(() => markTab(newTab.id));
});

// Chrome will not start loading media in a tab that has never been shown.
// To release that, show the tab for an instant and switch straight back to
// the tab you were on. Wakes run one at a time.
const wakeWaiters = new Map();
let wakeChain = Promise.resolve();

function wakeTab(tab) {
  wakeChain = wakeChain.then(() => doWake(tab));
}

async function doWake(tab) {
  try {
    tab = await chrome.tabs.get(tab.id);
    if (tab.active) return;
    const [previous] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (!previous) return;

    const shown = new Promise((resolve) => {
      wakeWaiters.set(tab.id, resolve);
      setTimeout(resolve, 500); // safety net if the page never answers
    });
    await chrome.tabs.update(tab.id, { active: true });
    await shown;
    wakeWaiters.delete(tab.id);

    // Switch back, unless you moved somewhere else in the meantime.
    const [current] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (current && current.id === tab.id) {
      await chrome.tabs.update(previous.id, { active: true });
    }
  } catch (e) {
    // tab closed mid-wake; nothing to do
  } finally {
    wakeWaiters.delete(tab.id);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  if (msg.action === "should-pause") {
    enqueue(getMarks).then((marks) => sendResponse({ pause: tabId in marks }));
    return true; // async response
  }
  if (msg.action === "need-visible") {
    wakeTab(sender.tab);
    return;
  }
  if (msg.action === "now-visible") {
    const done = wakeWaiters.get(tabId);
    if (done) done();
    return;
  }
  if (msg.action === "handled") {
    enqueue(() => unmarkTab(tabId));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => unmarkTab(tabId));
});
