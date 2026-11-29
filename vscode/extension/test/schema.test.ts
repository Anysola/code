import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const read = (rel: string) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"))

test("the config schema names the sections the agent reads and flags nothing else", () => {
  const schema = read("../schemas/config.schema.json")
  assert.equal(schema.additionalProperties, true)
  for (const key of ["permission", "permissions", "mcp", "hooks", "model", "agent", "agents", "instructions", "formatter", "lsp", "sandbox"]) {
    assert.ok(schema.properties[key], `missing ${key}`)
  }
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object") return
    const n = node as Record<string, unknown>
    if (n.type === "object" && "properties" in n) assert.notEqual(n.additionalProperties, false, `${path} must not reject unknown keys`)
    for (const [k, v] of Object.entries(n)) walk(v, `${path}/${k}`)
  }
  walk(schema, "")
})

test("the manifest contributes the settings, the validation and no full view", () => {
  const pkg = read("../package.json")
  const props = pkg.contributes.configuration.properties
  for (const key of ["anysola.defaultMode", "anysola.defaultModel", "anysola.attachEditorContext", "anysola.notifyWhenDone"]) assert.ok(props[key], key)
  // A repository's own settings must not be able to start sessions in Auto or pick a model.
  assert.equal(props["anysola.defaultMode"].scope, "application")
  assert.equal(props["anysola.defaultModel"].scope, "application")
  assert.ok(pkg.contributes.jsonValidation.length > 0)
  assert.ok(!JSON.stringify(pkg).includes("anysola.full"))
  assert.ok(!pkg.contributes.commands.some((c: { command: string }) => c.command === "anysola.openFull"))
})
