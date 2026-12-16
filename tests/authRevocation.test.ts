import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AuthManager } from "../server/auth.ts";

test("auth token is rejected after logout and AuthManager restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-auth-"));
  const authFile = path.join(dir, "auth.json");
  const secret = "test-signing-secret-xyz-1234567890";
  const auth1 = new AuthManager({ authFilePath: authFile, signingSecret: secret });
  const { token } = auth1.claim("password123");
  assert.ok(auth1.verifyToken(token));
  auth1.revokeToken(token);
  assert.equal(auth1.verifyToken(token), null);

  const auth2 = new AuthManager({ authFilePath: authFile, signingSecret: secret });
  assert.equal(auth2.verifyToken(token), null);
});