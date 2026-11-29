/** Passkeys are optional: the endpoints are there, tied to this site's domain. */
import { describe, expect, it } from "vitest";
import { env } from "../src/config.js";
import { userVerified } from "../src/modules/auth/auth.js";
import { ORIGIN, agent, signUp, uniqueEmail } from "./helpers.js";

describe("passkeys", () => {
  it("anyone can start a passkey sign-in, tied to this site's domain, and must verify themselves", async () => {
    const r = await agent().get("/api/auth/passkey/generate-authenticate-options").set("origin", ORIGIN);
    expect(r.status).toBe(200);
    expect(r.body.rpId).toBe(new URL(env.APP_BASE_URL).hostname);
  });

  it("only a signed-in person can add one; a new account has none", async () => {
    expect((await agent().get("/api/auth/passkey/generate-register-options").set("origin", ORIGIN)).status).toBe(401);
    const a = agent();
    await signUp(a, uniqueEmail("passkey"), "Pass Key");
    const opts = await a.get("/api/auth/passkey/generate-register-options").set("origin", ORIGIN);
    expect(opts.status).toBe(200);
    expect(opts.body.rp).toMatchObject({ name: "NFFL", id: new URL(env.APP_BASE_URL).hostname });
    expect(opts.body.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect((await a.get("/api/auth/passkey/list-user-passkeys").set("origin", ORIGIN)).body).toEqual([]);
  });

  it("a made-up passkey answer doesn't sign anyone in", async () => {
    const a = agent();
    await a.get("/api/auth/passkey/generate-authenticate-options").set("origin", ORIGIN);
    const r = await a.post("/api/auth/passkey/verify-authentication").set("origin", ORIGIN).send({ response: { id: "bogus", rawId: "bogus", type: "public-key", response: {} } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await a.get("/api/v1/me")).status).toBe(401);
  });

  it("a passkey sign-in without face, fingerprint or PIN is refused", async () => {
    const flags = (f: number) => Buffer.concat([Buffer.alloc(32), Buffer.from([f]), Buffer.alloc(4)]).toString("base64url");
    expect(userVerified(flags(0x05))).toBe(true); // present + verified
    expect(userVerified(flags(0x01))).toBe(false); // present only
    expect(userVerified(undefined)).toBe(false);
    const a = agent();
    await a.get("/api/auth/passkey/generate-authenticate-options").set("origin", ORIGIN);
    const r = await a.post("/api/auth/passkey/verify-authentication").set("origin", ORIGIN).send({ response: { id: "x", rawId: "x", type: "public-key", response: { authenticatorData: flags(0x01), clientDataJSON: "", signature: "" } } });
    expect(r.status).toBe(401);
    expect(r.body.message).toMatch(/face, fingerprint or device PIN/);
  });
});
