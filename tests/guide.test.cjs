const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const env = { JWT_SECRET: randomBytes(32).toString("hex") };
require.cache[require.resolve("../dist/config/env")] = { exports: { env } };
const { User } = require("../dist/models/user.model");
const { guideAccounts } = require("../dist/services/guide");
const { provisionGuideAccounts } = require("../dist/services/guideProvision");
const { authMiddleware } = require("../dist/middlewares/auth.middleware");
const router = require("../dist/routes/guide.routes").default;
const { publicLandingPage } = require("../dist/utils/landingPage");

test("La guía requiere un administrador autorizado y evita caché y atribución", () => {
  const [admin, handle] = router.stack[0].route.stack.map(layer => layer.handle);
  for (const [email, accountType, expected] of [
    [guideAccounts[0], "admin", 200], [guideAccounts[1], "admin", 200],
    [guideAccounts[0], "employee", 403], ["other@example.invalid", "admin", 403],
  ]) {
    const req = { user: { email, accountType } };
    const res = { code: 200, set(k, v) { this[k] = v; }, status(c) { this.code = c; return this; },
      json(data) { this.data = data; } };
    admin(req, res, () => handle(req, res));
    assert.equal(res.code, expected);
    if (expected === 200) {
      assert.match(res["Cache-Control"], /no-store/);
      assert.equal(JSON.parse(res.data.claude).mcpServers.ponce_chrome.command, "npx");
      assert.match(res.data.codex, /--isolated/);
    } else assert.equal(res.data.codex, undefined);
  }
  assert.equal(publicLandingPage("/guia"), undefined);
  assert.equal(publicLandingPage("/guias-de-viaje"), "/guias-de-viaje");
});

test("El alta solo usa hashes válidos, respeta cuentas de cliente y no repite rotaciones", async t => {
  let writes = 0;
  t.mock.method(User, "findOne", ({ email }) => ({ select: async () =>
    email === guideAccounts[0] ? { accountType: "customer" } : null }));
  t.mock.method(User, "updateOne", async ({ email }, update) => {
    assert.equal(email, guideAccounts[1]);
    assert.equal(update.$setOnInsert.accountType, "admin");
    assert.equal(update.$setOnInsert.sessionVersion, 1);
    writes++;
  });
  await provisionGuideAccounts();
  assert.equal(writes, 0);
  env.GUIDE_SETUP = "[]";
  await assert.rejects(provisionGuideAccounts());
  const hash = bcrypt.hashSync(randomBytes(32).toString("hex"), 12);
  env.GUIDE_SETUP = JSON.stringify([hash, hash]);
  await provisionGuideAccounts();
  assert.equal(writes, 1);
  User.findOne.mock.mockImplementation(() => ({ select: async () => ({ accountType: "admin", sessionVersion: 1 }) }));
  await provisionGuideAccounts();
  assert.equal(writes, 1);
});

test("La rotación invalida la sesión anterior y conserva las demás cuentas", async t => {
  const user = { _id: "synthetic", isActive: true, accountType: "admin", sessionVersion: 1 };
  t.mock.method(User, "findById", () => ({ select: () => ({ lean: async () => user }) }));
  async function check(sessionVersion) {
    const token = jwt.sign({ userId: user._id, sessionVersion }, env.JWT_SECRET);
    const req = { headers: { authorization: "Bearer " + token } };
    const res = { status(code) { this.code = code; return this; }, json() {} };
    await authMiddleware(req, res, () => { res.code = 200; });
    return res.code;
  }
  assert.equal(await check(undefined), 401);
  assert.equal(await check(1), 200);
  user.sessionVersion = undefined;
  assert.equal(await check(undefined), 200);
});
