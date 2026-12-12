export function mountSpireCanvas(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function')
        return;
    const ctx = canvas.getContext('2d');
    if (!ctx)
        return;
    const drawFrame = (phase) => {
        const reduced = document.body?.dataset['reducedMotion'] === 'true';
        const cx = 238;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.strokeStyle = 'rgba(0, 25, 112, 0.14)';
        ctx.lineWidth = 1.5;
        for (let r = 24; r <= 60; r += 18) {
            ctx.beginPath();
            ctx.arc(cx, 62, r + (reduced ? 0 : Math.sin(phase + r) * 2), 0, Math.PI * 2);
            ctx.stroke();
        }
        const grad = ctx.createLinearGradient(cx - 40, 12, cx + 40, 102);
        grad.addColorStop(0, '#001970');
        grad.addColorStop(0.65, '#0066cc');
        grad.addColorStop(1, '#0d9488');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx, 10);
        ctx.lineTo(cx + 46, 98);
        ctx.lineTo(cx, 88);
        ctx.lineTo(cx - 46, 98);
        ctx.closePath();
        ctx.fill();
    };
    drawFrame(0);
}
