import * as THREE from 'three';
import { SECTION_COLORS, SECTION_COLOR_OTHER } from './config.js';

// 区分ごとの基調色から、同じ区分の葉を同系色（明度を少しずつ変える）にして返す。
export function floorColor(section, indexInSection) {
  const base = new THREE.Color(section < SECTION_COLORS.length ? SECTION_COLORS[section] : SECTION_COLOR_OTHER);
  const hsl = {};
  base.getHSL(hsl);
  const steps = [0, 0.07, -0.06, 0.12, -0.11];
  const dl = steps[indexInSection % steps.length];
  // 明るい床にして、人影・壁との対比を保つ
  const l = Math.min(0.86, Math.max(0.3, hsl.l * 0.55 + 0.34 + dl));
  const s = Math.min(1, hsl.s * 0.75);
  return new THREE.Color().setHSL(hsl.h, s, l);
}
