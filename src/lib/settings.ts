export type ClientProvider = "openai" | "xai";

export interface ClientAiSettings {
  provider: ClientProvider;
  apiKey: string;
  model: string;
}

const KEY = "ri.ai-settings";

export function loadAiSettings(): ClientAiSettings {
  if (typeof window === "undefined") return { provider: "openai", apiKey: "", model: "" };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { provider: "openai", apiKey: "", model: "", ...JSON.parse(raw) };
  } catch {}
  return { provider: "openai", apiKey: "", model: "" };
}

export function saveAiSettings(s: ClientAiSettings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export type CameraMode = "inapp" | "native";
const CAMERA_KEY = "ri.camera";

export function loadCameraMode(): CameraMode {
  if (typeof window === "undefined") return "inapp";
  return localStorage.getItem(CAMERA_KEY) === "native" ? "native" : "inapp";
}

export function saveCameraMode(mode: CameraMode) {
  localStorage.setItem(CAMERA_KEY, mode);
}
