///|
async test "Channel owners can select only deployment-authorized workers" {
  let container = @postgres.run(image="postgres:16-alpine")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    db.batch_execute(@fs.read_file("../migrations/dstag/schema.sql").text())
    db.batch_execute(@fs.read_file("../migrations/dschat/schema.sql").text())
    db.batch_execute(
      (
        #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES('a','Alice','alice@example.test',true)
      ),
    )
    let channel = @dschat.create_channel(db, "a", "ops")
    let file = Some("../e2e/live/workers.yaml")
    ignore(@workers.configure(db, {}, file))
    let patch : Json = {
      "workers": {
        "ops": { "enabled": true, "description": "Check workloads" },
      },
    }
    try @dschat.update_settings(db, "a", channel, patch) catch {
      @dschat.Forbidden => ()
      e => raise e
    } noraise {
      _ => fail("unauthorized worker")
    }
    let patch : Json = {
      "workers": {
        "devin": { "enabled": true, "description": "Check workloads" },
      },
    }
    @dschat.update_settings(db, "a", channel, patch)
    assert_true(
      @dschat.list_channels(db, "a")
      is [
        {
          "workers": [
            {
              "name": "devin",
              "description": "Check workloads",
              "enabled": True,
              ..
            },
          ],
          ..
        },
      ],
    )
    @dschat.update_settings(db, "a", channel, {
      "workers": { "devin": { "enabled": false } },
    })
    ignore(@workers.configure(db, {}, file))
    assert_true(
      @dschat.list_channels(db, "a")
      is [
        {
          "workers": [
            {
              "name": "devin",
              "description": "Check workloads",
              "enabled": False,
              ..
            },
          ],
          ..
        },
      ],
    )
  })
}
