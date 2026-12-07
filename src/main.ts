import './styles/main.css';
import { BgmEngine } from './audio/BgmEngine.ts';
import { SoundEngine } from './audio/SoundEngine.ts';
import { UIController } from './ui/UIController.ts';
import { BackgroundShader } from './vfx/BackgroundShader.ts';
import { ParticleSystem } from './vfx/ParticleSystem.ts';

function bootstrap(): void {
  const bgCanvas = document.getElementById('bg-canvas') as HTMLCanvasElement | null;
  const fxCanvas = document.getElementById('fx-canvas') as HTMLCanvasElement | null;
  const crtOverlay = document.getElementById('crt-overlay');
  const appRoot = document.getElementById('app');

  if (!bgCanvas || !fxCanvas || !crtOverlay || !appRoot) {
    throw new Error('Missing required DOM containers for KABUL');
  }

  const shader = new BackgroundShader(bgCanvas);
  const particles = new ParticleSystem(fxCanvas, appRoot);
  const sound = new SoundEngine();
  const bgm = new BgmEngine();

  shader.start();
  particles.start();

  new UIController(appRoot, crtOverlay, shader, particles, sound, bgm);
}

bootstrap();
