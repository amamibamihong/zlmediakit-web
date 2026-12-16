window.loadSoftwarePlayer = async function () {
  if (window.SoftwarePlayer) return window.SoftwarePlayer;
  const m = await import(new URL('./lib/stream-decoder/src/player.js', location.href).href);
  window.SoftwarePlayer = m;
  return m;
};
