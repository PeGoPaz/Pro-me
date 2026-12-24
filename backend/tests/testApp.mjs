/*
 * The auth and booking routes on a real HTTP server, backed by an in-memory
 * MongoDB.
 *
 * server.js connects and listens as a side effect of being imported, on a port
 * a test cannot read back, so the routers are mounted here behind the
 * middleware they depend on: JSON bodies, the sanitiser and a session.
 */
import bcrypt from "bcrypt";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

import sanitizeRequest from "../middleware/sanitize.js";
import User from "../models/User.js";
import authRoutes from "../routes/authRoutes.js";
import bookingRoutes from "../routes/bookingRoutes.js";

export const PASSWORD = "Password123";

export const startTestApp = async () => {
  const memoryServer = await MongoMemoryServer.create();
  await mongoose.connect(memoryServer.getUri("prome-test"));

  const app = express();
  /* One proxy hop, as on Render. It also lets a test pick the address the
     rate limiters see. */
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(sanitizeRequest);
  app.use(session({ name: "pro.me.sid", secret: "test", resave: false, saveUninitialized: false }));
  app.use("/api/auth", authRoutes);
  app.use("/api/booking", bookingRoutes);

  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    listening.on("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const request = async (method, path, { body, cookie, ip = "203.0.113.1" } = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "X-Forwarded-For": ip,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.getSetCookie()[0]?.split(";")[0],
    };
  };

  const login = (email, { password = PASSWORD, ip } = {}) =>
    request("POST", "/api/auth/login", { body: { email, password }, ip });

  /* Creates an account and signs in through the real login route. */
  const signedIn = async (name, role) => {
    const user = await User.create({
      name,
      email: `${name.toLowerCase()}@example.com`,
      password: await bcrypt.hash(PASSWORD, 4),
      role,
      ...(role === "enterprise" ? { providerType: "driving_instructor" } : {}),
    });
    const { status, cookie } = await login(user.email);
    if (status !== 200 || !cookie) throw new Error(`Could not sign in as ${name}: ${status}`);
    return { id: String(user._id), email: user.email, cookie };
  };

  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await memoryServer.stop();
  };

  return { request, login, signedIn, stop };
};
