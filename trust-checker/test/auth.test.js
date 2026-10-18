"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { passwordMatches, hashKind } = require("../src/auth");

test("bcrypt and argon2 desk hashes both verify", async () => {
  const { bcrypt, argon2id } = require("hash-wasm");
  const bcryptHash = await bcrypt({
    password: "desk-test-pass",
    salt: crypto.randomBytes(16),
    costFactor: 4,
    outputType: "encoded",
  });
  assert.equal(hashKind(bcryptHash), "bcrypt");
  assert.equal(await passwordMatches("desk-test-pass", bcryptHash), true);
  assert.equal(await passwordMatches("nope", bcryptHash), false);
  const argonHash = await argon2id({
    password: "desk-test-pass",
    salt: crypto.randomBytes(16),
    parallelism: 1,
    iterations: 2,
    memorySize: 1024,
    hashLength: 16,
    outputType: "encoded",
  });
  assert.equal(hashKind(argonHash), "argon2");
  assert.equal(await passwordMatches("desk-test-pass", argonHash), true);
  assert.equal(await passwordMatches("desk-test-pass", "plaintext"), false);
});
