///|
async test "Deployment links named workers to their environments and channels" {
  let config = parse(@fs.read_file("../deploy/workers.example.yaml").text())
  assert_true(config.grants is [{ channel: "1", workers: [_, "devin"], }])
  assert_true(
    config.environments is Some(envs) &&
    envs.get("lab") is Some({ "type": "ssh", .. }),
  )
  assert_true(
    config.workers.get("devin") is Some({ "type": "devin_cloud", .. }),
  )
}
