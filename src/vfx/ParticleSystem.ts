interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  gravity: number;
  rotation: number;
  vr: number;
  shape: 'square' | 'circle' | 'diamond';
}

interface Shockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  color: string;
  life: number;
  maxLife: number;
}

interface FloatingLabel {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
  tilt: number;
}

interface RedSlash {
  x: number;
  y: number;
  size: number;
  life: number;
  maxLife: number;
}

const TONE_COLORS: Record<string, string> = {
  gold: '#ffd166',
  cyan: '#38bdf8',
  red: '#ff4d6d',
  green: '#34d399',
  white: '#f8fafc'
};

/**
 * High-impact 2D Canvas overlay for Balatro-style particle bursts,
 * shockwaves, confetti, spring floating popups, and screen-shake.
 */
export class ParticleSystem {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private particles: Particle[] = [];
  private waves: Shockwave[] = [];
  private labels: FloatingLabel[] = [];
  private slashes: RedSlash[] = [];
  private rafId = 0;
  private lastTime = 0;
  private dpr = 1;
  private shakeTarget: HTMLElement | null = null;
  private shakeStrength = 0;

  constructor(canvas: HTMLCanvasElement, shakeTarget: HTMLElement | null = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.shakeTarget = shakeTarget;
    this.resize();
    window.addEventListener('resize', this.handleResize);
  }

  private handleResize = (): void => {
    this.resize();
  };

  setShakeTarget(el: HTMLElement | null): void {
    this.shakeTarget = el;
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
  }

