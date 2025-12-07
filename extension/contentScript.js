(() => {
  const OVERLAY_ID = "tutu-look-out-overlay";
  const TIMER_ID = "tutu-break-timer";
  const BREAK_INTERVAL_MS = 18 * 60 * 1000;
  const BREAK_DURATION_MS = 120 * 1000;
  const INACTIVITY_TIMEOUT_MS = 3 * 1000;
  const ACCUMULATED_STORAGE_KEY = "tutu-look-out-accumulated-ms";
  const BREAK_STORAGE_KEY = "tutu-look-out-active-break";
  const TIMER_VISIBLE_KEY = "tutu-timer-visible";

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
    inactivityTimeoutId: null,
    breakDeadline: null,
    fullscreenPrimed: false,
    theaterModeCheckTimeoutId: null,
    lastTheaterModeState: null,
    timerUpdateIntervalId: null,
    timerVisible: loadTimerVisibility()
  };

  applyStoredBreakState();

  const observer = new MutationObserver(() => {
    attachToVideo(findPrimaryVideo());
    debouncedRemoveShorts();
  });

  let shortsRemovalTimeoutId = null;
  function debouncedRemoveShorts() {
    if (shortsRemovalTimeoutId != null) {
      return;
    }
    shortsRemovalTimeoutId = window.setTimeout(() => {
      shortsRemovalTimeoutId = null;
      removeShortsElements();
    }, 200);
  }
  
  const theaterModeObserver = new MutationObserver(() => {
    // Only check if theater mode was disabled (debounced)
    debouncedTheaterModeCheck();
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
    if (!state.overlayActive) {
      state.wasPlayingBeforeBreak = false;
    }

    video.addEventListener("play", handlePlay, { passive: true });
    video.addEventListener("pause", handlePause, { passive: true });
    video.addEventListener("ended", handleEnded, { passive: true });
    video.addEventListener("ratechange", handleRateChange, { passive: true });

    if (state.overlayActive) {
      try {
        video.pause();
      } catch {
        // ignore pause errors (e.g., autoplay restrictions)
      }
    }

    ensurePlaybackTicker();
    resetInactivityTimer();
    startTimerUpdates();
    // Delay to ensure player container is ready
    window.setTimeout(() => {
      state.lastTheaterModeState = null;
      ensureTheaterMode();
    }, 200);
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
      updateTimerDisplay();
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
    updateTimerDisplay();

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
    if (state.overlayActive) {
      try {
        state.video.pause();
      } catch {
        // ignore pause errors
      }
      return;
    }
    state.playingSince = performance.now();
    ensurePlaybackTicker();
    resetInactivityTimer();
    startTimerUpdates();
  }

  function handlePause() {
    commitPlayingTime();
    clearInactivityTimer();
    updateTimerDisplay();
  }

  function handleEnded() {
    commitPlayingTime();
    clearInactivityTimer();
    updateTimerDisplay();
  }

  function handleRateChange() {
    if (!state.video || state.video.paused) {
      return;
    }
    state.playingSince = performance.now();
  }

  function primeFullscreenPermission() {
    if (state.fullscreenPrimed) {
      return;
    }
    
    // If already in fullscreen, permission is already granted
    if (isFullscreenActive()) {
      state.fullscreenPrimed = true;
      return;
    }
    
    const htmlPlayer = state.video && state.video.closest(".html5-video-player");
    if (!htmlPlayer) {
      return;
    }

    // Try to prime fullscreen permission by briefly entering and exiting fullscreen
    // This only works if called in response to a user gesture
    const playerApi = resolvePlayerApi();
    let enteredFullscreen = false;

    if (playerApi) {
      try {
        if (typeof playerApi.setFullscreen === "function") {
          playerApi.setFullscreen(true);
          enteredFullscreen = true;
        } else if (typeof playerApi.toggleFullscreen === "function") {
          if (!playerApi.isFullscreen || !playerApi.isFullscreen()) {
            playerApi.toggleFullscreen();
            enteredFullscreen = true;
          }
        }
      } catch (error) {
        console.debug("tutu: fullscreen priming via API failed", error);
      }
    }

    if (!enteredFullscreen) {
      const button = htmlPlayer.querySelector(".ytp-fullscreen-button");
      if (button) {
        button.click();
        enteredFullscreen = true;
      }
    }

    if (enteredFullscreen) {
      state.fullscreenPrimed = true;
      // Exit fullscreen immediately to restore normal view
      // Use a small delay to ensure the fullscreen API registers the permission
      window.setTimeout(() => {
        exitFullscreen();
      }, 100);
    }
  }

  function exitFullscreen() {
    const playerApi = resolvePlayerApi();
    if (playerApi) {
      try {
        if (typeof playerApi.setFullscreen === "function") {
          playerApi.setFullscreen(false);
          return;
        }
        if (typeof playerApi.toggleFullscreen === "function") {
          if (playerApi.isFullscreen && playerApi.isFullscreen()) {
            playerApi.toggleFullscreen();
            return;
          }
        }
      } catch (error) {
        console.debug("tutu: exit fullscreen via API failed", error);
      }
    }

    const htmlPlayer = state.video && state.video.closest(".html5-video-player");
    if (htmlPlayer) {
      const button = htmlPlayer.querySelector(".ytp-fullscreen-button");
      if (button) {
        button.click();
        return;
      }
    }

    if (document.fullscreenElement || document.webkitFullscreenElement) {
      const exit =
        document.exitFullscreen ||
        document.webkitExitFullscreen ||
        document.mozCancelFullScreen ||
        document.msExitFullscreen;
      if (typeof exit === "function") {
        try {
          exit.call(document);
        } catch (error) {
          console.debug("tutu: exit fullscreen via Fullscreen API failed", error);
        }
      }
    }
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
    updateTimerDisplay();
    clearInactivityTimer();

    state.breakDeadline = Date.now() + BREAK_DURATION_MS;
    persistBreakState({
      breakDeadline: state.breakDeadline,
      wasPlaying: state.wasPlayingBeforeBreak
    });
    startBreakOverlay({ force: true });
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

  function isTheaterModeActive() {
    const player = state.video && state.video.closest("ytd-player");
    if (!player) {
      return false;
    }
    // Check for theater mode class first (most reliable)
    const playerContainer = document.querySelector("#player-container-outer");
    if (playerContainer) {
      const hasTheaterClass = playerContainer.classList.contains("theater");
      if (hasTheaterClass) {
        state.lastTheaterModeState = true;
        return true;
      }
    }
    // Check player API as fallback
    const playerApi = resolvePlayerApi();
    if (playerApi) {
      try {
        if (typeof playerApi.getSize === "function") {
          const size = playerApi.getSize();
          const isTheater = size === "theater" || size === "THEATER";
          if (isTheater) {
            state.lastTheaterModeState = true;
            return true;
          }
        }
        if (typeof playerApi.isTheaterMode === "function") {
          const isTheater = playerApi.isTheaterMode() === true;
          if (isTheater) {
            state.lastTheaterModeState = true;
            return true;
          }
        }
      } catch (error) {
        console.debug("tutu: theater mode check via API failed", error);
      }
    }
    state.lastTheaterModeState = false;
    return false;
  }

  function enableTheaterMode() {
    if (isTheaterModeActive()) {
      return true;
    }

    const htmlPlayer = state.video && state.video.closest(".html5-video-player");
    if (!htmlPlayer) {
      return false;
    }

    const playerApi = resolvePlayerApi();
    if (playerApi) {
      try {
        // Try setSize method
        if (typeof playerApi.setSize === "function") {
          playerApi.setSize("theater");
          return true;
        }
        // Try toggleTheaterMode if not already in theater mode
        if (typeof playerApi.toggleTheaterMode === "function") {
          if (typeof playerApi.isTheaterMode === "function" && !playerApi.isTheaterMode()) {
            playerApi.toggleTheaterMode();
            return true;
          }
        }
      } catch (error) {
        console.debug("tutu: theater mode via API failed", error);
      }
    }

    // Fallback: click the theater mode button
    const button = htmlPlayer.querySelector(".ytp-size-button");
    if (button) {
      button.click();
      return true;
    }

    // Alternative selector for theater button
    const theaterButton = document.querySelector("button.ytp-button[aria-label*='Theater'], button.ytp-button[title*='Theater'], button.ytp-size-button");
    if (theaterButton) {
      theaterButton.click();
      return true;
    }

    return false;
  }

  function debouncedTheaterModeCheck() {
    if (state.theaterModeCheckTimeoutId != null) {
      clearTimeout(state.theaterModeCheckTimeoutId);
    }
    state.theaterModeCheckTimeoutId = window.setTimeout(() => {
      state.theaterModeCheckTimeoutId = null;
      ensureTheaterMode();
    }, 300);
  }

  function ensureTheaterMode() {
    if (!state.video) {
      return;
    }
    
    // Don't force theater mode if user is in fullscreen
    if (isFullscreenActive()) {
      return;
    }

    // Store previous state before checking
    const previousState = state.lastTheaterModeState;
    
    // Check current state (this updates lastTheaterModeState)
    const currentlyActive = isTheaterModeActive();
    
    // Only enable if not currently active
    // Only toggle if:
    // 1. We haven't checked yet (previousState is null), OR
    // 2. It was previously active and now it's not (theater mode was disabled)
    if (!currentlyActive && (previousState === null || previousState === true)) {
      enableTheaterMode();
    }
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

  function blockInputDuringBreak(event) {
    if (!state.overlayActive) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  }

  function handleUserActivity(event) {
    resetInactivityTimer();
    
    // Prime fullscreen permission on first user interaction
    // Browsers require fullscreen to be triggered by a user gesture
    // We prime permission by briefly entering/exiting fullscreen during the first gesture
    if (!state.fullscreenPrimed && event && (event.type === "click" || event.type === "mousedown" || event.type === "touchstart")) {
      // Prime immediately to stay within the gesture event window
      // The browser allows async fullscreen requests initiated during a gesture
      if (!state.fullscreenPrimed) {
        primeFullscreenPermission();
      }
    }
  }

  function initActivityTracking() {
    const options = { passive: true };
    ["mousemove", "mousedown", "keydown", "touchstart", "wheel"].forEach(eventName => {
      document.addEventListener(eventName, handleUserActivity, options);
    });
    
    // Mark fullscreen as primed if user manually enters fullscreen
    // Re-enable theater mode when exiting fullscreen
    const fullscreenEvents = ["fullscreenchange", "webkitfullscreenchange", "mozfullscreenchange", "MSFullscreenChange"];
    fullscreenEvents.forEach(eventName => {
      document.addEventListener(eventName, () => {
        if (isFullscreenActive()) {
          state.fullscreenPrimed = true;
        } else {
          // Re-enable theater mode when exiting fullscreen
          window.setTimeout(() => {
            // Reset state to force check
            state.lastTheaterModeState = null;
            ensureTheaterMode();
          }, 100);
        }
      }, options);
    });
  }

  function initNavigationHooks() {
    window.addEventListener("yt-navigate-finish", () => {
      injectTheaterModeHideStyles();
      injectShortsHideStyles();
      removeShortsElements();
      state.accumulatedMs = loadAccumulatedMs();
      state.playingSince = null;
      applyStoredBreakState();
      attachToVideo(findPrimaryVideo());
      restoreBreakIfNeeded();
      updateTimerDisplay();
      // Delay to ensure player is ready
      window.setTimeout(() => {
        // Reset state to force check
        state.lastTheaterModeState = null;
        ensureTheaterMode();
      }, 500);
      // Remove shorts elements again after content loads
      window.setTimeout(removeShortsElements, 1000);
      window.setTimeout(removeShortsElements, 2000);
    });
  }

  function injectTheaterModeHideStyles() {
    const styleId = "tutu-hide-theater-button";
    if (document.getElementById(styleId)) {
      return;
    }
    
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      .ytp-size-button {
        display: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  function injectShortsHideStyles() {
    const styleId = "tutu-hide-shorts";
    if (document.getElementById(styleId)) {
      return;
    }
    
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      /* Hide Shorts tab in navigation/guide menu */
      ytd-guide-entry-renderer:has(a[title="Shorts"]),
      ytd-mini-guide-entry-renderer:has(a[title="Shorts"]),
      ytd-guide-entry-renderer a[title="Shorts"],
      ytd-mini-guide-entry-renderer a[title="Shorts"],
      a[title="Shorts"].yt-simple-endpoint,
      
      /* Hide Shorts shelf on homepage */
      ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
      ytd-rich-section-renderer:has([is-shorts]),
      ytd-reel-shelf-renderer,
      
      /* Hide Shorts in search results */
      ytd-reel-shelf-renderer,
      ytd-video-renderer:has(a[href*="/shorts/"]),
      ytd-search ytd-reel-shelf-renderer,
      
      /* Hide Shorts tab on channel pages */
      yt-tab-shape[tab-title="Shorts"],
      tp-yt-paper-tab:has([title="Shorts"]),
      .tab-content:has(a[href*="/shorts"]),
      yt-chip-cloud-chip-renderer:has(yt-formatted-string[title="Shorts"]),
      
      /* Hide Shorts in sidebar/related videos */
      ytd-compact-video-renderer:has(a[href*="/shorts/"]),
      
      /* Hide Shorts in subscription feed */
      ytd-grid-video-renderer:has(a[href*="/shorts/"]),
      ytd-rich-item-renderer:has(a[href*="/shorts/"]),
      
      /* Hide Shorts remix button */
      ytd-reel-video-renderer,
      .ytd-shorts,
      
      /* Hide "Shorts remixing this video" section */
      ytd-reel-shelf-renderer,
      
      /* Hide Shorts in notifications */
      ytd-notification-renderer:has(a[href*="/shorts/"]),
      
      /* Hide Shorts pivot bar item */
      yt-chip-cloud-chip-renderer:has([href*="/shorts"]),
      ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer:has(yt-formatted-string[title="Shorts"]),
      
      /* Hide Shorts section headers */
      #title-container:has(a[href*="/shorts"]),
      
      /* Hide entire Shorts page redirect elements */
      ytd-browse[page-subtype="shorts"],
      
      /* Additional Shorts elements */
      [is-shorts],
      ytd-rich-shelf-renderer[is-shorts],
      ytd-rich-section-renderer:has(#rich-shelf-header a[href*="/shorts"])
      {
        display: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  function removeShortsElements() {
    // Remove Shorts links from guide menu (sidebar)
    const shortsGuideEntries = document.querySelectorAll('ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer');
    shortsGuideEntries.forEach(entry => {
      const link = entry.querySelector('a[title="Shorts"], a[href*="/shorts"]');
      if (link) {
        entry.remove();
      }
    });

    // Remove Shorts shelf on homepage
    const shortsShelves = document.querySelectorAll('ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts]');
    shortsShelves.forEach(shelf => shelf.remove());

    // Remove Shorts from rich sections
    const richSections = document.querySelectorAll('ytd-rich-section-renderer');
    richSections.forEach(section => {
      if (section.querySelector('[is-shorts], ytd-rich-shelf-renderer[is-shorts], a[href*="/shorts"]')) {
        section.remove();
      }
    });

    // Remove individual Shorts videos from feeds
    const shortsVideos = document.querySelectorAll(`
      ytd-video-renderer:has(a[href*="/shorts/"]),
      ytd-compact-video-renderer:has(a[href*="/shorts/"]),
      ytd-grid-video-renderer:has(a[href*="/shorts/"]),
      ytd-rich-item-renderer:has(a[href*="/shorts/"])
    `);
    shortsVideos.forEach(video => video.remove());

    // Remove Shorts tab from channel pages
    const shortsTabs = document.querySelectorAll('yt-tab-shape[tab-title="Shorts"], tp-yt-paper-tab');
    shortsTabs.forEach(tab => {
      if (tab.getAttribute('tab-title') === 'Shorts' || tab.querySelector('[title="Shorts"]')) {
        tab.remove();
      }
    });

    // Remove Shorts filter chips
    const shortsChips = document.querySelectorAll('yt-chip-cloud-chip-renderer');
    shortsChips.forEach(chip => {
      const text = chip.querySelector('yt-formatted-string');
      if (text && text.textContent.trim() === 'Shorts') {
        chip.remove();
      }
    });
  }

  function bootstrap() {
    injectTheaterModeHideStyles();
    injectShortsHideStyles();
    removeShortsElements();
    
    observer.observe(document, { childList: true, subtree: true });
    
    // Observe player container for theater mode changes (only on class changes)
    const observeTheaterMode = () => {
      const playerContainer = document.querySelector("#player-container-outer");
      if (playerContainer) {
        theaterModeObserver.observe(playerContainer, {
          attributes: true,
          attributeFilter: ["class"],
          subtree: false
        });
        // Initialize state
        state.lastTheaterModeState = playerContainer.classList.contains("theater");
      } else {
        // Retry if player container not ready
        window.setTimeout(observeTheaterMode, 500);
      }
    };
    observeTheaterMode();
    
    initActivityTracking();
    initNavigationHooks();
    ["keydown", "keypress", "keyup"].forEach(eventName => {
      document.addEventListener(eventName, blockInputDuringBreak, true);
    });
    attachToVideo(findPrimaryVideo());
    restoreBreakIfNeeded();
    addSettingsToggle();
    startTimerUpdates();
    
    // Initial theater mode setup with delay
    window.setTimeout(() => {
      state.lastTheaterModeState = null;
      ensureTheaterMode();
    }, 1000);
  }

  bootstrap();

  window.addEventListener("beforeunload", () => {
    clearPlaybackTicker();
    clearInactivityTimer();
    stopTimerUpdates();
    removeTimerDisplay();
    if (state.theaterModeCheckTimeoutId != null) {
      clearTimeout(state.theaterModeCheckTimeoutId);
      state.theaterModeCheckTimeoutId = null;
    }
    if (shortsRemovalTimeoutId != null) {
      clearTimeout(shortsRemovalTimeoutId);
      shortsRemovalTimeoutId = null;
    }
    observer.disconnect();
    theaterModeObserver.disconnect();
    ["keydown", "keypress", "keyup"].forEach(eventName => {
      document.removeEventListener(eventName, blockInputDuringBreak, true);
    });
  });

  function applyStoredBreakState() {
    const stored = loadStoredBreakState();
    if (!stored) {
      state.breakDeadline = null;
      state.overlayActive = false;
      state.wasPlayingBeforeBreak = false;
      return;
    }
    state.breakDeadline = stored.breakDeadline;
    state.wasPlayingBeforeBreak = Boolean(stored.wasPlaying);
    state.overlayActive = true;
  }

  function restoreBreakIfNeeded() {
    if (!state.overlayActive || !state.breakDeadline) {
      return;
    }

    const remaining = getRemainingBreakMs();
    if (remaining <= 0) {
      finishBreak({ resumePlayback: false });
      return;
    }

    if (!document.getElementById(OVERLAY_ID)) {
      startBreakOverlay({ force: true });
    } else if (state.overlayTimeoutId == null) {
      state.overlayTimeoutId = window.setTimeout(() => finishBreak(), remaining);
    }

    if (state.video) {
      try {
        state.video.pause();
      } catch {
        // ignore pause errors
      }
    }
  }

  function startBreakOverlay(options = {}) {
    const { force = false } = options;
    if (!state.breakDeadline) {
      return;
    }

    const remaining = getRemainingBreakMs();
    if (remaining <= 0) {
      finishBreak({ resumePlayback: false });
      return;
    }

    const existingOverlay = document.getElementById(OVERLAY_ID);
    if (existingOverlay) {
      if (!force) {
        return;
      }
      cleanupOverlay(existingOverlay);
    }

    state.overlayActive = true;

    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "2147483647";
    overlay.style.background = "#000000";
    overlay.style.display = "flex";
    overlay.style.flexDirection = "column";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.color = "#FFFFFF";
    overlay.style.fontFamily = "Roboto, Arial, sans-serif";
    overlay.style.textAlign = "center";
    overlay.style.padding = "2rem";
    overlay.style.boxSizing = "border-box";
    overlay.style.pointerEvents = "auto";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.tabIndex = -1;

    const title = document.createElement("h1");
    title.textContent = "🪟👀 Look Outside!";
    title.style.fontSize = "3rem";
    title.style.marginBottom = "1rem";

    const message = document.createElement("p");
    message.textContent = "Take a window break for your eyes.";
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
    progressBar.style.background = "#808080";
    progressBar.style.transition = "width 0.1s linear";

    progressContainer.appendChild(progressBar);
    overlay.appendChild(title);
    overlay.appendChild(message);
    overlay.appendChild(progressContainer);

    document.documentElement.appendChild(overlay);

    try {
      overlay.focus({ preventScroll: true });
    } catch {
      // focus might fail in some contexts, safe to ignore
    }

    const updateProgress = () => {
      const remainingNow = getRemainingBreakMs();
      const ratio = Math.min(Math.max(1 - remainingNow / BREAK_DURATION_MS, 0), 1);
      progressBar.style.width = `${ratio * 100}%`;
      if (remainingNow > 0) {
        state.overlayAnimationFrame = requestAnimationFrame(updateProgress);
      }
    };

    state.overlayAnimationFrame = requestAnimationFrame(updateProgress);

    if (state.overlayTimeoutId != null) {
      clearTimeout(state.overlayTimeoutId);
    }
    state.overlayTimeoutId = window.setTimeout(() => finishBreak(), remaining);
  }

  function getRemainingBreakMs() {
    if (!state.breakDeadline) {
      return 0;
    }
    return Math.max(0, state.breakDeadline - Date.now());
  }

  function finishBreak(options = {}) {
    const { resumePlayback = true } = options;
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay) {
      cleanupOverlay(overlay);
    }

    clearBreakState();

    state.overlayActive = false;
    state.breakDeadline = null;
    state.accumulatedMs = 0;
    persistAccumulatedMs();
    updateTimerDisplay();

    const shouldResume = resumePlayback && state.wasPlayingBeforeBreak && state.video;
    const video = state.video;
    state.wasPlayingBeforeBreak = false;

    if (shouldResume) {
      video.play().catch(() => {});
    }

    if (state.video) {
      state.playingSince = performance.now();
      resetInactivityTimer();
    }
  }

  function loadStoredBreakState() {
    try {
      const raw = window.sessionStorage.getItem(BREAK_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.breakDeadline !== "number") {
        window.sessionStorage.removeItem(BREAK_STORAGE_KEY);
        return null;
      }
      if (parsed.breakDeadline <= Date.now()) {
        window.sessionStorage.removeItem(BREAK_STORAGE_KEY);
        return null;
      }
      return {
        breakDeadline: parsed.breakDeadline,
        wasPlaying: Boolean(parsed.wasPlaying)
      };
    } catch {
      return null;
    }
  }

  function persistBreakState(data) {
    try {
      window.sessionStorage.setItem(BREAK_STORAGE_KEY, JSON.stringify(data));
    } catch {
      // storage might be unavailable (e.g., private mode)
    }
  }

  function clearBreakState() {
    try {
      window.sessionStorage.removeItem(BREAK_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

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

  function getTimeUntilBreak() {
    if (state.overlayActive) {
      return null; // Already in break
    }
    
    if (!state.video || state.video.paused || state.video.ended) {
      return null; // Not playing
    }

    // accumulatedMs already accounts for playback rate
    // Calculate remaining time at normal playback speed
    const remaining = BREAK_INTERVAL_MS - state.accumulatedMs;
    if (remaining <= 0) {
      return 0;
    }
    
    // If video is playing, we need to account for current playback rate
    // Time remaining = remaining accumulated time / current playback rate
    const playbackRate = Math.max(state.video.playbackRate || 1, 0.1);
    return remaining / playbackRate;
  }

  function formatTime(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  }

  function updateTimerDisplay() {
    if (!state.timerVisible) {
      removeTimerDisplay();
      return;
    }

    const timeUntilBreak = getTimeUntilBreak();
    if (timeUntilBreak === null) {
      removeTimerDisplay();
      return;
    }

    let timerElement = document.getElementById(TIMER_ID);
    if (!timerElement) {
      timerElement = createTimerDisplay();
    }

    const timeText = formatTime(timeUntilBreak);
    const timeSpan = timerElement.querySelector(".tutu-timer-text");
    if (timeSpan) {
      timeSpan.textContent = timeText;
    } else {
      timerElement.textContent = `⏱️ ${timeText}`;
    }
  }

  function createTimerDisplay() {
    const timer = document.createElement("div");
    timer.id = TIMER_ID;
    timer.style.position = "fixed";
    timer.style.bottom = "80px";
    timer.style.left = "20px";
    timer.style.zIndex = "2147483646";
    timer.style.background = "rgba(0, 0, 0, 0.75)";
    timer.style.color = "#FFFFFF";
    timer.style.padding = "8px 12px";
    timer.style.borderRadius = "4px";
    timer.style.fontFamily = "Roboto, Arial, sans-serif";
    timer.style.fontSize = "14px";
    timer.style.fontWeight = "500";
    timer.style.pointerEvents = "none";
    timer.style.userSelect = "none";
    timer.style.display = "flex";
    timer.style.alignItems = "center";
    timer.style.gap = "6px";
    
    const icon = document.createElement("span");
    icon.textContent = "⏱️";
    icon.style.fontSize = "16px";
    
    const timeSpan = document.createElement("span");
    timeSpan.className = "tutu-timer-text";
    timeSpan.textContent = "--:--";
    
    timer.appendChild(icon);
    timer.appendChild(timeSpan);
    
    document.body.appendChild(timer);
    return timer;
  }

  function removeTimerDisplay() {
    const timer = document.getElementById(TIMER_ID);
    if (timer) {
      timer.remove();
    }
  }

  function startTimerUpdates() {
    stopTimerUpdates();
    if (!state.timerVisible) {
      return;
    }
    updateTimerDisplay();
    state.timerUpdateIntervalId = window.setInterval(() => {
      updateTimerDisplay();
    }, 1000);
  }

  function stopTimerUpdates() {
    if (state.timerUpdateIntervalId != null) {
      window.clearInterval(state.timerUpdateIntervalId);
      state.timerUpdateIntervalId = null;
    }
  }

  function loadTimerVisibility() {
    try {
      const stored = window.localStorage.getItem(TIMER_VISIBLE_KEY);
      if (stored === null) {
        return true; // Default to visible
      }
      return stored === "true";
    } catch {
      return true;
    }
  }

  function saveTimerVisibility(visible) {
    try {
      window.localStorage.setItem(TIMER_VISIBLE_KEY, String(visible));
    } catch {
      // storage might be unavailable
    }
  }

  function setTimerVisibility(visible) {
    state.timerVisible = visible;
    saveTimerVisibility(visible);
    if (visible) {
      startTimerUpdates();
    } else {
      stopTimerUpdates();
      removeTimerDisplay();
    }
  }

  function addSettingsToggle() {
    // Try to find YouTube settings menu and add our toggle
    const findSettingsMenu = () => {
      // YouTube settings menu can be accessed via various selectors
      // We'll inject into the guide menu or settings menu
      const guideMenu = document.querySelector("ytd-app")?.querySelector("ytd-guide-renderer");
      if (!guideMenu) {
        window.setTimeout(findSettingsMenu, 1000);
        return;
      }

      // Check if toggle already exists
      if (document.getElementById("tutu-settings-item")) {
        return;
      }

      // Create settings item
      const settingsItem = document.createElement("ytd-guide-entry-renderer");
      settingsItem.id = "tutu-settings-item";
      settingsItem.style.display = "flex";
      settingsItem.style.alignItems = "center";
      settingsItem.style.padding = "10px 16px";
      settingsItem.style.cursor = "pointer";
      
      const icon = document.createElement("span");
      icon.textContent = "⏱️";
      icon.style.marginRight = "16px";
      icon.style.fontSize = "20px";
      
      const label = document.createElement("span");
      label.textContent = state.timerVisible ? "Hide Break Timer" : "Show Break Timer";
      label.style.color = "var(--yt-spec-text-primary, #fff)";
      
      settingsItem.appendChild(icon);
      settingsItem.appendChild(label);
      
      settingsItem.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const newVisibility = !state.timerVisible;
        setTimerVisibility(newVisibility);
        label.textContent = newVisibility ? "Hide Break Timer" : "Show Break Timer";
      });

      // Try to insert after settings or at end of guide menu
      const settingsEntry = guideMenu.querySelector('ytd-guide-entry-renderer[href*="/account"]') ||
                           guideMenu.querySelector('ytd-guide-entry-renderer:last-child');
      if (settingsEntry && settingsEntry.parentNode) {
        settingsEntry.parentNode.insertBefore(settingsItem, settingsEntry.nextSibling);
      } else {
        guideMenu.appendChild(settingsItem);
      }
    };

    // Wait for page to be ready
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", findSettingsMenu);
    } else {
      window.setTimeout(findSettingsMenu, 1000);
    }

    // Also watch for navigation changes
    window.addEventListener("yt-navigate-finish", () => {
      window.setTimeout(findSettingsMenu, 1000);
    });
  }
})();

