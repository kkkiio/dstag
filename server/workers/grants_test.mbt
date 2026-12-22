///|
async test "Channel owners can select only deployment-authorized workers" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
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
        #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES('a','Alice','alice@example.test',true),('b','Bob','bob@example.test',true)
      ),
    )
    let channel = @dschat.create_channel(db, "a", "ops")
    @env.set_env_var("OPENCODE_API_KEY", "test-key")
    let file = Some("../e2e/live/workers.yaml")
    let (catalog, _, _) = @workers.configure(db, {}, file)
    assert_true(
      @dschat.list_channels(db, "a", catalog~)
      is [
        {
          "workers": [
            { "name": "researcher", "assigned": False, "editable": True, .. },
          ],
          ..
        },
      ],
    )
    let add : Json = {
      "workers": {
        "researcher": { "add": true, "description": "Check workloads" },
      },
    }
    @dschat.add_member(db, "a", channel, "bob@example.test")
    try
      @dschat.update_settings(
        db,
        "b",
        channel,
        add,
        catalog~,
        workspace_admin=true,
      )
    catch {
      @dschat.Forbidden => ()
      e => raise e
    } noraise {
      _ => fail("Member changed Worker settings")
    }
    @dschat.update_settings(db, "a", channel, add, catalog~)
    @dschat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "researcher": { "enabled": false } } },
      catalog~,
    )
    let (after, _, _) = @workers.configure(db, {}, file)
    assert_true(
      @dschat.list_channels(db, "a", catalog=after)
      is [
        {
          "workers": [
            {
              "name": "researcher",
              "assigned": True,
              "enabled": False,
              "description": "Check workloads",
              ..
            },
          ],
          ..
        },
      ],
    )
    catalog["ops"] = {
      snapshot: { "environment": "local" },
      channel_managed: false,
    }
    let ops : Json = { "workers": { "ops": { "add": true } } }
    try @dschat.update_settings(db, "a", channel, ops, catalog~) catch {
      @dschat.Forbidden => ()
      e => raise e
    } noraise {
      _ => fail("Owner added restricted Worker")
    }
    @dschat.update_settings(
      db,
      "a",
      channel,
      ops,
      catalog~,
      workspace_admin=true,
    )
    assert_true(
      @dschat.list_channels(db, "a", catalog~)
      is [
        {
          "workers": [
            { "name": "ops", "editable": False, "enabled": True, .. },
            _,
          ],
          ..
        },
      ],
    )
    let patches : Array[Json] = [
      { "workers": { "ops": null } },
      { "workers": { "ops": { "enabled": false } } },
      { "workers": { "ops": { "description": "change" } } },
    ]
    for patch in patches {
      try @dschat.update_settings(db, "a", channel, patch, catalog~) catch {
        @dschat.Forbidden => ()
        e => raise e
      } noraise {
        _ => fail("Owner changed restricted Worker")
      }
    }
    @dschat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "ops": null } },
      catalog~,
      workspace_admin=true,
    )
    @dschat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "researcher": null } },
      catalog~,
    )
    ignore(@workers.configure(db, {}, file))
    assert_true(
      @dschat.list_channels(db, "a", catalog~)
      is [{ "workers": [{ "name": "researcher", "assigned": False, .. }], .. }],
    )
    let (example, _, _) = @workers.configure(
      db,
      {},
      Some("../deploy/workers.example.yaml"),
    )
    assert_true(example["local-agent"].channel_managed)
    assert_false(example["lab-ops"].channel_managed)
  })
}
