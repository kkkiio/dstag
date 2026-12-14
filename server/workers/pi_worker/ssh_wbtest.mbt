///|
test "SSH output hides repeated tokens split across reads" {
  let mut output = b""
  let send = fn(chunk : BytesView) { output = output + chunk.to_owned() }
  let mut tail = b""
  for chunk in [b"hello se", b"cr", b"etsec", b"ret!"] {
    tail = redact(tail + chunk, b"secret", send)
  }
  assert_eq(output + tail, b"hello [REDACTED][REDACTED]!")
}

///|
test "worker configurations without integrations still load" {
  let deployment : Deployment = @json.from_json({
    "environments": {},
    "workers": {},
  })
  assert_true(deployment.integrations is None)
}

///|
test "remote Bash preserves each quoted argument" {
  assert_eq(quote("a'b'c"), "'a'\\''b'\\''c'")
}
