///|
async test "Deployment links named workers to their environments and configuration policies" {
  let config = parse(@fs.read_file("../deploy/workers.example.yaml").text())
  assert_true(channel_managed(config.workers["devin"]))
  assert_false(channel_managed(config.workers["lab-ops"]))
  assert_false(channel_managed({}))
  assert_true(
    config.environments is Some(envs) &&
    envs.get("lab") is Some({ "type": "ssh", .. }),
  )
  assert_true(
    config.workers.get("devin") is Some({ "type": "devin_cloud", .. }),
  )
}
