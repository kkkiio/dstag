///|
/// Maximum number of image attachments allowed on one message.
pub let max_attachments : Int32 = 4

///|
/// Maximum image attachment size in bytes.
pub let max_size : Int64 = 10_485_760

///|
/// Allowed image attachment MIME types.
pub let allowed_types : Array[String] = [
  "image/png", "image/jpeg", "image/webp", "image/gif",
]

///|
/// Stored metadata for one chat image attachment.
/// Includes the owning Channel, optional bound message, uploader, storage key, display name, MIME type, and byte size.
pub(all) struct Attachment {
  id : String
  channel_id : Int64
  message_id : Int64?
  uploader_id : String
  file_key : String
  name : String
  content_type : String
  size : Int64
}

///|
/// Presigned upload ticket returned when creating a pending attachment.
/// `upload_url` is site-relative, `http_method` is sent to that URL, and `expires_at` is a Unix millisecond timestamp.
pub(all) struct PendingUpload {
  id : String
  upload_url : String
  http_method : String
  headers : Map[String, String]
  expires_at : Int64
}

///|
/// Attachment image bytes loaded for model input.
/// `base64` contains standard padded base64 of the stored image bytes.
pub(all) struct ImageData {
  id : String
  message_id : Int64
  name : String
  content_type : String
  size : Int64
  base64 : String
}

///|
/// Checks that a display name is non-empty after trimming and at most 255 characters.
/// Returns false for blank or oversized names; callers should store the trimmed value.
pub fn valid_name(name : String) -> Bool {
  let name = name.trim()
  !name.is_empty() && name.length() <= 255
}

///|
/// Checks that a MIME type is exactly image/png, image/jpeg, image/webp, or image/gif.
/// Returns false for SVG, text, parameters, and every other type.
pub fn valid_type(content_type : String) -> Bool {
  allowed_types.contains(content_type)
}

///|
/// Checks that an image size is positive and at most 10 MiB.
/// Returns false for zero, negative, or oversized values.
pub fn valid_size(size : Int64) -> Bool {
  size > 0 && size <= max_size
}

///|
/// Creates a pending attachment row and returns its presigned upload ticket.
/// The caller authorizes Channel write access before calling this in the same transaction.
/// Raises InvalidRequest for invalid names, unsupported MIME types, sizes outside (0, 10 MiB], or signing failures.
pub async fn create_upload(
  db : &@database.GenericClient,
  files : &@files.FileStore,
  channel : Int64,
  uploader : String,
  name : String,
  content_type : String,
  size : Int64,
) -> PendingUpload {
  let name = name.trim().to_owned()
  guard valid_name(name) && valid_type(content_type) && valid_size(size) else {
    raise @channels.InvalidRequest
  }
  let id : String = db.query_one("SELECT gen_random_uuid()::text").get(0)
  let file_key = "attachments/\{id}"
  let presigned = files.presign_put(key=file_key, content_type~, max_size=size) catch {
    _ => raise @channels.InvalidRequest
  }
  let sql =
    #|INSERT INTO dschat_attachments(id,channel_id,uploader_id,file_key,name,content_type,size)
    #|VALUES($1,$2,$3,$4,$5,$6,$7)
  ignore(
    db.execute(sql, params=[
      id, channel, uploader, file_key, name, content_type, size,
    ]),
  )
  {
    id,
    upload_url: presigned.url,
    http_method: "PUT",
    headers: presigned.headers,
    expires_at: presigned.expires_at,
  }
}

///|
/// Deletes an uploader's pending attachment row and removes its stored file.
/// Removes the file catalog entry after the row is deleted; blob bytes follow store garbage-collection rules.
/// Raises NotFound when the attachment is missing, belongs to another uploader, or is already bound to a message.
pub async fn delete_pending(
  db : &@database.GenericClient,
  files : &@files.FileStore,
  channel : Int64,
  uploader : String,
  id : String,
) -> Unit {
  let sql =
    #|DELETE FROM dschat_attachments WHERE id=$1 AND channel_id=$2
    #|AND uploader_id=$3 AND message_id IS NULL RETURNING file_key
  guard db.query_opt(sql, params=[id, channel, uploader]) is Some(row) else {
    raise @channels.NotFound
  }
  let key : String = row.get(0)
  files.delete(key~)
}

