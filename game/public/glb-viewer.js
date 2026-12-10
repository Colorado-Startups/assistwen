// Lazy sunlit geometric spire canvas renderer (zero external CDN fetches).

export function mountSpireCanvas(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const drawFrame = (phase) => {
    const reduced = document.body?.dataset?.reducedMotion === 'true';
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Subtle concentric clarity rings in brand navy and teal.
    ctx.strokeStyle = 'rgba(0, 25, 112, 0.14)';
    ctx.lineWidth = 1.5;
    for (let r = 24; r <= 60; r += 18) {
      ctx.beginPath();
      ctx.arc(160, 62, r + (reduced ? 0 : Math.sin(phase + r) * 2), 0, Math.PI * 2);
      ctx.stroke();
    }

    const grad = ctx.createLinearGradient(120, 12, 200, 102);
    grad.addColorStop(0, '#001970');
    grad.addColorStop(0.65, '#0066cc');
    grad.addColorStop(1, '#0d9488');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(160, 10);
    ctx.lineTo(206, 98);
    ctx.lineTo(160, 88);
    ctx.lineTo(114, 98);
    ctx.closePath();
    ctx.fill();
  };

  drawFrame(0);
}
