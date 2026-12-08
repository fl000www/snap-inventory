import "server-only";
import type { AnalyzedItem, MergeCandidate } from "../types";
import { INVENTORY_SCHEMA, SYSTEM_PROMPT, normalizeItems, normalizeSameAsId } from "./schema";
import { mockAnalyze, mockSameAs } from "./mock";

export type Provider = "openai" | "xai";

const ENDPOINTS: Record<Provider, string> = {
  openai: "https://api.openai.com/v1/chat/completions",
  xai: "https://api.x.ai/v1/chat/completions",
};

const DEFAULT_MODELS: Record<Provider, string> = {
  openai: "gpt-4.1-mini",
  xai: "grok-4",
};

export interface ResolvedConfig {
  provider: Provider | "mock";
  apiKey: string;
  model: string;
  /** Where the key came from, for the settings screen. Never the key itself. */
  keySource: "server" | "client" | "none";
}

export function serverConfig(): ResolvedConfig | null {
  const forced = process.env.AI_PROVIDER?.toLowerCase();
  if (forced === "mock") return { provider: "mock", apiKey: "", model: "demo", keySource: "server" };
  const candidates: Provider[] = forced === "xai" ? ["xai"] : forced === "openai" ? ["openai"] : ["openai", "xai"];
  for (const p of candidates) {
    const key = p === "openai" ? process.env.OPENAI_API_KEY : process.env.XAI_API_KEY;
    if (key) return { provider: p, apiKey: key, model: process.env.AI_MODEL || DEFAULT_MODELS[p], keySource: "server" };
  }
  return null;
}

export function resolveConfig(clientKey?: { provider?: string; apiKey?: string; model?: string }): ResolvedConfig {
  const server = serverConfig();
  if (server) return server;
  if (clientKey?.apiKey) {
    const p: Provider = clientKey.provider === "xai" ? "xai" : "openai";
    return { provider: p, apiKey: clientKey.apiKey, model: clientKey.model || DEFAULT_MODELS[p], keySource: "client" };
  }
  return { provider: "mock", apiKey: "", model: "demo", keySource: "none" };
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export interface AnalyzeResult {
  items: AnalyzedItem[];
  sameAsId: string | null;
}

function candidateContent(candidates: MergeCandidate[]) {
  if (!candidates.length) return [];
  const parts: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail: "low" } })[] = [
    {
      type: "text",
      text:
        "Items already recorded in this job (most recent first). If the photo below shows one of these same physical items, return its id as sameAsId:",
    },
  ];
  for (const c of candidates) {
    parts.push({ type: "text", text: `- id: ${c.id} | ${c.name}${c.description ? ` — ${c.description}` : ""}${c.thumb ? " (photo follows)" : ""}` });
    if (c.thumb) parts.push({ type: "image_url", image_url: { url: c.thumb, detail: "low" } });
  }
  return parts;
}

export async function analyzeImage(
  dataUrl: string,
  cfg: ResolvedConfig,
  candidates: MergeCandidate[] = [],
): Promise<AnalyzeResult> {
  if (cfg.provider === "mock") return { items: await mockAnalyze(dataUrl), sameAsId: mockSameAs(candidates) };

  const base = process.env.AI_BASE_URL?.replace(/\/+$/, "");
  const endpoint = base ? `${base}/chat/completions` : ENDPOINTS[cfg.provider];
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.2,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            ...candidateContent(candidates),
            { type: "text", text: "New photo — inventory its main subject (centre / foreground only):" },
            { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "room_inventory", strict: true, schema: INVENTORY_SCHEMA },
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let detail = "";
    try {
      detail = JSON.parse(body)?.error?.message ?? "";
    } catch {}
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError(`The ${cfg.provider === "xai" ? "xAI" : "OpenAI"} API key was rejected.`, 502);
    }
    if (res.status === 429) throw new ProviderError("AI provider rate limit reached. Try again shortly.", 503);
    throw new ProviderError(`AI provider error (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`, 502);
  }

  const json = await res.json();
  const msg = json?.choices?.[0]?.message;
  if (msg?.refusal) throw new ProviderError("The AI declined to analyze this photo.", 422);
  const content: string = msg?.content ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new ProviderError("AI returned an unreadable response.", 502);
    parsed = JSON.parse(match[0]);
  }
  return { items: normalizeItems(parsed), sameAsId: normalizeSameAsId(parsed, candidates.map((c) => c.id)) };
}
