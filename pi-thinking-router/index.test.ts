import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyWithRouter,
  explicitIntent,
  loadRouterConfig,
  parseRouterReply,
  routePrompt,
} from "./index";

describe("L0 explicit intent (deterministic contract)", () => {
  it("parses /think tier anywhere in the prompt", () => {
    expect(explicitIntent("fix the parser /think:high")).toBe("high");
    expect(explicitIntent("/think=low: show me the file")).toBe("low");
    expect(explicitIntent("/think:off keep it cheap")).toBe("off");
  });

  it("maps xhigh/max to the heaviest requestable tier", () => {
    expect(explicitIntent("ultra /think:xhigh please")).toBe("high");
    expect(explicitIntent("/think:max")).toBe("high");
  });

  it("is null when absent or unknown", () => {
    expect(explicitIntent("fix the parser")).toBeNull();
    expect(explicitIntent("/think:sideways")).toBeNull();
  });

  it("is language-independent (RO/RU prompts with the tag work)", () => {
    expect(explicitIntent("resolvați testul /think:high")).toBe("high");
    expect(explicitIntent("покажи файл /think:low")).toBe("low");
  });
});

describe("L1 parser", () => {
  it("accepts clean tier words case-insensitively", () => {
    expect(parseRouterReply("low")).toBe("low");
    expect(parseRouterReply("MEDIUM")).toBe("medium");
    expect(parseRouterReply(" HIGH ")).toBe("high");
  });
  it("tolerates chatter around the word", () => {
    expect(parseRouterReply('Answer: "high"')).toBe("high");
    expect(parseRouterReply("I classify it as medium.")).toBe("medium");
  });
  it("treats OFF as low (router never controls off)", () => {
    expect(parseRouterReply("OFF")).toBe("low");
  });
  it("returns null on garbage", () => {
    expect(parseRouterReply("")).toBeNull();
    expect(parseRouterReply("HELLO.")).toBeNull();
  });
});

describe("L1 router LLM call (fetch mocked)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("posts to /chat/completions and returns the parsed tier", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "HIGH" } }] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const cfg = {
      enabled: true,
      model: "qwen2.5:7b",
      baseUrl: "https://example/v1",
      apiKey: "k",
      timeoutMs: 1000,
    };
    const tier = await classifyWithRouter(cfg, "race condition in the lock");
    expect(tier).toBe("high");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example/v1/chat/completions");
    const body = JSON.parse((init.body as string) as string);
    expect(body.model).toBe("qwen2.5:7b");
    expect(body.max_tokens).toBeLessThanOrEqual(16);
  });

  it("returns null on HTTP error (fallback path)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    const tier = await classifyWithRouter(
      { enabled: true, model: "m", baseUrl: "https://e/v1", apiKey: "k", timeoutMs: 1000 },
      "x",
    );
    expect(tier).toBeNull();
  });

  it("returns null on timeout (fallback path)", async () => {
    // fetch never resolves on its own; it only rejects when the AbortSignal fires.
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const signal = init.signal as AbortSignal;
        return new Promise((_res, rej) => {
          signal.addEventListener("abort", () => rej(new Error("aborted")));
        });
      }),
    );
    const start = Date.now();
    const tier = await classifyWithRouter(
      { enabled: true, model: "m", baseUrl: "https://e/v1", apiKey: "k", timeoutMs: 25 },
      "x",
    );
    expect(tier).toBeNull();
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("routePrompt (L0 → L1 → L2)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("explicit beats the router", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: "LOW" } }] }) }),
    );
    const r = await routePrompt(
      { enabled: true, model: "m", baseUrl: "https://e/v1", apiKey: "k", timeoutMs: 1000 },
      "deep audit /think:high",
    );
    expect(r).toEqual({ tier: "high", via: "explicit" });
  });

  it("falls back to medium when the router is disabled/offline", async () => {
    const r = await routePrompt(
      { enabled: false, model: "m", baseUrl: "https://e/v1", apiKey: "k", timeoutMs: 1000 },
      "anything",
    );
    expect(r).toEqual({ tier: "medium", via: "fallback" });
  });

  it("uses the router answer when present", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: "LOW" } }] }) }),
    );
    const r = await routePrompt(
      { enabled: true, model: "m", baseUrl: "https://e/v1", apiKey: "k", timeoutMs: 1000 },
      "show me the file",
    );
    expect(r).toEqual({ tier: "low", via: "router" });
  });
});

describe("loadRouterConfig", () => {
  it("defaults to enabled, qwen2.5:7b, 5s timeout", () => {
    const cfg = loadRouterConfig({});
    expect(cfg.enabled).toBe(true);
    expect(cfg.model).toBe("qwen2.5:7b");
    expect(cfg.timeoutMs).toBe(5000);
  });
  it("disables via PI_THINK_ROUTER=off", () => {
    expect(loadRouterConfig({ PI_THINK_ROUTER: "off" }).enabled).toBe(false);
  });
  it("reads env overrides", () => {
    const cfg = loadRouterConfig({
      PI_THINK_ROUTER_MODEL: "llama3.2:3b",
      PI_THINK_ROUTER_BASE_URL: "https://other:11434/v1/",
      PI_THINK_ROUTER_API_KEY: "env-key",
      PI_THINK_ROUTER_TIMEOUT_MS: "2000",
    });
    expect(cfg.model).toBe("llama3.2:3b");
    expect(cfg.baseUrl).toBe("https://other:11434/v1");
    expect(cfg.apiKey).toBe("env-key");
    expect(cfg.timeoutMs).toBe(2000);
  });
});
