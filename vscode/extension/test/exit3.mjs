// A bundled "host" that never serves: `--version` answers like the fake, otherwise exits with
// EXIT_CODE (default 3, "another window holds the lock").
if (process.argv.includes("--version")) {
  console.log(process.env.FAKE_VERSION ?? "9.9.9-fake")
  process.exit(0)
}
process.exit(Number(process.env.EXIT_CODE ?? 3))
