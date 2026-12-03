const assert = require("node:assert/strict");
const { test, afterEach } = require("node:test");
const User = require("../models/User");
const Subject = require("../models/Subject");
const authController = require("../controllers/authController");
const subjectController = require("../controllers/subjectController");
const { isGoogleConfigured, isGitHubConfigured } = require("../config/passport");

const originalUserFindOne = User.findOne;
const originalUserCreate = User.create;
const originalSubjectFindOne = Subject.findOne;
const originalSubjectCreate = Subject.create;
const originalEnv = { ...process.env };

afterEach(() => {
  User.findOne = originalUserFindOne;
  User.create = originalUserCreate;
  Subject.findOne = originalSubjectFindOne;
  Subject.create = originalSubjectCreate;
  for (const k of Object.keys(process.env)) {
    if (!(k in originalEnv)) delete process.env[k];
  }
  Object.assign(process.env, originalEnv);
});

function createInMemoryUserModel(seedUsers = []) {
  const store = seedUsers.map((u) => {
    const doc = new User(u);
    doc.save = async function () {
      const idx = store.findIndex((x) => String(x._id) === String(doc._id));
      if (idx >= 0) store[idx] = doc;
      else store.push(doc);
      return doc;
    };
    return doc;
  });

  function matchesFilter(doc, filter) {
    if (!filter) return true;
    if (filter.$or) {
      return filter.$or.some((clause) => matchesFilter(doc, clause));
    }
    return Object.entries(filter).every(([key, val]) => {
      const actual = doc[key];
      if (val instanceof RegExp) {
        return typeof actual === "string" && val.test(actual);
      }
      return actual !== undefined && String(actual) === String(val);
    });
  }

  return {
    store,
    async findOne(filter) {
      return store.find((doc) => matchesFilter(doc, filter)) || null;
    },
    async create(payload) {
      const doc = new User(payload);
      await doc.validate();
      doc.save = async function () {
        return doc;
      };
      store.push(doc);
      return doc;
    }
  };
}

test("1. OAuth links googleId to existing local user with matching email without altering _id or password", async () => {
  const existing = new User({
    email: "scholar@example.com",
    password: "hashed-existing-password",
    name: "scholar_local",
    authProviders: ["local"]
  });
  const originalId = String(existing._id);
  const originalPassword = existing.password;
  const mockModel = createInMemoryUserModel([existing]);

  const linked = await authController.linkOrCreateOAuthUser(
    {
      provider: "google",
      providerId: "google-uid-123",
      email: "SCHOLAR@example.com",
      emailVerified: true,
      displayName: "Scholar Google",
      avatarUrl: "https://example.com/avatar.png"
    },
    mockModel
  );

  assert.equal(String(linked._id), originalId);
  assert.equal(linked.password, originalPassword);
  assert.equal(linked.name, "scholar_local");
  assert.equal(linked.googleId, "google-uid-123");
  assert.deepEqual(linked.authProviders, ["local", "google"]);
  assert.equal(mockModel.store.length, 1);
});

test("2. OAuth creates new GitHub user without requiring password and avoids username collisions", async () => {
  const existing = new User({
    email: "other@example.com",
    password: "secret",
    name: "pratham",
    username: "pratham"
  });
  const mockModel = createInMemoryUserModel([existing]);

  const created = await authController.linkOrCreateOAuthUser(
    {
      provider: "github",
      providerId: "gh-999",
      email: "pratham.gh@example.com",
      emailVerified: true,
      displayName: "Pratham",
      usernameHint: "pratham",
      avatarUrl: "https://avatars.githubusercontent.com/u/999"
    },
    mockModel
  );

  assert.equal(created.githubId, "gh-999");
  assert.equal(created.password, undefined);
  assert.equal(created.username, "pratham_2");
  assert.deepEqual(created.authProviders, ["github"]);
  assert.equal(mockModel.store.length, 2);

  // Validate real Mongoose schema allows OAuth user without password
  await created.validate();
});

test("3. Traditional local login still validates password and issues session userId", async () => {
  const userDoc = new User({
    email: "localuser@example.com",
    password: "my-local-password",
    name: "localuser"
  });
  // Simulate pre-save hashing
  const bcrypt = require("bcryptjs");
  userDoc.password = await bcrypt.hash("my-local-password", 10);

  User.findOne = async () => userDoc;

  const req = {
    body: { username: "localuser@example.com", password: "my-local-password" },
    session: {}
  };
  let jsonBody = null;
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      jsonBody = body;
      return this;
    }
  };

  await authController.login(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(jsonBody.message, "Login successful");
  assert.equal(String(req.session.userId), String(userDoc._id));
});

test("4. Unconfigured OAuth providers report false safely without throwing", () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GITHUB_CLIENT_ID;
  delete process.env.GITHUB_CLIENT_SECRET;
  assert.equal(isGoogleConfigured(), false);
  assert.equal(isGitHubConfigured(), false);
});

test("5. Subject creation allows 4+ subjects with no 3-subject capacity error while enforcing empty and duplicate checks", async () => {
  const subjects = [];
  Subject.findOne = async ({ userId, name }) => {
    return subjects.find(
      (s) => String(s.userId) === String(userId) && name.test(s.name)
    ) || null;
  };
  Subject.create = async ({ name, userId }) => {
    const created = { _id: `sub_${subjects.length + 1}`, name, userId };
    subjects.push(created);
    return created;
  };

  function makeRes() {
    return {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      }
    };
  }

  for (const title of ["OS", "DBMS", "Networks", "Compilers", "ML"]) {
    const res = makeRes();
    await subjectController.createSubject(
      { body: { name: title }, session: { userId: "user_1" } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.message, "Subject created");
  }
  assert.equal(subjects.length, 5);

  // Empty name check intact
  const emptyRes = makeRes();
  await subjectController.createSubject(
    { body: { name: "   " }, session: { userId: "user_1" } },
    emptyRes
  );
  assert.equal(emptyRes.statusCode, 400);
  assert.equal(emptyRes.body.message, "Subject name required");

  // Duplicate name check intact (case-insensitive)
  const dupRes = makeRes();
  await subjectController.createSubject(
    { body: { name: "compilers" }, session: { userId: "user_1" } },
    dupRes
  );
  assert.equal(dupRes.statusCode, 400);
  assert.equal(dupRes.body.message, "Subject already exists");
});

