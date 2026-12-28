"use client";

export interface SyncSettings { crewKey: string; name: string; deviceId: string }
const KEY = "ri.sync-settings";
export function loadSyncSettings(): SyncSettings {
  if (typeof localStorage === "undefined") return { crewKey: "", name: "", deviceId: "" };
  let saved: Partial<SyncSettings> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
  const value = {
    crewKey: typeof saved?.crewKey === "string" ? saved.crewKey : "",
    name: typeof saved?.name === "string" ? saved.name : "",
    deviceId: typeof saved?.deviceId === "string" && saved.deviceId ? saved.deviceId : crypto.randomUUID(),
  };
  if (!saved?.deviceId) {
    // Optional office settings must never prevent a local photo capture.
    try { localStorage.setItem(KEY, JSON.stringify(value)); } catch {}
  }
  return value;
}
export function saveSyncSettings(value: SyncSettings) {
  localStorage.setItem(KEY, JSON.stringify(value));
  window.dispatchEvent(new Event("snap-sync-settings"));
}
/** Capture the uploader when the photo is created, including while offline. */
export function uploadIdentity() { return loadSyncSettings().name.trim() || undefined; }
