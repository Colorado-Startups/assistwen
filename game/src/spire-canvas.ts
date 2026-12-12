export interface SpireCanvasState {
  readonly xp: number;
  readonly clears: number;
  readonly rank: string;
  readonly purityPct: number;
  readonly attunementPct: number;
  readonly reducedMotion: boolean;
}

let viewerLoaded = false;
let viewerFn: ((canvas: HTMLCanvasElement | null) => void) | null = null;
let latestInfo: SpireCanvasState | null = null;

function paintSpireBase(canvas: HTMLCanvasElement, info: SpireCanvasState): void {
  if (typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (viewerFn && !info.reducedMotion) {
    viewerFn(canvas);
  } else {
    const cx = 238;
    ctx.strokeStyle = 'rgba(0, 25, 112, 0.14)';
    ctx.lineWidth = 1.5;
    for (let r = 24; r <= 60; r += 18) {
      ctx.beginPath();
      ctx.arc(cx, 62, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    const g = ctx.createLinearGradient(cx - 45, 12, cx + 45, 98);
    g.addColorStop(0, '#001970');
    g.addColorStop(1, '#0d9488');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx, 12);
    ctx.lineTo(cx + 45, 98);
    ctx.lineTo(cx - 45, 98);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = '#001970';
  ctx.font = '12px sans-serif';
  ctx.fillText(`${info.rank} | XP ${info.xp} | Hand ${Math.min(5, info.clears)}/5`, 10, 20);
  ctx.fillText(`Purity ${info.purityPct}% | Attuned ${info.attunementPct}%`, 10, 112);
}

export function drawSpire(canvas: HTMLCanvasElement | null, info: SpireCanvasState): void {
  if (!canvas) return;
  latestInfo = info;
  if (!info.reducedMotion && !viewerLoaded) {
    viewerLoaded = true;
    import('./glb-viewer.js')
      .then((m) => {
        viewerFn = m.mountSpireCanvas;
        if (latestInfo) paintSpireBase(canvas, latestInfo);
      })
      .catch(() => {
        if (latestInfo) paintSpireBase(canvas, latestInfo);
      });
    return;
  }
  paintSpireBase(canvas, info);
}
