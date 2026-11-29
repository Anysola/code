import assert from "node:assert/strict"
import { test } from "node:test"

import { inside, isSensitive, normalize, samePath } from "../src/paths.ts"

test("normalize", () => {
  assert.equal(normalize("C:\\w\\p\\"), "C:/w/p")
  assert.equal(normalize("/home/a/"), "/home/a")
  assert.equal(normalize("/"), "/")
})

test("Windows paths compare without case and slash style", () => {
  assert.ok(samePath("c:\\Users\\m\\proj", "C:/Users/m/proj/"))
  assert.ok(!samePath("c:\\Users\\m\\proj", "C:/Users/m/other"))
})

test("other systems keep case", () => {
  assert.ok(samePath("/home/a/p/", "/home/a/p"))
  assert.ok(!samePath("/home/a/P", "/home/a/p"))
})

test("inside", () => {
  assert.ok(inside("/w", "/w/a/b.ts"))
  assert.ok(inside("/w", "/w"))
  assert.ok(!inside("/w", "/w2/a.ts"))
  assert.ok(!inside("/w", "/x/w/a.ts"))
  assert.ok(inside("c:\\W", "C:/w/a.ts"))
  assert.ok(!inside("C:\\w", "D:\\w\\a.ts"))
})

test("sensitive names", () => {
  for (const n of [".env", ".env.local", "a/server.pem", "k.key", "id_rsa", "id_ed25519.pub", "c.p12", ".npmrc", ".netrc", "credentials.json", "secrets.yml", "secret.txt", ".envrc", "a/.git-credentials", ".pgpass", ".pypirc", "h/.kube/config", "kubeconfig", "app.jks", "release.keystore", "terraform.tfvars", "prod.auto.tfvars", "terraform.tfstate", "terraform.tfstate.backup", "h/.docker/config.json", "service-account.json", "service-account-prod.json", "service_account_key.json", "id_ecdsa_sk"])
    assert.ok(isSensitive(n), n)
  for (const n of ["environment.ts", "keyboard.ts", "a/readme.md", "monkey.keys", ".envrc.md", "config", "a/config.json", "tfvars.md", "docker/config.json", "service.json", "a/.kube/notes"]) assert.ok(!isSensitive(n), n)
})
