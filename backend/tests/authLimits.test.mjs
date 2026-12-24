/*
 * The brute-force limits on login and register.
 *
 * The counters live for the whole process, so each test uses its own address.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import User from "../models/User.js";
import { PASSWORD, startTestApp } from "./testApp.mjs";

let app;
let learner;

before(async () => {
  app = await startTestApp();
  learner = await app.signedIn("Learner", "user");
});

after(() => app?.stop());

const failLogin = (ip) => app.login(learner.email, { password: "Wrong-password1", ip });

describe("login limit", () => {
  it("blocks an address after five failures, even with the right password", async () => {
    const ip = "203.0.113.10";
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await failLogin(ip)).status, 401);
    }

    const blocked = await app.login(learner.email, { ip });
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.message, /Too many failed sign-in attempts/);
    assert.equal(blocked.cookie, undefined);

    /* The same account can still sign in from another address. */
    assert.equal((await app.login(learner.email, { ip: "203.0.113.11" })).status, 200);
  });

  it("does not count successful sign-ins", async () => {
    const ip = "203.0.113.20";
    for (let i = 0; i < 7; i += 1) {
      assert.equal((await app.login(learner.email, { ip })).status, 200);
    }

    /* The full budget of five failures is still there. */
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await failLogin(ip)).status, 401);
    }
    assert.equal((await failLogin(ip)).status, 429);
  });

  it("leaves /me alone, which the frontend calls on every page load", async () => {
    /* Regression: the limiter used to wrap all of /api/auth, so refreshing
       the page a few times signed the user out. */
    const ip = "203.0.113.30";
    for (let i = 0; i < 5; i += 1) await failLogin(ip);
    assert.equal((await failLogin(ip)).status, 429);

    for (let i = 0; i < 12; i += 1) {
      const me = await app.request("GET", "/api/auth/me", { cookie: learner.cookie, ip });
      assert.equal(me.status, 200);
      assert.equal(me.body.user.email, learner.email);
    }
  });
});

describe("register limit", () => {
  it("counts every attempt and blocks the eleventh", async () => {
    const ip = "203.0.113.40";
    const register = (email, password) =>
      app.request("POST", "/api/auth/register", {
        body: { name: "New learner", email, password, role: "user" },
        ip,
      });

    /* One that succeeds, nine that fail validation. */
    assert.equal((await register("new@example.com", PASSWORD)).status, 201);
    for (let i = 0; i < 9; i += 1) {
      assert.equal((await register("late@example.com", "short")).status, 400);
    }

    const blocked = await register("late@example.com", PASSWORD);
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.message, /Too many accounts created/);
    assert.equal(await User.countDocuments({ email: "late@example.com" }), 0);
  });
});
