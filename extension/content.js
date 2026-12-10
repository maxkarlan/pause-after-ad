// On load, ask the background script whether this tab was opened in the
// background (or via the context-menu item) and should auto-pause.
let pauseStarted = false;

function checkIn() {
  if (pauseStarted) return;
  chrome.runtime.sendMessage({ action: "should-pause" }, (res) => {
    if (chrome.runtime.lastError || !res || !res.pause || pauseStarted) return;
    pauseStarted = true;
    startPauseAfterAd();
    watchForStuckVideo();
  });
}

// Tell the background script we found the video, so the mark is cleared and
// later navigations in this tab play normally.
function markHandled() {
  chrome.runtime.sendMessage({ action: "handled" }, () => void chrome.runtime.lastError);
}

// Chrome refuses to start loading media in a tab that has never been looked
// at, so a video in a freshly opened background tab just spins until you
// switch to it. There is no setting or API to turn that off; the only thing
// that releases it is the tab being shown once. So when we see a video that is
// stuck this way, we ask the background script to show this tab for an instant
// and switch straight back.
function watchForStuckVideo() {
  const isYouTubeWatch =
    location.hostname.includes("youtube.com") && location.pathname.startsWith("/watch");
  const MAX_REQUESTS = 2;
  const startedAt = Date.now();
  let stuckChecks = 0;
  let requests = 0;
  let lastRequestAt = 0;

  const timer = setInterval(() => {
    if (!document.hidden || Date.now() - startedAt > 60000 || requests >= MAX_REQUESTS) {
      clearInterval(timer);
      return;
    }
    const video = document.querySelector("video");
    if (!video) return;
    if (video.readyState > 0 || video.currentTime > 0) {
      clearInterval(timer); // it loaded on its own, nothing to do
      return;
    }
    // readyState 0 = nothing loaded. networkState 2 = "loading" (the stuck spinner).
    const looksStuck = video.networkState === 2 || !!video.currentSrc || isYouTubeWatch;
    stuckChecks = looksStuck ? stuckChecks + 1 : 0;
    if (stuckChecks >= 2 && Date.now() - lastRequestAt > 5000) {
      requests++;
      lastRequestAt = Date.now();
      stuckChecks = 0;
      chrome.runtime.sendMessage({ action: "need-visible" }, () => void chrome.runtime.lastError);
    }
  }, 500);
}

// Lets the background script switch back the moment this tab has been shown.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && pauseStarted) {
    chrome.runtime.sendMessage({ action: "now-visible" }, () => void chrome.runtime.lastError);
  }
});

checkIn();

function startPauseAfterAd() {
  const isYouTube = location.hostname.includes("youtube.com");

  if (isYouTube) {
    handleYouTube();
  } else {
    handleGenericVideo();
  }
}

// --- YouTube-specific logic ---

function handleYouTube() {
  const TIMEOUT_MS = 120000; // 2 minutes max wait
  const startTime = Date.now();

  function tryHandle() {
    const player = document.querySelector("#movie_player");

    if (!player) {
      // Player not in DOM yet — wait and retry
      if (Date.now() - startTime > TIMEOUT_MS) return;
      setTimeout(tryHandle, 500);
      return;
    }

    markHandled();
    if (isAdPlaying(player)) {
      waitForAdToFinish(player);
    } else {
      // No ad — pause once the video starts playing
      pauseOnceVideoPlays();
    }
  }

  // YouTube SPAs may take a moment to set up the player
  tryHandle();
}

function isAdPlaying(player) {
  return player.classList.contains("ad-showing");
}

function trySkipAd() {
  // YouTube has used multiple selectors for the skip button over time
  const skipSelectors = [
    ".ytp-skip-ad-button",
    ".ytp-ad-skip-button",
    ".ytp-ad-skip-button-modern",
    'button.ytp-ad-skip-button',
    '.ytp-ad-skip-button-container button',
  ];

  for (const selector of skipSelectors) {
    const btn = document.querySelector(selector);
    if (btn && btn.offsetParent !== null) {
      btn.click();
      return true;
    }
  }
  return false;
}

