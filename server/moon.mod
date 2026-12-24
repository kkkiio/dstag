// Learn more about moon.mod configuration:
// https://docs.moonbitlang.com/en/latest/toolchain/moon/module.html
//
// To add a dependency, run this command in your terminal:
//   moon add moonbitlang/x
//
// Or manually declare it in `import`, for example:
// import {
//   "moonbitlang/x@0.4.6",
// }
import {
  "moonbitlang/async@0.22.10",
  "mizchi/github@0.1.6",
  "moonbitlang/moonback@0.8.11",
  "moonbitlang/x@0.5.9",
  "KKKIIO/slog@0.1.0",
  "KKKIIO/moondark@0.6.0",
  "KKKIIO/moondark_postgresql@0.6.0",
  "KKKIIO/pi@0.8.0",
  "xziheng/testcontainers@0.2.0",
  "moonbit-community/yaml@0.0.10",
}

preferred_target = "native"

name = "KKKIIO/dstag"

version = "0.8.0"

readme = "README.md"

repository = "https://github.com/kkkiio/dstag"

license = "Apache-2.0"

keywords = [ "agent", "multi-agent", "team", "organization" ]

description = "Agent system for teams."
