///|
fn id(value : StringView) -> Int64 raise {
  let n = @string.parse_int64(value) catch {
    _ => raise @channels.InvalidRequest
  }
  guard n > 0 else { raise @channels.InvalidRequest }
  n
}

///|
fn cursor(req : @moonback.Request, key : String) -> Int64? raise {
  match req.query().get(key) {
    Some(s) => Some(id(s))
    None => None
  }
}

///|
async fn body(req : @moonback.Request) -> Json {
  req.body.json() catch {
    _ => raise @channels.InvalidRequest
  }
}

///|
fn signed_in(
  f : async (@moonback.Request, String) -> Json,
) -> async (@moonback.Request, @moonback.Responder) -> Unit {
  async fn(req, res) {
    guard req.ctx.get_userdata(account_key) is Some(Some(account)) else {
      return res.send_json({ "error": "Sign in required" }, status=401)
    }
    let data = f(req, account.id) catch {
      @mcp.Unavailable =>
        return res.send_json(
          {
            "error": "Connection failed. Check the endpoint and installation access.",
          },
          status=502,
        )
      @channels.NotFound =>
        return res.send_json(
          { "error": "Not found or no longer available" },
          status=404,
        )
      @dschat.Forbidden =>
        return res.send_json({ "error": "Read-only access" }, status=403)
      @channels.InvalidRequest =>
        return res.send_json({ "error": "Invalid request" }, status=400)
      err => raise err
    }
    res.send_json(data, headers={ "Cache-Control": "no-store" })
  }
}

///|
fn in_channel(
  db : @database.DB,
  read : async (@database.Transaction, Int64, @moonback.Request) -> Json,
) -> async (@moonback.Request, @moonback.Responder) -> Unit {
  signed_in((req, user) => {
    let channel = id(req.params["channel"])
    db.with_transaction(tx => {
      ignore(@dschat.authorize(tx, user, channel))
      read(tx, channel, req)
    })
  })
}