  start(): void {
    if (this.rafId) return;
    this.lastTime = performance.now();
    const tick = (now: number): void => {
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.update(dt);
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    window.removeEventListener('resize', this.handleResize);
  }

  triggerShake(intensity: number, hitstopMs = 0): void {
    this.shakeStrength = Math.max(this.shakeStrength, intensity);
    if (hitstopMs > 0 && this.shakeTarget) {
      this.shakeTarget.style.filter = 'contrast(1.18) brightness(1.08)';
      setTimeout(() => {
        if (this.shakeTarget) this.shakeTarget.style.filter = '';
      }, hitstopMs);
    }
  }

  spawnFloatingText(x: number, y: number, text: string, tone: string): void {
    this.labels.push({
      x,
      y,
      vy: -72,
      text,
      color: TONE_COLORS[tone] ?? '#ffd166',
      life: 0,
      maxLife: 1.05,
      scale: 0.3,
      tilt: (Math.random() - 0.5) * 0.16
    });
  }

  spawnWrongSlash(x: number, y: number, size = 48): void {
    this.slashes.push({
      x,
      y,
      size,
      life: 0,
      maxLife: 0.46
    });
    const palette = ['#ff4d6d', '#fb7185', '#fda4af'];
    for (let i = 0; i < 8; i++) {
      const angle = (Math.PI * 2 * i) / 8 + (Math.random() - 0.5) * 0.35;
      const speed = 75 + Math.random() * 115;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 20,
        size: 3.5 + Math.random() * 3.5,
        color: palette[i % palette.length]!,
        alpha: 1,
        life: 0,
        maxLife: 0.26 + Math.random() * 0.16,
        gravity: 160,
        rotation: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 10,
        shape: 'diamond'
      });
    }
  }

  spawnBurst(
    x: number,
    y: number,
    kind: 'win' | 'slam' | 'kabul' | 'fail'
  ): void {
    const palette =
      kind === 'win'
        ? ['#ffd166', '#34d399', '#38bdf8', '#f472b6']
        : kind === 'slam'
        ? ['#34d399', '#ffd166', '#ffffff']
        : kind === 'kabul'
        ? ['#ff4d6d', '#ffd166', '#fb923c']
        : ['#ff4d6d', '#fb7185', '#991b1b'];

    const count = kind === 'win' ? 68 : kind === 'kabul' ? 48 : 30;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed =
        kind === 'win'
          ? 180 + Math.random() * 340
          : 120 + Math.random() * 260;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (kind === 'win' ? 140 : 40),
        size: 5 + Math.random() * 7,
        color: palette[i % palette.length]!,
        alpha: 1,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.55,
        gravity: kind === 'win' ? 420 : 280,
        rotation: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 12,
        shape: i % 3 === 0 ? 'diamond' : i % 2 === 0 ? 'square' : 'circle'
      });
    }

    this.waves.push({
      x,
      y,
      radius: 14,
      maxRadius: kind === 'kabul' ? 280 : 155,
      color: palette[0]!,
      life: 0,
      maxLife: 0.45
    });
  }

  private update(dt: number): void {
    if (this.shakeTarget) {
      if (this.shakeStrength > 0.2) {
        const dx = (Math.random() - 0.5) * 2 * this.shakeStrength;
        const dy = (Math.random() - 0.5) * 2 * this.shakeStrength;
        this.shakeTarget.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
        this.shakeStrength *= Math.pow(0.03, dt);
      } else if (this.shakeStrength !== 0) {
        this.shakeStrength = 0;
        this.shakeTarget.style.transform = '';
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rotation += p.vr * dt;
      p.alpha = 1 - p.life / p.maxLife;
    }

    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i]!;
      w.life += dt;
      if (w.life >= w.maxLife) {
        this.waves.splice(i, 1);
        continue;
      }
      const progress = w.life / w.maxLife;
      w.radius = 14 + (w.maxRadius - 14) * (1 - Math.pow(1 - progress, 3));
    }

    for (let i = this.labels.length - 1; i >= 0; i--) {
      const lbl = this.labels[i]!;
      lbl.life += dt;
      if (lbl.life >= lbl.maxLife) {
        this.labels.splice(i, 1);
        continue;
      }
      const p = lbl.life / lbl.maxLife;
      lbl.y += lbl.vy * dt * (1 - p * 0.6);
      // Elastic pop-in scale in the first 180ms.
      lbl.scale = p < 0.2 ? 0.5 + (p / 0.2) * 0.72 : 1.22 - (p - 0.2) * 0.22;
    }

    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i]!;
      s.life += dt;
      if (s.life >= s.maxLife) {
        this.slashes.splice(i, 1);
      }
    }
  }

  private render(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (const w of this.waves) {
      const alpha = Math.max(0, 1 - w.life / w.maxLife) * 0.75;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'diamond') {
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-p.size * 0.45, -p.size * 0.45, p.size * 0.9, p.size * 0.9);
      } else {
        ctx.fillRect(-p.size * 0.5, -p.size * 0.35, p.size, p.size * 0.7);
      }
      ctx.restore();
    }

    for (const lbl of this.labels) {
      const p = lbl.life / lbl.maxLife;
      const alpha = p > 0.7 ? (1 - p) / 0.3 : 1;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.translate(lbl.x, lbl.y);
      ctx.rotate(lbl.tilt);
      ctx.scale(lbl.scale, lbl.scale);
      ctx.font = '900 28px "Trebuchet MS", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#0b1020';
      ctx.strokeText(lbl.text, 0, 0);
      ctx.fillStyle = lbl.color;
      ctx.fillText(lbl.text, 0, 0);
      ctx.restore();
    }

    for (const s of this.slashes) {
      const p = s.life / s.maxLife;
      const alpha = p > 0.55 ? Math.max(0, (1 - p) / 0.45) : 1;
      const r = s.size * 0.44;
      const t1 = Math.min(1, s.life / 0.1);
      const t2 = Math.max(0, Math.min(1, (s.life - 0.055) / 0.1));

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(s.x, s.y);
      ctx.lineCap = 'round';

      const drawStroke = (x1: number, y1: number, x2: number, y2: number, progress: number) => {
        if (progress <= 0) return;
        const ex = x1 + (x2 - x1) * progress;
        const ey = y1 + (y2 - y1) * progress;
        ctx.strokeStyle = 'rgba(239, 35, 76, 0.92)';
        ctx.lineWidth = 8.5;
        ctx.shadowColor = '#fb7185';
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#ffe4e6';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      };

      drawStroke(-r, -r, r, r, t1);
      drawStroke(r, -r, -r, r, t2);
      ctx.restore();
    }
  }
}
