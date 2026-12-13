/* global AFRAME, THREE */
(function () {
  var START_DELAY_MS = 120;
  var CALIBRATION_FRAMES = 14;
  var SWITCH_COOLDOWN_MS = 520;
  var STEP_DEG = 48;
  var LOST_HIDE_MS = 480;
  var REMOTE_FEED =
    typeof window !== 'undefined' && window.PINEASE_EVENTS_URL
      ? window.PINEASE_EVENTS_URL
      : null;
  var LOCAL_FEED = './data/events.json';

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

  function formatDate(iso) {
    if (!iso) return '';
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    return m[2] + '/' + m[3] + '/' + m[1];
  }

  function normalizeEvents(payload) {
    var list = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.events)
        ? payload.events
        : [];
    return list
      .map(function (e) {
        return {
          id: e.id || String(e.number || '').padStart(3, '0'),
          number: Number(e.number) || 0,
          title: e.title || '',
          date: e.date || '',
          venue: e.venue || '',
          cover: e.cover || '',
          url: e.url || '',
        };
      })
      .filter(function (e) {
        return e.number > 0 && e.title;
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

  AFRAME.registerComponent('pinease-coaster', {
    schema: {
      dataUrl: { type: 'string', default: LOCAL_FEED },
      panelId: { type: 'string', default: 'event-panel' },
      hintId: { type: 'string', default: 'track-hint' },
      stepDeg: { type: 'number', default: STEP_DEG },
    },

    init: function () {
      this.events = [];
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

      this.panelRoot = document.getElementById(this.data.panelId);
      this.hintEl = document.getElementById(this.data.hintId);
      if (this.panelRoot) {
        this.coverEl = document.getElementById('event-cover');
        this.numberEl = document.getElementById('event-number');
        this.titleEl = document.getElementById('event-title');
        this.metaEl = document.getElementById('event-meta');
        this.counterEl = document.getElementById('event-counter');
        this.linkEl = document.getElementById('event-link');
      }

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
          self.events = events;
          self.loaded = events.length > 0;
          self.currentIndex = 0;
          if (!self.loaded) {
            console.warn('[Pinease Coaster] events list empty');
            return;
          }
          self.preloadCovers(0, 4);
          self.renderCurrent(false);
        })
        .catch(function (err) {
          console.warn('[Pinease Coaster] failed to load events', err);
        });
    },

    preloadCovers: function (from, count) {
      if (!this.events.length) return;
      var end = Math.min(this.events.length, from + count);
      for (var i = from; i < end; i++) {
        var src = this.events[i].cover;
        if (!src) continue;
        var img = new Image();
        img.decoding = 'async';
        img.src = src;
      }
    },

    resetSpinCalibration: function () {
      this.calibTick = 0;
      this.calibVotes = {};
      this.spinMode = 'matrixX';
      this.spinAngleOffset = null;
      this.lastUnwrappedSpin = null;
      this.accumRad = 0;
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
    },

    showPanel: function () {
      if (this.panelRoot) this.panelRoot.classList.remove('hidden');
    },

    pause: function () {
      this.tracking = false;
      this.hidePanel();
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
      var self = this;
      if (this._lostDefer) clearTimeout(this._lostDefer);
      this._lostDefer = setTimeout(function () {
        self._lostDefer = null;
        if (self.targetVisible) return;
        self.pause();
      }, LOST_HIDE_MS);
    },

    setIndex: function (idx, animate) {
      if (!this.loaded || !this.events.length) return;
      var n = this.events.length;
      var next = ((idx % n) + n) % n;
      this.currentIndex = next;
      this.renderCurrent(animate !== false);
      this.preloadCovers(next, 3);
    },

    step: function (dir) {
      this.setIndex(this.currentIndex + (dir < 0 ? -1 : 1), true);
    },

    renderCurrent: function (animate) {
      if (!this.loaded) return;
      var e = this.events[this.currentIndex];
      if (!e) return;

      if (this.panelRoot && animate) {
        this.panelRoot.classList.remove('is-swap');
        void this.panelRoot.offsetWidth;
        this.panelRoot.classList.add('is-swap');
      }

      if (this.coverEl) {
        if (e.cover) {
          this.coverEl.src = e.cover;
          this.coverEl.alt = e.title || '';
          this.coverEl.hidden = false;
        } else {
          this.coverEl.removeAttribute('src');
          this.coverEl.hidden = true;
        }
      }
      if (this.numberEl) this.numberEl.textContent = '#' + e.id;
      if (this.titleEl) this.titleEl.textContent = e.title;
      if (this.metaEl) {
        var bits = [formatDate(e.date), e.venue].filter(Boolean);
        this.metaEl.textContent = bits.join(' · ');
      }
      if (this.counterEl) {
        this.counterEl.textContent =
          this.currentIndex + 1 + ' / ' + this.events.length + ' · 旋转杯垫切换';
      }
      if (this.linkEl) {
        if (e.url) {
          this.linkEl.href = e.url;
          this.linkEl.hidden = false;
        } else {
          this.linkEl.removeAttribute('href');
          this.linkEl.hidden = true;
        }
      }
    },

    tick: function () {
      if (!this.tracking || !this.loaded || this.events.length <= 1) return;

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

      if (Math.abs(this.accumRad) < this.stepRad) return;
      if (Date.now() - this.lastSwitchAt < SWITCH_COOLDOWN_MS) return;

      var dir = this.accumRad > 0 ? 1 : -1;
      this.accumRad -= dir * this.stepRad;
      // Keep residual small so hysteresis doesn't chain-fire
      if (Math.abs(this.accumRad) > this.stepRad * 0.5) this.accumRad = 0;
      this.lastSwitchAt = Date.now();
      // Clockwise (positive in most modes) → next (older) event
      this.step(dir);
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
