/**
 * Prefer rear camera when MindAR requests getUserMedia.
 */
(function () {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return;
  }
  var orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

  navigator.mediaDevices.getUserMedia = function (constraints) {
    var c = constraints || {};
    if (c.video && typeof c.video === 'object') {
      if (!c.video.facingMode) c.video.facingMode = { ideal: 'environment' };
    } else if (c.video === true) {
      c.video = { facingMode: { ideal: 'environment' } };
    }
    return orig(c);
  };
})();
