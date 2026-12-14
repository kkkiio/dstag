///|
#borrow(key, data, output)
extern "C" fn sign(key : Bytes, data : Bytes, output : Bytes) -> Int32 = "dstag_github_sign"

///|
fn segment(value : Json) -> String {
  @base64.encode(@utf8.encode(value.stringify()), url_safe=true, padding=false)
}

///|
fn jwt(id : String, pem : Bytes, now : Int64) -> String raise {
  let header = segment({ "alg": "RS256", "typ": "JWT" })
  let claims = segment({
    "iss": id,
    "iat": (now - 60).to_double(),
    "exp": (now + 540).to_double(),
  })
  let message = header + "." + claims
  let buf = Bytes::make(1024, 0)
  let n = sign(pem, @utf8.encode(message), buf)
  guard n > 0 else { fail("GitHub App RSA signing failed") }
  message + "." + @base64.encode(buf[:n], url_safe=true, padding=false)
}

///|
#derive(FromJson)
pub struct App {
  app_id : String
  private_key_file : String
  installations : Map[String, Installation]
}

///|
#derive(FromJson)
pub struct Installation {
  id : String
  owner : String
}

///|
#derive(FromJson, ToJson)
pub struct Grant {
  installation : String
  repositories : Array[String]
  permissions : Map[String, String]
}

///|
pub struct Access {
  priv app : App
  priv install : Installation
  priv grant : Grant
  priv lock : @semaphore.Semaphore
  priv mut cached : (String, Int64)?
}

///|
fn valid_name(value : String) -> Bool {
  !value.is_empty() &&
  value != "." &&
  value != ".." &&
  value
  .iter()
  .all(c => {
    match c {
      'a'..<='z' | 'A'..<='Z' | '0'..<='9' | '-' | '_' | '.' => true
      _ => false
    }
  })
}

///|
pub fn Access::new(app : App, grant : Grant) -> Access raise {
  guard app.installations.get(grant.installation) is Some(install) &&
    !grant.repositories.is_empty() &&
    grant.repositories.iter().all(valid_name) &&
    valid_name(install.owner) &&
    !install.id.is_empty() &&
    install.id.iter().all(c => c >= '0' && c <= '9') else {
    fail("Invalid GitHub installation or repository")
  }
  guard !grant.permissions.is_empty() else {
    fail("Missing GitHub permissions")
  }
  for name, level in grant.permissions {
    guard name is ("contents" | "actions" | "pull_requests") &&
      (level == "read" || (level == "write" && name != "actions")) else {
      fail("Invalid GitHub permission")
    }
  }
  { app, install, grant, lock: @semaphore.Semaphore(1), cached: None, }
}

///|
pub fn Access::snapshot(self : Access) -> Json {
  {
    "app": self.app.app_id,
    "owner": self.install.owner,
    "id": self.install.id,
    "grant": @json.ToJson::to_json(self.grant),
  }
}

///|
fn seconds() -> Int64 {
  (@env.now() / 1000).reinterpret_as_int64()
}

///|
async fn Access::issue(self : Access) -> String {
  let pem = @fs.read_file(self.app.private_key_file).binary()
  let client = @client.GitHubClient::new(jwt(self.app.app_id, pem, seconds()))
  defer client.close()
  let result = @async.with_timeout(20000, async fn() {
    client.post_json(
      "/app/installations/" + self.install.id + "/access_tokens",
      {
        "repositories": @json.ToJson::to_json(self.grant.repositories),
        "permissions": @json.ToJson::to_json(self.grant.permissions),
      },
    )
  })
  guard result is { "token": String(token), .. } &&
    !token.is_empty() &&
    !token.contains("\n") else {
    fail("Invalid GitHub token response")
  }
  token
}

///|
pub async fn Access::token(self : Access) -> String {
  self.cached_token(async fn() { self.issue() })
}

///|
async fn Access::cached_token(
  self : Access,
  issue : async () -> String,
) -> String {
  self.lock.acquire()
  defer self.lock.release()
  let now = seconds()
  if self.cached is Some((token, until)) && now < until {
    return token
  }
  let token = issue()
  self.cached = Some((token, now + 3300))
  token
}
