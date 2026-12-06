/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Device presets for Browser emulate (pure).
export interface DevicePreset { name: string; width: number; height: number; scale: number; mobile: boolean; userAgent?: string }

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

export const DEVICES: DevicePreset[] = [
  { name: "iPhone SE", width: 375, height: 667, scale: 2, mobile: true, userAgent: IPHONE_UA },
  { name: "iPhone 15", width: 393, height: 852, scale: 3, mobile: true, userAgent: IPHONE_UA },
  { name: "iPhone 15 Pro Max", width: 430, height: 932, scale: 3, mobile: true, userAgent: IPHONE_UA },
  { name: "Pixel 8", width: 412, height: 915, scale: 2.6, mobile: true, userAgent: ANDROID_UA },
  { name: "Galaxy S23", width: 360, height: 780, scale: 3, mobile: true, userAgent: ANDROID_UA.replace("Pixel 8", "SM-S911B") },
  { name: "iPad", width: 810, height: 1080, scale: 2, mobile: true, userAgent: IPAD_UA },
  { name: "iPad Pro 12.9", width: 1024, height: 1366, scale: 2, mobile: true, userAgent: IPAD_UA },
  { name: "Laptop 1366", width: 1366, height: 768, scale: 1, mobile: false },
  { name: "Desktop 1080p", width: 1920, height: 1080, scale: 1, mobile: false },
  { name: "Desktop 1440p", width: 2560, height: 1440, scale: 1, mobile: false },
];
export const DEVICE_NAMES = DEVICES.map(d => d.name);
export const deviceByName = (name: string): DevicePreset | undefined => DEVICES.find(d => d.name.toLowerCase() === name.trim().toLowerCase());

/** Throughput in kbit/s, latency in ms. */
export const NETWORK_PRESETS: Record<string, { latency: number; down: number; up: number }> = {
  none: { latency: 0, down: -1, up: -1 },
  slow3g: { latency: 400, down: 400, up: 400 },
  fast3g: { latency: 150, down: 1600, up: 750 },
  "4g": { latency: 40, down: 9000, up: 9000 },
};
