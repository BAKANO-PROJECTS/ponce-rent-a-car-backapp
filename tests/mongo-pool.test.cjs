const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

test("Las invocaciones concurrentes comparten un pool limitado y un fallo permite reintentar", async (t) => {
  const env = { IS_VERCEL: true, DB_URI: "mongodb://127.0.0.1:1/synthetic" };
  require.cache[require.resolve("../dist/config/env")] = { exports: { env } };
  const { dbConnect } = require("../dist/config/mongo");
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  let first = true;
  const connect = t.mock.method(mongoose, "connect", async () => {
    if (first) {
      first = false;
      throw new Error("Fallo simulado");
    }
    return mongoose;
  });
  const batch = () => Promise.all(Array.from({ length: 32 }, () => dbConnect()));
  assert.deepEqual(await batch(), Array(32).fill(false));
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(await batch(), Array(32).fill(true));
  assert.equal(connect.mock.callCount(), 2);
  const [uri, options] = connect.mock.calls[1].arguments;
  assert.equal(uri, env.DB_URI);
  assert.equal(options.maxPoolSize, 5);
  assert.equal(options.minPoolSize, 0);
  assert.equal(options.maxIdleTimeMS, 60_000);
  assert.equal(options.waitQueueTimeoutMS, 8_000);
});