///|
/// Mounts same-origin cookie sessions, Chat writes and read-only Tickets.
pub async fn app(
  db : @database.DB,
  auth : @auth.Auth,
  queue : &@tasks.DBTaskBackend,
  secure~ : Bool,
  catalog~ : Map[String, @channels.WorkerDefinition] = Map([]),
  admins~ : Array[String] = [],
  mcp~ : @mcp.Runtime? = None,
  identity~ : @channels.RouterName = @channels.default_router,
  team_name~ : String = "DS Chat",
) -> @moonback.App {
  let session_auth = @auth.SessionAuth(key=account_key, load_user=id => {
    db
    .query_opt("SELECT email FROM \"user\" WHERE id=$1", params=[id])
    .map(row => Account::{ id, email: row.get(0), })
  })
  let origin = @env.get_env_var("DS_PUBLIC_ORIGIN")
  let sender = email_sender()
  @moonback.App(ctx => {
    ctx.add_middleware(@csrf.middleware())
    ctx.add_middleware(
      @sessions.middleware(
        @pg_sessions.PostgresSessionStore(db),
        secure~,
        session_cookie_name="dstag",
      ),
    )
    ctx.add_middleware(session_auth.middleware())
    ctx.get("/api/auth-options", (_, res) => {
      res.send_json({
        "password": origin is None,
        "passkey": origin is Some(_),
        "email": origin is Some(_) && sender is Some(_),
      })
    })
    ctx.get("/health", (_, res) => res.send_json({ "ok": true }))
    ctx.get("/ready", (_, res) => {
      ignore(
        db.query_one(
          "SELECT 'channels'::regclass::text, 'dschat_messages'::regclass::text",
        ),
      )
      res.send_json({ "ok": true })
    })
    if origin is Some(url) {
      ctx.use_(
        passwordless(
          db,
          auth,
          session_auth,
          url,
          team_name,
          sender,
          @env.get_env_var("DS_PASSKEY_SECRET").unwrap_or(""),
        ),
      )
    } else {
      ctx.post("/api/login", (req, res) => {
        let data = req.body.json() catch {
          _ => return res.send_void(status=400)
        }
        guard data
          is { "email": String(email), "password": String(password), .. } else {
          return res.send_void(status=400)
        }
        guard auth.authenticate_password(
            identifier=email.trim().to_owned().to_lower(),
            password~,
          )
          is Some(user) else {
          return res.send_json(
            { "error": "Incorrect email or password" },
            status=401,
          )
        }
        guard session_auth.login_by_id(req, user) else {
          return res.send_void(status=401)
        }
        res.send_json({ "ok": true })
      })
    }
    ctx.post("/api/logout", (req, res) => {
      session_auth.logout(req)
      res.send_json({ "ok": true })
    })
    ctx.get(
      "/api/me/passkeys",
      signed_in((_, user) => {
        let sql =
          #|SELECT json_build_object('createdAt',created_at,'lastUsedAt',NULLIF(last_used_at,0))
          #|FROM credentials WHERE user_id=$1 AND kind='passkey' AND verified ORDER BY created_at DESC
        Json::array(db.query_all(sql, params=[user]).map(row => row.get(0)))
      }),
    )
    ctx.get(
      "/api/me",
      signed_in((_, user) => {
        guard db.query_opt("SELECT name,email FROM \"user\" WHERE id=$1", params=[
            user,
          ])
          is Some(row) else {
          raise @channels.NotFound
        }
        let name : String = row.get(0)
        let email : String = row.get(1)
        {
          "id": user,
          "name": name,
          "email": email,
          "passkeys": origin is Some(_),
          "teamName": team_name,
          "router": { "handle": identity.handle, "label": identity.label },
          "channels": @dschat.list_channels(
            db,
            user,
            catalog~,
            workspace_admin=admins.contains(user),
          ),
        }
      }),
    )
    ctx.post(
      "/api/channels",
      signed_in((req, user) => {
        guard body(req) is { "name": String(name), .. } else {
          raise @channels.InvalidRequest
        }
        { "id": @dschat.create_channel(db, user, name).to_string() }
      }),
    )
    if mcp is Some(runtime) {
      ctx.post(
        "/api/channels/:channel/mcp",
        signed_in((req, user) => {
          runtime.settings(db, user, id(req.params["channel"]), body(req))
        }),
      )
    }
    ctx.post(
      "/api/channels/:channel/settings",
      signed_in((req, user) => {
        @dschat.update_settings(
          db,
          user,
          id(req.params["channel"]),
          body(req),
          catalog~,
          workspace_admin=admins.contains(user),
        )
        { "ok": true }
      }),
    )
    ctx.post(
      "/api/channels/:channel/members",
      signed_in((req, user) => {
        guard body(req) is { "email": String(email), .. } else {
          raise @channels.InvalidRequest
        }
        @dschat.add_member(
          db,
          user,
          id(req.params["channel"]),
          email.trim().to_owned().to_lower(),
        )
        { "ok": true }
      }),
    )
    ctx.get(
      "/api/channels/:channel/messages",
      signed_in((req, user) => {
        Json::array(
          @dschat.messages(
            db,
            user,
            id(req.params["channel"]),
            identity~,
            root=cursor(req, "root"),
            search=req.query().get("q").unwrap_or("").trim().to_owned(),
            message=cursor(req, "message"),
            before=cursor(req, "before"),
          ),
        )
      }),
    )
    ctx.post(
      "/api/channels/:channel/messages",
      signed_in((req, user) => {
        guard body(req) is { "content": String(content), .. } else {
          raise @channels.InvalidRequest
        }
        let message = @dschat.post(
          db,
          queue,
          user,
          id(req.params["channel"]),
          content,
          identity~,
          root=cursor(req, "root"),
        )
        { "id": message.to_string() }
      }),
    )
    ctx.post(
      "/api/channels/:channel/messages/:message/reactions",
      signed_in((req, user) => {
        guard body(req) is { "emoji": String(emoji), .. } else {
          raise @channels.InvalidRequest
        }
        @dschat.react(
          db,
          user,
          id(req.params["channel"]),
          id(req.params["message"]),
          emoji,
        )
        { "ok": true }
      }),
    )
    ctx.get(
      "/api/channels/:channel/tickets",
      in_channel(db, (tx, channel, req) => {
        Json::array(@tickets.list(tx, channel, before=cursor(req, "before")))
      }),
    )
    ctx.get(
      "/api/channels/:channel/tickets/:ticket",
      in_channel(db, (tx, channel, req) => {
        @tickets.detail(tx, channel, id(req.params["ticket"]))
      }),
    )
  })
}
