///|
priv struct Account {
  id : String
  email : String
}

///|
impl @auth.AuthUser for Account with fn id(self) {
  self.id
}

///|
impl @auth.AuthUser for Account with fn is_active(_) {
  true
}

///|
extenum @moonback.TypedBox += {
  AccountBox(Account?)
}

///|
let account_key : @moonback.TypedKey[Account?] = @moonback.TypedKey(
  box=u => AccountBox(u),
  unbox=b => if b is AccountBox(u) { Some(u) } else { None },
)

///|
priv struct Challenges {
  db : @database.DB
}

///|
impl @auth.MagicLinkStore for Challenges with fn save(self, c) {
  let sql =
    #|WITH expired AS (DELETE FROM login_links WHERE expires_at<=extract(epoch FROM now())*1000)
    #|INSERT INTO login_links(token_hash,email,nonce,expires_at,bound_user_id) VALUES($1,$2,$3,$4,$5)
  ignore(
    self.db.execute(sql, params=[
      c.token_hash,
      c.email,
      c.browser_nonce,
      c.expires_at,
      c.bound_user_id,
    ]),
  )
}

///|
impl @auth.MagicLinkStore for Challenges with fn consume(self, hash, nonce, now) {
  let sql =
    #|DELETE FROM login_links WHERE token_hash=$1 AND nonce=$2 AND expires_at>$3 RETURNING email,expires_at,bound_user_id
  guard self.db.query_opt(sql, params=[hash, nonce, now]) is Some(row) else {
    return None
  }
  Some({
    token_hash: hash,
    browser_nonce: nonce,
    email: row.get(0),
    expires_at: row.get(1),
    bound_user_id: row.get(2),
    next: None,
  })
}

///|
impl @auth.PasskeyChallengeStore for Challenges with fn save(self, c) {
  let sql =
    #|WITH expired AS (DELETE FROM passkey_challenges WHERE expires_at<=extract(epoch FROM now())*1000)
    #|INSERT INTO passkey_challenges(value,nonce,rp_id,origin,user_id,expires_at) VALUES($1,$2,$3,$4,$5,$6)
  let ctx = c.context
  ignore(
    self.db.execute(sql, params=[
      c.value,
      ctx.browser_nonce,
      ctx.rp_id,
      ctx.origin,
      ctx.user_id,
      c.expires_at,
    ]),
  )
}

///|
impl @auth.PasskeyChallengeStore for Challenges with fn consume(
  self,
  value,
  ctx,
  now,
) {
  let sql =
    #|DELETE FROM passkey_challenges WHERE value=$1 AND nonce=$2 AND rp_id=$3 AND origin=$4
    #|AND user_id IS NOT DISTINCT FROM $5::text AND expires_at>$6 RETURNING value
  self.db.query_opt(sql, params=[
    value,
    ctx.browser_nonce,
    ctx.rp_id,
    ctx.origin,
    ctx.user_id,
    now,
  ])
  is Some(_)
}

///|
fn passwordless(
  db : @database.DB,
  auth : @auth.Auth,
  session_auth : @auth.SessionAuth[Account],
  origin : String,
  team : String,
  sender : (async (String, String) -> Unit)?,
  handle_key : String,
) -> @moonback.Module raise {
  let challenges = Challenges::{ db, }
  guard origin.has_prefix("https://") else {
    fail("DS_PUBLIC_ORIGIN requires HTTPS")
  }
  let passkeys = @auth.PasskeyFlow(
    credentials=auth.store,
    session_auth~,
    challenges~,
    origin~,
    rp_id=origin[8:].split(":").collect()[0].to_owned(),
    rp_name=team,
    user_handle_key=@utf8.encode(handle_key),
    user_name=u => u.email,
  )
  let access = @env.get_env_var("DS_SIGNUP_EMAILS")
    .unwrap_or("")
    .to_lower()
    .split(",")
    .map(s => s.trim().to_owned())
    .collect()
  @moonback.Module(ctx => {
    ctx.use_(passkeys.routes(url_prefix="/api/passkeys"))
    if sender is Some(send_link) {
      let flow = @auth.MagicLinkFlow(
        auth~,
        session_auth~,
        token_store=challenges,
        public_origin=origin,
        send_link~,
        allow_request=(_, email) => {
          guard access.contains(email) else { return false }
          let row = db.query_one(
            "SELECT count(*)<3 FROM login_links WHERE email=$1 AND created_at>now()-interval '5 minutes'",
            params=[email],
          )
          row.get(0)
        },
        create_user=email => {
          guard access.contains(email) else { return None }
          let sql =
            #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES(gen_random_uuid()::text,split_part($1::text,'@',1),$1,true)
            #|ON CONFLICT(email) DO NOTHING RETURNING id
          db
          .query_opt(sql, params=[email])
          .map(r => Account::{ id: r.get(0), email, })
        },
      )
      ctx.use_(flow.routes(url_prefix="/api/email"))
    }
    ctx.post("/api/activate", (req, res) => {
      guard body(req) is { "token": String(token), .. } && token.length() == 64 else {
        return res.send_void(status=400)
      }
      let sql =
        #|DELETE FROM account_activations WHERE digest=sha256(convert_to($1::text,'UTF8')) AND expires_at>now() RETURNING user_id
      guard db.query_opt(sql, params=[token]) is Some(row) &&
        session_auth.login_by_id(req, row.get(0)) else {
        return res.send_json(
          { "error": "Invalid or expired activation link" },
          status=401,
        )
      }
      res.send_json({ "ok": true })
    })
  })
}

///|
fn email_sender() -> (async (String, String) -> Unit)? {
  guard @env.get_env_var("DS_MAIL_ACCOUNT") is Some(account) &&
    @env.get_env_var("DS_MAIL_TOKEN") is Some(key) &&
    !key.is_empty() &&
    @env.get_env_var("DS_MAIL_FROM") is Some(from) else {
    return None
  }
  Some(async fn(email, url) {
    let allowed = @env.get_env_var("DS_SIGNUP_EMAILS")
      .unwrap_or("")
      .to_lower()
      .split(",")
      .any(s => s.trim().to_owned() == email)
    if !allowed {
      return
    }
    let link = url.replace(old="?token=", new="#token=")
    let data : Json = {
      "from": from,
      "to": email,
      "subject": "Sign in to dstag",
      "text": "Open this link in the browser where you requested it:\n" +
      link +
      "\nIf you did not request this email, ignore it.",
    }
    let (res, _) = @http.post(
      "https://api.cloudflare.com/client/v4/accounts/\{account}/email/sending/send",
      data.stringify(),
      headers={
        "authorization": "Bearer " + key,
        "content-type": "application/json",
      },
    )
    guard res.code >= 200 && res.code < 300 else {
      fail("Email delivery failed")
    }
  })
}