function waitForAdToFinish(player) {
  // Continuously try to skip ads while they're playing
  const skipInterval = setInterval(() => {
    if (isAdPlaying(player)) {
      trySkipAd();
    } else {
      clearInterval(skipInterval);
    }
  }, 500);

  // Watch for the ad-showing class to be removed
  const observer = new MutationObserver(() => {
    if (!isAdPlaying(player)) {
      observer.disconnect();
      clearInterval(skipInterval);
      // Small delay to let the real video start
      setTimeout(() => {
        pauseVideo();
      }, 300);
    }
  });

  observer.observe(player, {
    attributes: true,
    attributeFilter: ["class"]
  });

  // Also poll as a safety net (class changes can sometimes be missed)
  const interval = setInterval(() => {
    if (!isAdPlaying(player)) {
      clearInterval(interval);
      clearInterval(skipInterval);
      observer.disconnect();
      setTimeout(() => {
        pauseVideo();
      }, 300);
    }
  }, 500);

  // Timeout: stop watching after 2 minutes
  setTimeout(() => {
    observer.disconnect();
    clearInterval(interval);
    clearInterval(skipInterval);
  }, 120000);
}

function pauseVideo() {
  const video = document.querySelector("video");
  if (video && !video.paused) {
    video.pause();
  } else if (video && video.paused) {
    // Already paused, but might autoplay — listen for play
    video.addEventListener("playing", function oncePlaying() {
      video.removeEventListener("playing", oncePlaying);
      video.pause();
    }, { once: true });

    // If it never plays within 5s, we're done
    setTimeout(() => {
      video.removeEventListener("playing", () => {});
    }, 5000);
  }
}

function pauseOnceVideoPlays() {
  const video = document.querySelector("video");

  if (video) {
    if (!video.paused && video.readyState >= 2) {
      // Already playing — pause it
      video.pause();
      return;
    }

    // Wait for it to start playing
    video.addEventListener("playing", function oncePlaying() {
      video.removeEventListener("playing", oncePlaying);
      // Check we're not in an ad now (YouTube can start ads late)
      const player = document.querySelector("#movie_player");
      if (player && isAdPlaying(player)) {
        waitForAdToFinish(player);
      } else {
        video.pause();
      }
    }, { once: true });
  } else {
    // No video element yet — watch for it
    waitForVideoElement((vid) => {
      vid.addEventListener("playing", function oncePlaying() {
        vid.removeEventListener("playing", oncePlaying);
        const player = document.querySelector("#movie_player");
        if (player && isAdPlaying(player)) {
          waitForAdToFinish(player);
        } else {
          vid.pause();
        }
      }, { once: true });
    });
  }
}

// --- Generic HTML5 video logic ---

function handleGenericVideo() {
  const video = document.querySelector("video");

  if (video) {
    attachGenericPause(video);
  } else {
    waitForVideoElement((vid) => {
      attachGenericPause(vid);
    });
  }
}

function attachGenericPause(video) {
  markHandled();
  if (!video.paused && video.readyState >= 2) {
    video.pause();
    return;
  }

  video.addEventListener("playing", function oncePlaying() {
    video.removeEventListener("playing", oncePlaying);
    video.pause();
  }, { once: true });
}

// --- Shared utilities ---

function waitForVideoElement(callback) {
  const TIMEOUT_MS = 60000;
  const startTime = Date.now();

  const observer = new MutationObserver(() => {
    const video = document.querySelector("video");
    if (video) {
      observer.disconnect();
      clearInterval(interval);
      callback(video);
    } else if (Date.now() - startTime > TIMEOUT_MS) {
      observer.disconnect();
      clearInterval(interval);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  // Safety net polling
  const interval = setInterval(() => {
    const video = document.querySelector("video");
    if (video) {
      clearInterval(interval);
      observer.disconnect();
      callback(video);
    } else if (Date.now() - startTime > TIMEOUT_MS) {
      clearInterval(interval);
      observer.disconnect();
    }
  }, 1000);
}
