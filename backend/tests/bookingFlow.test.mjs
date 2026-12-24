/*
 * A lesson request from both sides, over HTTP: the learner asks, the
 * instructor accepts or declines, the learner moves the lesson.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import Booking from "../models/Booking.js";
import Enterprise from "../models/Enterprise.js";
import { startTestApp } from "./testApp.mjs";

const FIRST_DATE = "2027-03-01T10:00:00.000Z";
const NEW_DATE = "2027-03-08T15:00:00.000Z";

let app;
let learner;
let otherLearner;
let instructor;
let otherInstructor;

before(async () => {
  app = await startTestApp();
  learner = await app.signedIn("Learner", "user");
  otherLearner = await app.signedIn("Stranger", "user");
  instructor = await app.signedIn("Instructor", "enterprise");
  otherInstructor = await app.signedIn("Rival", "enterprise");
});

after(() => app?.stop());

beforeEach(() => Booking.deleteMany({}));

const send = (method, path, as, body) =>
  app.request(method, `/api/booking${path}`, { cookie: as?.cookie, body });

const ask = (as = learner, fields = {}) =>
  send("POST", "/", as, { instructorId: instructor.id, bookingDate: FIRST_DATE, ...fields });

const answer = (id, status, as = instructor) => send("PATCH", `/${id}/status`, as, { status });

const edit = (id, fields, as = learner) => send("PATCH", `/${id}`, as, fields);

const requested = async () => {
  const { status, body } = await ask();
  assert.equal(status, 201);
  return body.booking._id;
};

const accepted = async () => {
  const id = await requested();
  assert.equal((await answer(id, "confirmed")).status, 200);
  return id;
};

describe("asking for a lesson", () => {
  it("starts pending and shows up for both sides only", async () => {
    const id = await requested();

    const stored = await Booking.findById(id);
    assert.equal(stored.status, "pending");
    assert.equal(stored.confirmedAt, null);
    assert.equal(stored.respondedAt, null);

    for (const party of [learner, instructor]) {
      const list = await send("GET", "/", party);
      assert.deepEqual(list.body.map((booking) => booking._id), [id]);
      assert.equal((await send("GET", `/${id}`, party)).status, 200);
    }
    for (const outsider of [otherLearner, otherInstructor]) {
      assert.deepEqual((await send("GET", "/", outsider)).body, []);
      assert.equal((await send("GET", `/${id}`, outsider)).status, 403);
    }
  });

  it("ignores a status sent by the learner", async () => {
    const { body } = await ask(learner, { status: "confirmed" });
    assert.equal(body.booking.status, "pending");
  });

  it("needs a signed-in learner, a real instructor and a valid date", async () => {
    assert.equal((await ask(null)).status, 401);
    assert.equal((await ask(otherInstructor)).status, 403);
    assert.equal((await ask(learner, { instructorId: otherLearner.id })).status, 404);
    assert.equal((await ask(learner, { bookingDate: "next week" })).status, 400);
    assert.equal(await Booking.countDocuments(), 0);
  });

  it("refuses a service that belongs to another instructor", async () => {
    const service = await Enterprise.create({
      userId: otherInstructor.id, subject: "Theory class", price: 20,
    });
    assert.equal((await ask(learner, { serviceId: String(service._id) })).status, 400);
    assert.equal(await Booking.countDocuments(), 0);
  });
});

describe("answering a request", () => {
  it("accepts", async () => {
    const id = await requested();
    const { status, body } = await answer(id, "confirmed");
    assert.equal(status, 200);
    assert.equal(body.booking.status, "confirmed");

    const stored = await Booking.findById(id);
    assert.equal(stored.status, "confirmed");
    assert.ok(stored.confirmedAt);
    assert.ok(stored.respondedAt);
  });

  it("declines, which is an answer but not a confirmation", async () => {
    const id = await requested();
    assert.equal((await answer(id, "cancelled")).status, 200);

    const stored = await Booking.findById(id);
    assert.equal(stored.status, "cancelled");
    assert.equal(stored.confirmedAt, null);
    assert.ok(stored.respondedAt);
  });

  it("is up to the instructor who was asked", async () => {
    const id = await requested();
    assert.equal((await answer(id, "confirmed", learner)).status, 403);
    assert.equal((await answer(id, "confirmed", otherInstructor)).status, 404);
    assert.equal((await answer(id, "completed")).status, 400);
    assert.equal((await Booking.findById(id)).status, "pending");
  });
});

describe("moving a lesson", () => {
  it("sends an accepted lesson back for confirmation", async () => {
    const id = await accepted();
    const firstAnswer = (await Booking.findById(id)).respondedAt;

    const moved = await edit(id, { bookingDate: NEW_DATE });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.booking.status, "pending");
    assert.equal(moved.body.booking.bookingDate, NEW_DATE);
    assert.equal((await Booking.findById(id)).confirmedAt, null);

    /* The instructor agrees to the new date. Their response time is still
       measured by the first answer. */
    assert.equal((await answer(id, "confirmed")).status, 200);
    const stored = await Booking.findById(id);
    assert.equal(stored.status, "confirmed");
    assert.ok(stored.confirmedAt);
    assert.equal(stored.bookingDate.toISOString(), NEW_DATE);
    assert.deepEqual(stored.respondedAt, firstAnswer);
  });

  it("keeps the confirmation when the date stays the same", async () => {
    const id = await accepted();
    const { body } = await edit(id, { bookingDate: FIRST_DATE, notes: "Pick me up at work" });
    assert.equal(body.booking.status, "confirmed");
    assert.equal(body.booking.notes, "Pick me up at work");
    assert.ok((await Booking.findById(id)).confirmedAt);
  });

  it("does not let a learner confirm their own request", async () => {
    const id = await requested();
    assert.equal((await edit(id, { status: "confirmed" })).status, 400);
    assert.equal((await edit(id, { status: "confirmed", notes: "Please" })).status, 200);
    assert.equal((await Booking.findById(id)).status, "pending");
  });

  it("is only for the learner who asked", async () => {
    const id = await accepted();
    assert.equal((await edit(id, { bookingDate: NEW_DATE }, otherLearner)).status, 403);
    assert.equal((await edit(id, { bookingDate: NEW_DATE }, instructor)).status, 403);

    const stored = await Booking.findById(id);
    assert.equal(stored.status, "confirmed");
    assert.equal(stored.bookingDate.toISOString(), FIRST_DATE);
  });
});