///|
/// Binds pending attachments to a message inside the caller's transaction.
/// Updates each row's message_id after checking Channel, uploader, unbound status, and store existence.
/// Raises InvalidRequest for duplicate IDs, more than four IDs, unknown IDs, foreign rows, already-bound rows, or missing files.
pub async fn bind_attachments(
  tx : @database.Transaction,
  channel : Int64,
  uploader : String,
  message : Int64,
  ids : Array[String],
  files~ : &@files.FileStore? = None,
) -> Unit {
  guard ids.length() <= max_attachments else { raise @channels.InvalidRequest }
  let seen : Map[String, Unit] = Map([])
  for id in ids {
    guard !id.is_empty() && !seen.contains(id) else {
      raise @channels.InvalidRequest
    }
    seen[id] = ()
  }
  for id in ids {
    let sql =
      #|SELECT channel_id,uploader_id,message_id,file_key FROM dschat_attachments
      #|WHERE id=$1 FOR UPDATE
    guard tx.query_opt(sql, params=[id]) is Some(row) else {
      raise @channels.InvalidRequest
    }
    let owner_channel : Int64 = row.get(0)
    let owner : String = row.get(1)
    let bound : Int64? = row.get(2)
    let key : String = row.get(3)
    guard owner_channel == channel && owner == uploader && bound is None else {
      raise @channels.InvalidRequest
    }
    match files {
      Some(store) => {
        guard store.exists(key~) else { raise @channels.InvalidRequest }
      }
      None => {
        guard tx.query_opt("SELECT 1 FROM file_objects WHERE key=$1", params=[
            key,
          ])
          is Some(_) else {
          raise @channels.InvalidRequest
        }
      }
    }
    ignore(
      tx.execute("UPDATE dschat_attachments SET message_id=$1 WHERE id=$2", params=[
        message, id,
      ]),
    )
  }
}

///|
/// Returns one message-bound attachment in a Channel for download.
/// Raises NotFound when the attachment does not exist, belongs to another Channel, or is not bound to a live message.
pub async fn attached(
  db : &@database.GenericClient,
  channel : Int64,
  id : String,
) -> Attachment {
  let sql =
    #|SELECT a.id,a.channel_id,a.message_id,a.uploader_id,a.file_key,a.name,a.content_type,a.size
    #|FROM dschat_attachments a
    #|JOIN dschat_messages m ON m.id=a.message_id AND m.channel_id=a.channel_id
    #|WHERE a.channel_id=$1 AND a.id=$2 AND a.message_id IS NOT NULL AND m.deleted_at IS NULL
  guard db.query_opt(sql, params=[channel, id]) is Some(row) else {
    raise @channels.NotFound
  }
  decode(row)
}

///|
/// Decodes one attachment row selected in Attachment column order.
fn decode(row : @database.Row) -> Attachment raise {
  {
    id: row.get(0),
    channel_id: row.get(1),
    message_id: row.get(2),
    uploader_id: row.get(3),
    file_key: row.get(4),
    name: row.get(5),
    content_type: row.get(6),
    size: row.get(7),
  }
}

///|
/// Lists one message's attachments ordered by creation time and ID.
/// Returns an empty array when the message has no attachments.
pub async fn list_for_message(
  db : &@database.GenericClient,
  message : Int64,
) -> Array[Attachment] {
  let sql =
    #|SELECT id,channel_id,message_id,uploader_id,file_key,name,content_type,size
    #|FROM dschat_attachments WHERE message_id=$1 ORDER BY created_at,id
  db.query_all(sql, params=[message]).map(row => decode(row))
}

///|
/// Lists attachments for several messages ordered by message, creation time, and ID.
/// Returns an empty array for an empty message list.
pub async fn list_for_messages(
  db : &@database.GenericClient,
  messages : Array[Int64],
) -> Array[Attachment] {
  let ids = Json::array(messages.map(id => Json::string(id.to_string()))).stringify()
  let sql =
    #|SELECT id,channel_id,message_id,uploader_id,file_key,name,content_type,size
    #|FROM dschat_attachments
    #|WHERE message_id IN (SELECT jsonb_array_elements_text($1::text::jsonb)::bigint)
    #|ORDER BY message_id,created_at,id
  db.query_all(sql, params=[ids]).map(row => decode(row))
}

///|
/// Loads base64 image bytes for attachments bound to the given messages.
/// Attachments are returned in message and creation order; missing store objects raise the store error.
pub async fn load_base64(
  db : &@database.GenericClient,
  files : &@files.FileStore,
  messages : Array[Int64],
) -> Array[ImageData] {
  let attachments = list_for_messages(db, messages)
  let images : Array[ImageData] = []
  for attachment in attachments {
    guard attachment.message_id is Some(message_id) else { continue }
    let data = files.get(key=attachment.file_key)
    images.push({
      id: attachment.id,
      message_id,
      name: attachment.name,
      content_type: attachment.content_type,
      size: attachment.size,
      base64: @base64.encode(data.binary()),
    })
  }
  images
}
