// Persisted user settings with change notification.
import { loadJSON, saveJSON } from './storage';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export type CameraMode = 'chase' | 'far' | 'side' | 'helmet' | 'chest';
export type Assist = 'off' | 'weak' | 'strong';
export type WeatherPref = 'course' | 'random' | 'clear' | 'golden' | 'overcast' | 'rain' | 'fog' | 'night';

export interface Settings {
  quality: Quality;
  renderScale: number; // 0.5..1.0 multiplier on device pixel ratio
  fov: number;
  camera: CameraMode;
  assist: Assist;
  weather: WeatherPref;
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  ambienceVolume: number;
  steerSensitivity: number;
  trickFeedback: boolean;
  speedUnits: 'kmh' | 'mph';
  showFps: boolean;
  motionBlur: boolean;
  cameraShake: number; // 0..1
  ghost: boolean;
  touchControls: 'auto' | 'on' | 'off';
  vibration: boolean;
}

const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));

export const DEFAULT_SETTINGS: Settings = {
  quality: isMobile ? 'medium' : 'high',
  renderScale: 1,
  fov: 70,
  camera: 'chase',
  assist: 'off',
  weather: 'course',
  masterVolume: 0.8,
  musicVolume: 0.5,
  sfxVolume: 0.9,
  ambienceVolume: 0.7,
  steerSensitivity: 1,
  trickFeedback: true,
  speedUnits: 'kmh',
  showFps: false,
  motionBlur: true,
  cameraShake: 0.7,
  ghost: true,
  touchControls: 'auto',
  vibration: true,
};

type Listener = (s: Settings, changed: keyof Settings | null) => void;

class SettingsStore {
  data: Settings;
  private listeners: Listener[] = [];
  readonly isMobile = isMobile;
  constructor() {
    const saved = loadJSON<Partial<Settings>>('settings', {});
    this.data = { ...DEFAULT_SETTINGS, ...saved };
  }
  get<K extends keyof Settings>(k: K): Settings[K] { return this.data[k]; }
  set<K extends keyof Settings>(k: K, v: Settings[K]) {
    if (this.data[k] === v) return;
    this.data[k] = v;
    saveJSON('settings', this.data);
    for (const l of this.listeners) l(this.data, k);
  }
  reset() {
    this.data = { ...DEFAULT_SETTINGS };
    saveJSON('settings', this.data);
    for (const l of this.listeners) l(this.data, null);
  }
  onChange(l: Listener) { this.listeners.push(l); return () => { this.listeners = this.listeners.filter((x) => x !== l); }; }
}

export const settings = new SettingsStore();
