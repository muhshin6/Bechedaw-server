import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

const GENERIC_GEMINI_ERROR = "AI shopping assistant is temporarily unavailable.";
const DEFAULT_TIMEOUT_MS = 12_000;

/**
 * Minimal Gemini REST client using Node's built-in fetch (no extra dependency).
 * The API key is sent via the x-goog-api-key header so it never appears in URLs,
 * error messages, or logs. Injectable for tests.
 */
export const createGeminiClient = ({
  apiKey = env.geminiApiKey,
  model = env.geminiModel,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) => {
  const redact = (value) => {
    let text = typeof value === "string" ? value : "";
    if (apiKey) text = text.split(apiKey).join("[REDACTED]");
    return text.slice(0, 300);
  };

  const generate = async ({ systemInstruction, prompt }) => {
    if (!apiKey) {
      throw new HttpError(503, GENERIC_GEMINI_ERROR);
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 700,
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                answer: { type: "STRING" },
                listingIds: { type: "ARRAY", items: { type: "STRING" } },
              },
              required: ["answer", "listingIds"],
            },
          },
          safetySettings: [
            { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
            { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      console.error("[assistant] gemini_network_error", {
        message: redact(error?.message || "Unknown network error"),
      });
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    if (!response?.ok) {
      console.error("[assistant] gemini_upstream_error", {
        status: response?.status,
      });
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      console.error("[assistant] gemini_parse_error");
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string" || !text.trim()) {
      console.error("[assistant] gemini_empty_response", {
        finishReason: payload?.candidates?.[0]?.finishReason,
      });
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      console.error("[assistant] gemini_invalid_json");
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    if (!parsed || typeof parsed !== "object") {
      throw new HttpError(502, GENERIC_GEMINI_ERROR);
    }

    return parsed;
  };

  return { generate, model };
};

export const geminiClient = createGeminiClient();
