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
  priv source : TokenSource
}

///|
pub struct TokenSource {
  priv app : App
  priv install : Installation
  priv body : Json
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
  let body : Json = {
    "repositories": @json.ToJson::to_json(grant.repositories),
    "permissions": @json.ToJson::to_json(grant.permissions),
  }
  {
    app,
    install,
    grant,
    source: { app, install, body, lock: @semaphore.Semaphore(1), cached: None, },
  }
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
async fn TokenSource::issue(self : TokenSource) -> String {
  let pem = @fs.read_file(self.app.private_key_file).binary()
  let client = @client.GitHubClient::new(jwt(self.app.app_id, pem, seconds()))
  defer client.close()
  let result = @async.with_timeout(20000, async fn() {
    client.post_json(
      "/app/installations/" + self.install.id + "/access_tokens",
      self.body,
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
  self.source.token()
}

///|
/// Gets an installation token, sharing refreshes only within this exact grant.
pub async fn TokenSource::token(self : TokenSource) -> String {
  self.cached_token(async fn() { self.issue() })
}

///|
async fn TokenSource::cached_token(
  self : TokenSource,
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

///|
/// Creates an installation credential scoped to the selected repository IDs.
/// None follows all current and future repositories granted to this installation.
pub fn App::credential(
  self : App,
  installation : String,
  repositories : Array[String]?,
) -> TokenSource raise {
  guard self.installations.get(installation) is Some(install) &&
    !install.id.is_empty() &&
    install.id.iter().all(c => c >= '0' && c <= '9') else {
    fail("Invalid installation")
  }
  let body : Json = match repositories {
    None => {}
    Some(ids) => {
      guard !ids.is_empty() && ids.length() <= 500 else {
        fail("Invalid repository count")
      }
      let numbers : Array[Json] = []
      for id in ids {
        let n = @string.parse_int64(id)
        guard n > 0 && n <= 9007199254740991L && n.to_string() == id else {
          fail("Invalid repository ID")
        }
        numbers.push(Json(n.to_double()))
      }
      { "repository_ids": numbers }
    }
  }
  { app: self, install, body, lock: @semaphore.Semaphore(1), cached: None, }
}

///|
/// Lists repository identities available to the installation without exposing its token.
pub async fn App::repositories(
  self : App,
  installation : String,
) -> Array[Json] {
  let client = @client.GitHubClient::new(
    self.credential(installation, None).token(),
  )
  defer client.close()
  let repos : Array[Json] = []
  for page = 1; ; page = page + 1 {
    guard client.get_json(
        "/installation/repositories?per_page=100&page=\{page}",
      )
      is { "repositories": Array(items), .. } else {
      fail("Invalid repository list")
    }
    for item in items {
      if item is { "id": Number(id, ..), "full_name": String(name), .. } {
        repos.push({ "id": id.to_int64().to_string(), "name": name })
      }
    }
    if items.length() < 100 {
      break
    }
  }
  repos
}
