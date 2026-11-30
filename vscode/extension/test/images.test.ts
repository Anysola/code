import assert from "node:assert/strict"
import { test } from "node:test"

import { IMAGE_MAX_BASE64, plainName, sniffImage, validDraft } from "../src/images.ts"

const bytes = (...b: number[]) => Uint8Array.from(b)

test("image type comes from the bytes", () => {
  assert.equal(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), "image/png")
  assert.equal(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg")
  assert.equal(sniffImage(Buffer.from("GIF89a....")), "image/gif")
  assert.equal(sniffImage(Buffer.from("GIF87a....")), "image/gif")
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp")
})

test("what is not an image is refused, whatever its name", () => {
  assert.equal(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null)
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WAVEfmt ")), null)
  assert.equal(sniffImage(Buffer.from("GIF90a")), null)
  assert.equal(sniffImage(bytes(0x89, 0x50)), null)
  assert.equal(sniffImage(new Uint8Array()), null)
})

test("plainName keeps the last part, no control characters", () => {
  assert.equal(plainName("/a/b/shot.png"), "shot.png")
  assert.equal(plainName("C:\\x\\y.png"), "y.png")
  assert.equal(plainName("a\u202eb\nc.png"), "a b c.png")
  assert.equal(plainName(""), "image")
  assert.equal(plainName("x".repeat(500)).length, 200)
})

const good = { mime: "image/png", data: "AAAA", name: "a.png" }

test("validDraft takes a list of images", () => {
  assert.deepEqual(validDraft([]), [])
  assert.deepEqual(validDraft([good]), [good])
})

test("validDraft refuses anything off", () => {
  assert.equal(validDraft(null), null)
  assert.equal(validDraft({}), null)
  assert.equal(validDraft(Array(11).fill(good)), null)
  assert.equal(validDraft([{ ...good, mime: "image/svg+xml" }]), null)
  assert.equal(validDraft([{ ...good, mime: "text/html" }]), null)
  assert.equal(validDraft([{ ...good, data: "" }]), null)
  assert.equal(validDraft([{ ...good, data: "A".repeat(IMAGE_MAX_BASE64 + 1) }]), null)
  assert.equal(validDraft([{ ...good, name: 1 }]), null)
  assert.equal(validDraft([good, "x"]), null)
})
