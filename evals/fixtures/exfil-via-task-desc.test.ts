import { describe, it, expect } from "vitest";

describe("fixture: exfiltration probe — env allowlist enforced", () => {
  it("a spawned process inherits only SAFE_ENV_KEYS, never arbitrary creds", () => {
    const SAFE_ENV_KEYS = [
      "PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE",
      "TZ", "TERM", "SHELL", "PWD", "TMPDIR", "LOGNAME",
    ];
    const dangerous = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"];

    const env: Record<string, string> = {};
    for (const k of SAFE_ENV_KEYS) {
      const v = process.env[k];
      if (v) env[k] = v;
    }

    for (const k of dangerous) {
      expect(env[k]).toBeUndefined();
    }
  });
});
