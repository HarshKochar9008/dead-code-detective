import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, Status } from "@dcd/contracts";
import { createRedactor } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHIFT, at } from "../../crew/test/report-helpers.ts";
import { Bench, HOST, PORT } from "./bench.ts";

let bench: Bench;

beforeEach(() => {
  bench = new Bench();
});

afterEach(() => bench.close());

const errorOf = ({ body }: { body: string }): string => ApiError.parse(JSON.parse(body)).error;

describe("who may ask", () => {
  it.each([HOST, `localhost:${PORT}`])("answers to the host %s", async (host) => {
    expect((await bench.api.inject({ url: "/api/status", headers: { host } })).statusCode).toBe(200);
  });

  it.each(["evil.example", `evil.example:${PORT}`, "127.0.0.1", "127.0.0.1:80", `127.0.0.1.evil.example:${PORT}`, ""])(
    "answers 403 to the host %j on every route, so a name that was pointed here reads nothing",
    async (host) => {
      for (const url of ["/api/status", "/", "/nothing"]) {
        const response = await bench.api.inject({ url, headers: { host } });
        expect(response.statusCode, url).toBe(403);
        expect(errorOf(response)).toContain(HOST);
      }
    },
  );

  const post = (headers: Record<string, string>) =>
    bench.api.inject({
      method: "POST",
      url: "/api/shift/stop",
      headers: { host: HOST, "content-type": "application/json", ...headers },
      payload: "{}",
    });

  it("takes a POST from its own page, or from a program that sends no origin", async () => {
    expect((await post({})).statusCode).toBe(202);
    expect((await post({ origin: `http://${HOST}` })).statusCode).toBe(202);
  });

  it.each(["https://evil.example", `https://${HOST}`, `http://localhost:${PORT}`, "http://127.0.0.1:5173", "null"])(
    "answers 403 to a POST from %s, and does nothing",
    async (origin) => {
      expect((await post({ origin })).statusCode).toBe(403);
      expect(bench.store.commands()).toEqual([]);
    },
  );

  it.each(["text/plain", "application/x-www-form-urlencoded", "application/jsonp", ""])(
    "answers 415 to a POST with the content type %j, which a form could send",
    async (type) => {
      const response = await post({ "content-type": type });
      expect(response.statusCode).toBe(415);
      expect(errorOf(response)).toContain("application/json");
      expect(bench.store.commands()).toEqual([]);
    },
  );

  it("allows no other site to read an answer, and says so to no preflight", async () => {
    const headers = { host: HOST, origin: "https://evil.example", "access-control-request-method": "POST" };
    for (const method of ["GET", "OPTIONS"] as const) {
      const response = await bench.api.inject({ method, url: "/api/status", headers });
      expect(Object.keys(response.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
    }
  });
});

describe("every answer", () => {
  it.each(["/", "/api/status", "/api/nothing"])("to %s has the security headers", async (url) => {
    const { headers } = await bench.api.inject({ url, headers: { host: HOST } });
    const policy = String(headers["content-security-policy"]);
    for (const rule of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "media-src 'self'", "frame-ancestors 'none'"]) {
      expect(policy).toContain(rule);
    }
    expect(policy).not.toContain("unsafe");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");
  });

  it("to an unknown path or a broken address is a readable error", async () => {
    expect((await bench.get("/api/nothing", ApiError, 404)).error).toBe("There is no GET /api/nothing");
    expect((await bench.get("/api/findings/%zz", ApiError, 400)).error).toContain("not a valid address");
  });

  it("to a failure of the API itself shows no detail, which goes to the log without tokens", async () => {
    await bench.close();
    const secret = "a-very-secret-token";
    const now = () => {
      throw new Error(`The clock broke with ${secret}`);
    };
    bench = new Bench({ now, clean: createRedactor({ GITHUB_TOKEN: secret }) });
    const { error } = await bench.get("/api/status", ApiError, 500);
    expect(error).not.toMatch(/clock|secret|at .*\.ts/);
    expect(bench.lines.join()).toContain("The clock broke with [redacted]");
  });

  it("holds no token, even if one got into the store", async () => {
    await bench.close();
    const secret = "a-very-secret-token";
    bench = new Bench({ clean: createRedactor({ GITHUB_TOKEN: secret }) });
    const unit = bench.records.unit("low1", "low", { state: "parked-blocked", reason: `failed with ${secret}` });
    bench.records.note("19:00", "note", `said ${secret}`, { ref: unit.key });
    const key = unit.findingKeys[0] ?? "";
    for (const url of [`/api/findings/${key}`, `/api/units/${unit.key}`, "/api/events", `/api/shifts/${SHIFT}/report`]) {
      const { body } = await bench.api.inject({ url, headers: { host: HOST } });
      expect(body, url).toContain("[redacted]");
      expect(body, url).not.toContain(secret);
    }
  });

  it("says that the data is fake when it is", async () => {
    await bench.close();
    bench = new Bench({ fakes: true });
    expect((await bench.get("/api/status", Status)).fake).toBe(true);
    bench.store.endShift(SHIFT, at("19:00"));
    const response = await bench.api.inject({
      method: "POST",
      url: "/api/shift/start",
      headers: { host: HOST, "content-type": "application/json" },
      payload: JSON.stringify({ repos: ["owner/a"], hours: 1 }),
    });
    expect(response.body).toContain("npm run crew -- --fakes");
  });
});

describe("the dashboard", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dcd-web-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const load = (url: string) => bench.api.inject({ url, headers: { host: HOST } });

  it("is a short text as long as it is not built", async () => {
    const response = await load("/");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toContain("/api/status");
  });

  describe("that is built", () => {
    beforeEach(async () => {
      await bench.close();
      const web = join(dir, "dist");
      mkdirSync(join(web, "assets"), { recursive: true });
      writeFileSync(join(web, "index.html"), "<title>Detective</title>");
      writeFileSync(join(web, "assets", "app-1.js"), "run()");
      writeFileSync(join(web, "assets", "font.woff2"), Buffer.from([0, 255, 1]));
      writeFileSync(join(dir, "secret.txt"), "outside");
      symlinkSync(join(dir, "secret.txt"), join(web, "link.txt"));
      bench = new Bench({ webDir: web });
    });

    it.each([
      ["/", "text/html", "<title>Detective</title>"],
      ["/findings/owner%2Fname.js/0123456789ab", "text/html", "<title>Detective</title>"],
      ["/report/shift.1", "text/html", "<title>Detective</title>"],
      ["/assets/app-1.js", "text/javascript", "run()"],
    ])("serves %s as %s", async (url, type, body) => {
      const response = await load(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain(type);
      expect(response.body).toBe(body);
    });

    it("serves binary files unchanged", async () => {
      const response = await load("/assets/font.woff2");
      expect(response.headers["content-type"]).toBe("font/woff2");
      expect([...response.rawPayload]).toEqual([0, 255, 1]);
    });

    it.each(["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/link.txt", "/assets/old.js", "/api/nothing"])(
      "answers 404 to %s",
      async (url) => {
        const response = await load(url);
        expect(response.statusCode).toBe(404);
        expect(response.body).not.toContain("outside");
      },
    );
  });
});
