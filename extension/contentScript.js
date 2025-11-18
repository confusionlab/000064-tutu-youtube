(() => {
  const OVERLAY_ID = "tutu-look-out-overlay";
  const BREAK_INTERVAL_MS = 0.1 * 60 * 1000;
  const BREAK_DURATION_MS = 60 * 1000;
  const INACTIVITY_TIMEOUT_MS = 3 * 1000;
  const ACCUMULATED_STORAGE_KEY = "tutu-look-out-accumulated-ms";

  if (window.__tutuLookOutsideLoaded) {
    return;
  }
  window.__tutuLookOutsideLoaded = true;

  const state = {
    video: null,
    playingSince: null,
    accumulatedMs: loadAccumulatedMs(),
    playbackTickerId: null,
    overlayTimeoutId: null,
    overlayAnimationFrame: null,
    overlayActive: false,
    wasPlayingBeforeBreak: false,
    inactivityTimeoutId: null
  };

  const observer = new MutationObserver(() => {
    attachToVideo(findPrimaryVideo());
  });

  function findPrimaryVideo() {
    return document.querySelector("video.html5-main-video");
  }

  function attachToVideo(video) {
    if (!video || state.video === video) {
      return;
    }

    detachFromVideo();

    state.video = video;
    state.playingSince = null;
    state.wasPlayingBeforeBreak = false;

    video.addEventListener("play", handlePlay, { passive: true });
    video.addEventListener("pause", handlePause, { passive: true });
    video.addEventListener("ended", handleEnded, { passive: true });
    video.addEventListener("ratechange", handleRateChange, { passive: true });

    ensurePlaybackTicker();
    resetInactivityTimer();
  }

  function detachFromVideo() {
    if (!state.video) {
      return;
    }

    commitPlayingTime();
    state.video.removeEventListener("play", handlePlay);
    state.video.removeEventListener("pause", handlePause);
    state.video.removeEventListener("ended", handleEnded);
    state.video.removeEventListener("ratechange", handleRateChange);

    state.video = null;
    state.playingSince = null;
    state.wasPlayingBeforeBreak = false;
  }

  function ensurePlaybackTicker() {
    if (state.playbackTickerId != null) {
      return;
    }
    state.playbackTickerId = window.setInterval(tickPlayback, 1000);
  }

  function clearPlaybackTicker() {
    if (state.playbackTickerId == null) {
      return;
    }
    window.clearInterval(state.playbackTickerId);
    state.playbackTickerId = null;
  }

  function tickPlayback() {
    const video = state.video;
    if (!video || video.paused || video.readyState < 2 || state.overlayActive) {
      commitPlayingTime();
      return;
    }

    const now = performance.now();
    if (state.playingSince == null) {
      state.playingSince = now;
      return;
    }

    const delta = now - state.playingSince;
    state.playingSince = now;
    state.accumulatedMs += delta * Math.max(video.playbackRate, 0.1);
    persistAccumulatedMs();

    if (state.accumulatedMs >= BREAK_INTERVAL_MS) {
      triggerBreak();
    }
  }

  function commitPlayingTime() {
    const video = state.video;
    if (!video || state.playingSince == null) {
      return;
    }
    const now = performance.now();
    const delta = now - state.playingSince;
    state.playingSince = null;
    state.accumulatedMs += delta * Math.max(video.playbackRate, 0.1);
    persistAccumulatedMs();
  }

  function handlePlay() {
    if (!state.video) {
      return;
    }
    state.playingSince = performance.now();
    ensurePlaybackTicker();
    resetInactivityTimer();
  }

  function handlePause() {
    commitPlayingTime();
    clearInactivityTimer();
  }

  function handleEnded() {
    commitPlayingTime();
    clearInactivityTimer();
  }

  function handleRateChange() {
    if (!state.video || state.video.paused) {
      return;
    }
    state.playingSince = performance.now();
  }

  function triggerBreak() {
    if (!state.video || state.overlayActive) {
      return;
    }

    state.overlayActive = true;
    state.wasPlayingBeforeBreak = !state.video.paused && !state.video.ended;
    state.video.pause();
    commitPlayingTime();
    state.accumulatedMs = 0;
    persistAccumulatedMs();
    clearInactivityTimer();

    const existingOverlay = document.getElementById(OVERLAY_ID);
    if (existingOverlay) {
      existingOverlay.remove();
    }

    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "2147483647";
    overlay.style.background = "rgba(0, 0, 0, 0.9)";
    overlay.style.display = "flex";
    overlay.style.flexDirection = "column";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.color = "#FFFFFF";
    overlay.style.fontFamily = "Roboto, Arial, sans-serif";
    overlay.style.textAlign = "center";
    overlay.style.padding = "2rem";
    overlay.style.boxSizing = "border-box";

    const title = document.createElement("h1");
    title.textContent = "Take a window break";
    title.style.fontSize = "3rem";
    title.style.marginBottom = "1rem";

    const message = document.createElement("p");
    message.textContent = "Pause for a minute to look outside and rest your eyes.";
    message.style.fontSize = "1.5rem";
    message.style.maxWidth = "40rem";
    message.style.margin = "0 0 2rem 0";

    const progressContainer = document.createElement("div");
    progressContainer.style.width = "100%";
    progressContainer.style.maxWidth = "40rem";
    progressContainer.style.height = "1rem";
    progressContainer.style.borderRadius = "999px";
    progressContainer.style.background = "rgba(255, 255, 255, 0.2)";
    progressContainer.style.overflow = "hidden";

    const progressBar = document.createElement("div");
    progressBar.style.width = "0%";
    progressBar.style.height = "100%";
    progressBar.style.background = "#00C853";
    progressBar.style.transition = "width 0.1s linear";

    progressContainer.appendChild(progressBar);
    overlay.appendChild(title);
    overlay.appendChild(message);
    overlay.appendChild(progressContainer);

    document.documentElement.appendChild(overlay);

    const start = performance.now();
    function step() {
      const elapsed = performance.now() - start;
      const ratio = Math.min(elapsed / BREAK_DURATION_MS, 1);
      progressBar.style.width = `${ratio * 100}%`;
      if (ratio < 1) {
        state.overlayAnimationFrame = requestAnimationFrame(step);
      }
    }
    state.overlayAnimationFrame = requestAnimationFrame(step);

    state.overlayTimeoutId = window.setTimeout(() => {
      cleanupOverlay(overlay);
      if (state.wasPlayingBeforeBreak && state.video) {
        state.video.play().catch(() => {});
      }
      state.overlayActive = false;
      state.wasPlayingBeforeBreak = false;
      state.playingSince = performance.now();
      persistAccumulatedMs();
      resetInactivityTimer();
    }, BREAK_DURATION_MS);
  }

  function cleanupOverlay(overlay) {
    if (state.overlayAnimationFrame != null) {
      cancelAnimationFrame(state.overlayAnimationFrame);
      state.overlayAnimationFrame = null;
    }
    if (state.overlayTimeoutId != null) {
      clearTimeout(state.overlayTimeoutId);
      state.overlayTimeoutId = null;
    }
    overlay.remove();
  }

  function clearOverlay(force = false) {
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay) {
      if (force) {
        cleanupOverlay(overlay);
        state.overlayActive = false;
        state.wasPlayingBeforeBreak = false;
      } else if (!state.overlayActive) {
        overlay.remove();
      }
    }
  }

  function resetInactivityTimer() {
    clearInactivityTimer();
    if (!shouldTrackInactivity()) {
      return;
    }
    state.inactivityTimeoutId = window.setTimeout(handleInactivityTimeout, INACTIVITY_TIMEOUT_MS);
  }

  function clearInactivityTimer() {
    if (state.inactivityTimeoutId != null) {
      window.clearTimeout(state.inactivityTimeoutId);
      state.inactivityTimeoutId = null;
    }
  }

  function shouldTrackInactivity() {
    const video = state.video;
    if (!video || state.overlayActive) {
      return false;
    }
    if (video.paused || video.ended) {
      return false;
    }
    return true;
  }

  function handleInactivityTimeout() {
    state.inactivityTimeoutId = null;
    if (!shouldTrackInactivity()) {
      return;
    }
    if (isFullscreenActive()) {
      resetInactivityTimer();
      return;
    }
    attemptEnterFullscreenWithRetry();
    resetInactivityTimer();
  }

  function isFullscreenActive() {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      return true;
    }
    const player = state.video && state.video.closest(".html5-video-player");
    return Boolean(player && player.classList.contains("ytp-fullscreen"));
  }

  function resolvePlayerApi() {
    const player = state.video && state.video.closest("ytd-player");
    if (!player) {
      return null;
    }
    if (typeof player.getPlayer === "function") {
      const api = player.getPlayer();
      if (api) {
        return api;
      }
    }
    if (player.player) {
      return player.player;
    }
    const appPlayer = document.querySelector("ytd-app")?.player_;
    if (appPlayer) {
      return appPlayer;
    }
    const globalPlayer = window.ytplayer && window.ytplayer.app && window.ytplayer.app.player_;
    return globalPlayer || null;
  }

  function enterFullscreen() {
    const htmlPlayer = state.video && state.video.closest(".html5-video-player");
    if (!htmlPlayer) {
      return false;
    }

    const playerApi = resolvePlayerApi();
    if (playerApi) {
      try {
        if (typeof playerApi.isFullscreen === "function" && playerApi.isFullscreen()) {
          return true;
        }
        if (typeof playerApi.setFullscreen === "function") {
          playerApi.setFullscreen(true);
          return true;
        }
        if (typeof playerApi.toggleFullscreen === "function") {
          playerApi.toggleFullscreen();
          return true;
        }
        if (typeof playerApi.toggleFullScreenMode === "function") {
          playerApi.toggleFullScreenMode();
          return true;
        }
      } catch (error) {
        console.debug("tutu: fullscreen via API failed", error);
      }
    }

    const button = htmlPlayer.querySelector(".ytp-fullscreen-button");
    if (button) {
      button.click();
      return true;
    }

    const requestTarget = document.documentElement;
    const request =
      requestTarget.requestFullscreen ||
      requestTarget.webkitRequestFullscreen ||
      requestTarget.mozRequestFullScreen ||
      requestTarget.msRequestFullscreen;
    if (typeof request === "function") {
      try {
        request.call(requestTarget);
        return true;
      } catch (error) {
        console.debug("tutu: fullscreen via Fullscreen API failed", error);
      }
    }

    return false;
  }

  function attemptEnterFullscreenWithRetry(retryCount = 0) {
    const success = enterFullscreen();
    if (success) {
      return;
    }
    if (retryCount >= 5) {
      return;
    }
    window.setTimeout(() => attemptEnterFullscreenWithRetry(retryCount + 1), 500);
  }

  function handleUserActivity() {
    resetInactivityTimer();
  }

  function initActivityTracking() {
    const options = { passive: true };
    ["mousemove", "mousedown", "keydown", "touchstart", "wheel"].forEach(eventName => {
      document.addEventListener(eventName, handleUserActivity, options);
    });
  }

  function initNavigationHooks() {
    window.addEventListener("yt-navigate-finish", () => {
      state.accumulatedMs = loadAccumulatedMs();
      state.playingSince = null;
      clearOverlay(true);
      attachToVideo(findPrimaryVideo());
    });
  }

  function bootstrap() {
    observer.observe(document, { childList: true, subtree: true });
    initActivityTracking();
    initNavigationHooks();
    attachToVideo(findPrimaryVideo());
  }

  bootstrap();

  window.addEventListener("beforeunload", () => {
    clearPlaybackTicker();
    clearInactivityTimer();
    observer.disconnect();
  });

  function loadAccumulatedMs() {
    try {
      const stored = window.sessionStorage.getItem(ACCUMULATED_STORAGE_KEY);
      const parsed = stored != null ? Number(stored) : NaN;
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
      return 0;
    } catch {
      return 0;
    }
  }

  function persistAccumulatedMs(value) {
    const target = typeof value === "number" ? value : state.accumulatedMs;
    try {
      window.sessionStorage.setItem(ACCUMULATED_STORAGE_KEY, String(Math.max(0, target)));
    } catch {
      // storage might be unavailable (e.g., private mode)
    }
  }
})();

