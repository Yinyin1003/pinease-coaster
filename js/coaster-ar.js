/* global AFRAME, THREE */
(function () {
  var START_DELAY_MS = 100;
  var CALIBRATION_FRAMES = 12;
  var SWITCH_COOLDOWN_MS = 460;
  var STEP_DEG = 44;
  var LOST_HIDE_MS = 1200;
  var REMOTE_FEED =
    typeof window !== 'undefined' && window.PINEASE_EVENTS_URL
      ? window.PINEASE_EVENTS_URL
      : null;
  var LOCAL_FEED = './data/events.json?v=5';

  function shortestAngleDiff(from, to) {
    var d = to - from;
    d = ((d + Math.PI) % (Math.PI * 2)) - Math.PI;
    return d;
  }

  function unwrapAngle(prevUnwrapped, nextRaw) {
    if (prevUnwrapped == null) return nextRaw;
    var prevWrapped = Math.atan2(Math.sin(prevUnwrapped), Math.cos(prevUnwrapped));
    return prevUnwrapped + shortestAngleDiff(prevWrapped, nextRaw);
  }

  function getSpinCandidates(object3D) {
    object3D.updateMatrixWorld(true);
    var m = object3D.matrixWorld.elements;
    var ex = new THREE.Euler().setFromQuaternion(object3D.quaternion, 'YXZ');
    var ez = new THREE.Euler().setFromQuaternion(object3D.quaternion, 'ZXY');
    return {
      matrixX: Math.atan2(m[1], m[0]),
      matrixY: Math.atan2(m[5], m[4]),
      eulerY: ex.y,
      eulerZ: ez.z,
      eulerX: ez.x,
    };
  }

  function pickSpinAngle(candidates, mode) {
    return candidates[mode] != null ? candidates[mode] : candidates.matrixX;
  }

  function formatDate(iso, isZh) {
    if (!iso) return '';
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    if (isZh) return m[1] + ' · ' + m[2] + '/' + m[3];
    var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    var mon = months[Math.max(0, Math.min(11, parseInt(m[2], 10) - 1))];
    return mon + ' ' + parseInt(m[3], 10) + ', ' + m[1];
  }

  function normalizeEvents(payload) {
    var list = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.events)
        ? payload.events
        : [];
    return list
      .map(function (e) {
        var num = Number(e.number) || 0;
        return {
          id: e.id || String(num).padStart(3, '0'),
          number: num,
          upcoming: Boolean(e.upcoming),
          category: e.category || '',
          categoryZh: e.categoryZh || '',
          title: e.title || '',
          titleZh: e.titleZh || e.title || '',
          date: e.date || '',
          time: e.time || '',
          timeZh: e.timeZh || '',
          price: e.price || '',
          priceZh: e.priceZh || '',
          venue: e.venue || '',
          venueZh: e.venueZh || e.venue || '',
          guests: e.guests || '',
          guestsZh: e.guestsZh || e.guests || '',
          summary: e.summary || '',
          summaryZh: e.summaryZh || e.summary || '',
          cover: e.cover || '',
          coverFit: e.coverFit || 'cover',
          coverPos: e.coverPos || '50% 50%',
          ticketUrl: e.ticketUrl || '',
          url: e.url || '',
        };
      })
      .filter(function (e) {
        return e.number > 0 && (e.title || e.titleZh);
      })
      .sort(function (a, b) {
        return b.number - a.number;
      });
  }

  function loadEvents(url) {
    return fetch(url, { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(normalizeEvents);
  }

  function getLang() {
    return (typeof window !== 'undefined' && window.__PINEASE_LANG === 'en') ? 'en' : 'zh';
  }

  AFRAME.registerComponent('pinease-coaster', {
    schema: {
      dataUrl: { type: 'string', default: LOCAL_FEED },
      panelId: { type: 'string', default: 'event-panel' },
      stepDeg: { type: 'number', default: STEP_DEG },
    },

    init: function () {
      this.allEvents = [];
      this.upcomingEvent = null;
      this.carouselEvents = [];
      // 'upcoming' (locked stationary for ticketing) | 'archive' (rotatable across all 24 events starting at #024)
      this.mode = 'archive';
      this._pendingUpcoming = false;
      this.loaded = false;
      this.tracking = false;
      this.targetVisible = false;
      this.currentIndex = 0;
      this.spinMode = 'matrixX';
      this.calibTick = 0;
      this.calibVotes = {};
      this.spinAngleOffset = null;
      this.lastUnwrappedSpin = null;
      this.accumRad = 0;
      this.lastSwitchAt = 0;
      this.startTimer = null;
      this._lostDefer = null;
      this.stepRad = (this.data.stepDeg * Math.PI) / 180;
      this._activeImgSlot = 0;

      this.panelRoot = document.getElementById(this.data.panelId);
      this.scanningEl = document.getElementById('scanning-overlay');
      if (this.panelRoot) {
        this.tabUpcoming = document.getElementById('tab-upcoming');
        this.tabArchive = document.getElementById('tab-archive');
        this.tabUpcomingLabel = document.getElementById('tab-upcoming-label');
        this.tabArchiveLabel = document.getElementById('tab-archive-label');
        this.plateEl = document.getElementById('event-plate');
        this.imgA = document.getElementById('event-cover-a');
        this.imgB = document.getElementById('event-cover-b');
        this.numberEl = document.getElementById('event-number');
        this.liveEl = document.getElementById('event-live');
        this.dateEl = document.getElementById('event-date');
        this.titleEl = document.getElementById('event-title');
        this.bylineEl = document.getElementById('event-byline');
        this.noteEl = document.getElementById('event-note');
        this.venueEl = document.getElementById('event-venue');
        this.pagerEl = document.getElementById('sheet-pager');
        this.archiveJumpEl = document.getElementById('btn-to-archive');
        this.progressEl = document.getElementById('event-progress');
        this.ticketEl = document.getElementById('event-ticket');
        this.linkEl = document.getElementById('event-link');
        this.trackEl = document.getElementById('sheet-track');
        this.stylusEl = document.getElementById('sheet-stylus');
        this.fillEl = document.getElementById('sheet-track-fill');
      }

      var self = this;
      window.__PINEASE_AR_CTRL = {
        step: function (dir) { self.step(dir); },
        setMode: function (m, jumpToPast) { self.setMode(m, jumpToPast); },
        openUpcoming: function () { self.openUpcoming(); },
        refreshLang: function () { self.renderCurrent(false); },
      };

      this.onFound = this.onFound.bind(this);
      this.onLost = this.onLost.bind(this);
      this.el.addEventListener('targetFound', this.onFound);
      this.el.addEventListener('targetLost', this.onLost);

      this.hidePanel();
      this.bootstrapData();
    },

    bootstrapData: function () {
      var self = this;
      var primary = REMOTE_FEED || this.data.dataUrl || LOCAL_FEED;
      loadEvents(primary)
        .catch(function () {
          if (primary === LOCAL_FEED) throw new Error('local feed failed');
          return loadEvents(LOCAL_FEED);
        })
        .then(function (events) {
          self.allEvents = events;
          self.carouselEvents = events.slice();
          self.upcomingEvent = null;
          for (var i = 0; i < events.length; i++) {
            if (events[i].upcoming || events[i].ticketUrl) {
              self.upcomingEvent = events[i];
              break;
            }
          }
          self.loaded = self.carouselEvents.length > 0;
          self.currentIndex = 0; // Start on #024 (latest concert) as the very first rotatable item
          if (!self.loaded) return;
          self.preloadAround(0);
          if (self._pendingUpcoming && self.upcomingEvent) {
            self._pendingUpcoming = false;
            self.openUpcoming();
          } else {
            self.renderCurrent(false);
          }
        })
        .catch(function (err) {
          console.warn('[Pinease Coaster] failed to load events', err);
        });
    },

    preloadAround: function (center) {
      var n = this.carouselEvents.length;
      if (!n) return;
      var offsets = [-2, -1, 0, 1, 2, 3];
      for (var i = 0; i < offsets.length; i++) {
        var idx = ((center + offsets[i]) % n + n) % n;
        var src = this.carouselEvents[idx] && this.carouselEvents[idx].cover;
        if (!src) continue;
        var img = new Image();
        img.decoding = 'async';
        img.src = src;
      }
    },

    openUpcoming: function () {
      if (!this.upcomingEvent) {
        if (!this.loaded) this._pendingUpcoming = true;
        return;
      }
      this._pendingUpcoming = false;
      this.mode = 'upcoming';
      this.accumRad = 0;
      this.updateStylus();
      if (this.scanningEl) this.scanningEl.classList.add('hidden');
      this.showPanel();
      this.renderCurrent(true);
    },

    setMode: function (nextMode, jumpToPast) {
      if (nextMode === 'upcoming' && this.upcomingEvent) {
        this.openUpcoming();
        return;
      }
      var wasLocked = this.mode === 'upcoming';
      this.mode = 'archive';
      // When leaving the locked upcoming view via "Browse past events", step to the first past event (#023)
      if ((wasLocked || jumpToPast) && this.carouselEvents.length > 1 && this.currentIndex === 0) {
        this.currentIndex = 1;
      }
      this.resetSpinCalibration();
      if (this.targetVisible) {
        if (this.scanningEl) this.scanningEl.classList.add('hidden');
        this.showPanel();
        this.renderCurrent(true);
      } else {
        // User clicked "browse archive" while not pointing at coaster → show scanning ring ready to rotate
        this.hidePanel();
        if (this.scanningEl) this.scanningEl.classList.remove('hidden');
      }
    },

    resetSpinCalibration: function () {
      this.calibTick = 0;
      this.calibVotes = {};
      this.spinMode = 'matrixX';
      this.spinAngleOffset = null;
      this.lastUnwrappedSpin = null;
      this.accumRad = 0;
      this.updateStylus();
    },

    calibrateSpinMode: function (candidates) {
      var modes = ['matrixX', 'matrixY', 'eulerY', 'eulerZ', 'eulerX'];
      var i;
      for (i = 0; i < modes.length; i++) {
        var m = modes[i];
        var v = candidates[m];
        if (v == null || !isFinite(v)) continue;
        if (!this.calibVotes[m]) this.calibVotes[m] = { sum: 0, n: 0, last: v };
        var d = Math.abs(shortestAngleDiff(this.calibVotes[m].last, v));
        this.calibVotes[m].sum += d;
        this.calibVotes[m].n += 1;
        this.calibVotes[m].last = v;
      }
      this.calibTick += 1;
      if (this.calibTick < CALIBRATION_FRAMES) return;
      var best = 'matrixX';
      var bestScore = -1;
      for (i = 0; i < modes.length; i++) {
        var key = modes[i];
        var vote = this.calibVotes[key];
        if (!vote || !vote.n) continue;
        var score = vote.sum / vote.n;
        if (score > bestScore) {
          bestScore = score;
          best = key;
        }
      }
      this.spinMode = best;
    },

    hidePanel: function () {
      if (this.panelRoot) this.panelRoot.classList.add('hidden');
      document.body.classList.remove('is-tracking');
    },

    showPanel: function () {
      if (this.panelRoot) this.panelRoot.classList.remove('hidden');
      document.body.classList.add('is-tracking');
    },

    pause: function () {
      this.tracking = false;
      // Stay pinned when viewer is on the Upcoming ticketing screen
      if (this.mode === 'upcoming') return;
      this.hidePanel();
      if (this.scanningEl && window.__AR_USER_CLICKED_START) {
        this.scanningEl.classList.remove('hidden');
      }
    },

    onFound: function () {
      this.targetVisible = true;
      if (this._lostDefer) {
        clearTimeout(this._lostDefer);
        this._lostDefer = null;
      }
      var self = this;
      if (this.startTimer) clearTimeout(this.startTimer);
      this.startTimer = setTimeout(function () {
        self.startTimer = null;
        if (!self.targetVisible) return;
        self.tracking = true;
        self.resetSpinCalibration();
        if (self.scanningEl) self.scanningEl.classList.add('hidden');
        self.renderCurrent(false);
        self.showPanel();
      }, START_DELAY_MS);
    },

    onLost: function () {
      this.targetVisible = false;
      if (this.startTimer) {
        clearTimeout(this.startTimer);
        this.startTimer = null;
      }
      // Never hide while viewer is reading/buying tickets on the Upcoming screen
      if (this.mode === 'upcoming') return;
      var self = this;
      if (this._lostDefer) clearTimeout(this._lostDefer);
      this._lostDefer = setTimeout(function () {
        self._lostDefer = null;
        if (self.targetVisible || self.mode === 'upcoming') return;
        self.pause();
      }, LOST_HIDE_MS);
    },

    setIndex: function (idx, animate) {
      if (!this.loaded || !this.carouselEvents.length) return;
      var n = this.carouselEvents.length;
      var next = ((idx % n) + n) % n;
      this.currentIndex = next;
      this.renderCurrent(animate !== false);
      this.preloadAround(next);
    },

    step: function (dir) {
      if (this.mode !== 'archive') return;
      this.accumRad = 0;
      this.updateStylus();
      this.pulseStylus();
      if (navigator.vibrate) {
        try { navigator.vibrate(8); } catch (e) {}
      }
      this.setIndex(this.currentIndex + (dir < 0 ? -1 : 1), true);
    },

    pulseStylus: function () {
      if (!this.trackEl) return;
      var t = this.trackEl;
      t.classList.add('is-snap');
      setTimeout(function () { t.classList.remove('is-snap'); }, 200);
    },

    updateStylus: function () {
      var ratio = Math.max(-1, Math.min(1, this.accumRad / this.stepRad));
      var posPct = 50 + ratio * 46;
      if (this.stylusEl) {
        this.stylusEl.style.left = posPct.toFixed(1) + '%';
      }
      if (this.fillEl) {
        var w = Math.abs(ratio) * 46;
        this.fillEl.style.width = w.toFixed(1) + '%';
        this.fillEl.style.left = ratio >= 0 ? '50%' : (50 - w).toFixed(1) + '%';
        this.fillEl.style.opacity = w > 1 ? '1' : '0';
      }
    },

    swapCover: function (src, alt, isPoster, pos) {
      if (this.plateEl) {
        this.plateEl.classList.toggle('is-poster', Boolean(isPoster));
      }
      if (!this.imgA || !this.imgB) return;
      var objPos = isPoster ? 'center top' : (pos || '50% 50%');
      var cur = this._activeImgSlot === 0 ? this.imgA : this.imgB;
      var nxt = this._activeImgSlot === 0 ? this.imgB : this.imgA;
      if (cur.getAttribute('data-src') === src) {
        cur.alt = alt;
        cur.style.objectPosition = objPos;
        return;
      }
      var self = this;
      nxt.style.objectPosition = objPos;
      nxt.onload = function () {
        nxt.classList.remove('is-fade');
        cur.classList.add('is-fade');
        self._activeImgSlot = self._activeImgSlot === 0 ? 1 : 0;
      };
      nxt.setAttribute('data-src', src);
      nxt.alt = alt;
      nxt.src = src;
    },

    renderCurrent: function (animate) {
      if (!this.loaded) return;
      var isLocked = this.mode === 'upcoming' && Boolean(this.upcomingEvent);
      var e = isLocked ? this.upcomingEvent : this.carouselEvents[this.currentIndex];
      if (!e) return;
      var isUpcomingEvent = Boolean(e.upcoming || e.ticketUrl);
      var isZh = getLang() === 'zh';

      if (this.panelRoot) {
        this.panelRoot.classList.toggle('is-zh', isZh);
        this.panelRoot.classList.toggle('is-upcoming', isUpcomingEvent);
        this.panelRoot.classList.toggle('is-locked', isLocked);
        if (animate) {
          this.panelRoot.classList.remove('is-swap');
          void this.panelRoot.offsetWidth;
          this.panelRoot.classList.add('is-swap');
        }
      }

      if (this.tabUpcoming) {
        this.tabUpcoming.hidden = !this.upcomingEvent;
        this.tabUpcoming.classList.toggle('is-active', isLocked);
      }
      if (this.tabArchive) {
        this.tabArchive.classList.toggle('is-active', !isLocked);
      }
      if (this.tabUpcomingLabel) {
        this.tabUpcomingLabel.textContent = isZh ? '最新演出 · 购票' : 'Upcoming · Tickets';
      }
      if (this.tabArchiveLabel) {
        this.tabArchiveLabel.textContent = isZh ? '以往活动 · 旋转翻阅' : 'Archive · Rotate';
      }

      var titleTxt = isZh ? (e.titleZh || e.title) : (e.title || e.titleZh);
      if (e.cover) {
        this.swapCover(e.cover, titleTxt, e.coverFit === 'poster', e.coverPos);
      }

      if (this.numberEl) this.numberEl.textContent = 'PINEASE' + e.id;
      if (this.liveEl) {
        if (isUpcomingEvent) {
          this.liveEl.textContent = isZh ? '正在售票' : 'On Sale';
          this.liveEl.hidden = false;
        } else {
          this.liveEl.hidden = true;
        }
      }
      if (this.dateEl) {
        var dt = formatDate(e.date, isZh);
        var tm = isZh ? e.timeZh : e.time;
        this.dateEl.textContent = '';
        var daySpan = document.createElement('span');
        daySpan.textContent = dt;
        this.dateEl.appendChild(daySpan);
        if (tm) {
          var timeSpan = document.createElement('span');
          timeSpan.className = 'sheet-time';
          timeSpan.textContent = tm;
          this.dateEl.appendChild(timeSpan);
        }
      }
      if (this.titleEl) this.titleEl.textContent = titleTxt;
      if (this.bylineEl) {
        var g = isZh ? e.guestsZh : e.guests;
        this.bylineEl.textContent = g;
        this.bylineEl.hidden = !g;
      }
      if (this.noteEl) {
        this.noteEl.textContent = isZh ? e.summaryZh : e.summary;
      }
      if (this.venueEl) {
        this.venueEl.textContent = isZh ? e.venueZh : e.venue;
      }

      if (this.pagerEl) this.pagerEl.hidden = isLocked;
      if (this.archiveJumpEl) {
        this.archiveJumpEl.hidden = !isLocked;
        this.archiveJumpEl.textContent = isZh ? '看以往活动（可旋转） →' : 'Browse archive (rotate) →';
      }

      if (this.progressEl && !isLocked) {
        this.progressEl.textContent =
          String(this.currentIndex + 1).padStart(2, '0') + ' / ' + String(this.carouselEvents.length).padStart(2, '0');
      }

      if (this.ticketEl) {
        if (e.ticketUrl) {
          this.ticketEl.href = e.ticketUrl;
          var priceTxt = isZh ? (e.priceZh || '$12 起') : (e.price || '$12+');
          this.ticketEl.textContent = isZh ? '购票 · ' + priceTxt + ' →' : 'Tickets · ' + priceTxt + ' →';
          this.ticketEl.hidden = false;
        } else {
          this.ticketEl.hidden = true;
        }
      }

      if (this.linkEl) {
        if (e.url) {
          this.linkEl.href = e.url;
          this.linkEl.classList.toggle('sheet-link-muted', Boolean(e.ticketUrl));
          if (e.ticketUrl) {
            this.linkEl.textContent = isZh ? '推文' : 'Details';
          } else {
            this.linkEl.textContent = isZh ? '阅读回顾 →' : 'Archive →';
          }
          this.linkEl.hidden = false;
        } else {
          this.linkEl.hidden = true;
        }
      }
    },

    tick: function () {
      // Strictly locked on the Upcoming ticketing screen: coaster rotation does nothing
      if (this.mode !== 'archive') return;
      if (!this.tracking || !this.loaded || this.carouselEvents.length <= 1) return;

      var candidates = getSpinCandidates(this.el.object3D);
      if (this.calibTick < CALIBRATION_FRAMES) {
        this.calibrateSpinMode(candidates);
        return;
      }

      if (this.spinAngleOffset === null) {
        var baseRaw = pickSpinAngle(candidates, this.spinMode);
        this.lastUnwrappedSpin = unwrapAngle(this.lastUnwrappedSpin, baseRaw);
        this.spinAngleOffset = this.lastUnwrappedSpin;
        this.accumRad = 0;
        return;
      }

      var rawSpin = pickSpinAngle(candidates, this.spinMode);
      var prev = this.lastUnwrappedSpin;
      this.lastUnwrappedSpin = unwrapAngle(this.lastUnwrappedSpin, rawSpin);
      var delta = this.lastUnwrappedSpin - prev;
      this.accumRad += delta;
      this.updateStylus();

      if (Math.abs(this.accumRad) < this.stepRad) return;
      if (Date.now() - this.lastSwitchAt < SWITCH_COOLDOWN_MS) return;

      var dir = this.accumRad > 0 ? 1 : -1;
      this.accumRad -= dir * this.stepRad;
      if (Math.abs(this.accumRad) > this.stepRad * 0.45) this.accumRad = 0;
      this.lastSwitchAt = Date.now();
      this.updateStylus();
      this.pulseStylus();
      if (navigator.vibrate) {
        try { navigator.vibrate(8); } catch (e) {}
      }
      this.setIndex(this.currentIndex + dir, true);
    },

    remove: function () {
      if (this._lostDefer) clearTimeout(this._lostDefer);
      if (this.startTimer) clearTimeout(this.startTimer);
      this.pause();
      this.el.removeEventListener('targetFound', this.onFound);
      this.el.removeEventListener('targetLost', this.onLost);
    },
  });
})();
