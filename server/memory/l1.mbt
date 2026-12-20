///|
priv struct Access {
  weight : Int32
  keywords : Array[String]
  snippet : String?
}

///|
/// Collects the strongest access to each log during one Router Eval.
pub struct Accesses {
  priv records : Map[Int64, Access]
}

///|
/// Starts an empty batch for a single attempt.
pub fn Accesses::new() -> Accesses {
  { records: {}, }
}

///|
fn Accesses::hit(
  self : Accesses,
  id : Int64,
  query : String,
  snippet : String,
) -> Unit {
  let old = self.records.get(id)
  let keyword = take_chars(query, 64)
  let words = [keyword]
  if old is Some(previous) {
    for word in previous.keywords {
      if word != keyword && words.length() < 3 {
        words.push(word)
      }
    }
  }
  self.records[id] = {
    weight: old.map(a => a.weight).unwrap_or(1),
    keywords: words,
    snippet: if snippet.is_empty() {
      old.map(a => a.snippet).unwrap_or(None)
    } else {
      Some(take_chars(snippet, 64))
    },
  }
}

///|
fn Accesses::read(self : Accesses, id : Int64) -> Unit {
  let old = self.records
    .get(id)
    .unwrap_or({ weight: 1, keywords: [], snippet: None, })
  self.records[id] = { ..old, weight: 4, }
}

///|
/// Advances the Channel clock and merges this Eval's contributions inside its completion transaction.
pub async fn Accesses::commit(
  self : Accesses,
  tx : @database.Transaction,
  channel : Int64,
) -> Unit {
  let clock =
    #|INSERT INTO memory_eval_clocks(channel_id, completed) VALUES($1,1)
    #|ON CONFLICT(channel_id) DO UPDATE SET completed=memory_eval_clocks.completed+1 RETURNING completed
  let seq : Int64 = tx.query_one(clock, params=[channel]).get(0)
  if self.records.is_empty() {
    return
  }
  let batch : Array[Json] = []
  for id, access in self.records {
    batch.push({
      "id": id.to_string(),
      "weight": access.weight,
      "keywords": Json::array(access.keywords.map(v => Json(v))),
      "snippet": match access.snippet {
        Some(v) => Json(v)
        None => Json::null()
      },
    })
  }
  let sql =
    #|INSERT INTO memory_l1_entries AS e(channel_id,log_id,score,last_eval_seq,keywords,snippet)
    #|SELECT $1,l.id,a.weight,$2,a.keywords,a.snippet
    #|FROM jsonb_to_recordset($3::text::jsonb) AS a(id bigint,weight int,keywords text[],snippet text)
    #|JOIN memory_raw_logs l ON l.id=a.id AND l.channel_id=$1
    #|ON CONFLICT(channel_id,log_id) DO UPDATE SET
    #| score=e.score*exp(-least(700::float8,(excluded.last_eval_seq-e.last_eval_seq)*(ln(2::float8)/10)))+excluded.score,
    #| last_eval_seq=excluded.last_eval_seq,
    #| keywords=(excluded.keywords || ARRAY(SELECT word FROM unnest(e.keywords) word WHERE word <> ALL(excluded.keywords)))[1:3],
    #| snippet=coalesce(excluded.snippet,e.snippet)
  ignore(tx.execute(sql, params=[channel, seq, Json::array(batch).stringify()]))
}

///|
/// Returns the highest-ranked historical references for a Channel, bounded by the supplied text budget.
pub async fn recent(
  db : @database.DB,
  channel : Int64,
  budget : Int32,
  estimate : (String) -> Int32,
) -> String {
  let sql =
    #|WITH ranked AS MATERIALIZED (
    #| SELECT log_id,keywords,snippet,last_eval_seq,ln(score)+last_eval_seq*(ln(2::float8)/10) AS rank
    #| FROM memory_l1_entries WHERE channel_id=$1 ORDER BY rank DESC,last_eval_seq DESC,log_id LIMIT 128
    #|)
    #|SELECT l.id,l.role,array_to_string(r.keywords,', '),CASE WHEN l.role='toolResult' THEN coalesce(r.snippet,'') ELSE left(l.content,128) END
    #|FROM ranked r JOIN memory_raw_logs l ON l.id=r.log_id AND l.channel_id=$1
    #|ORDER BY rank DESC,last_eval_seq DESC,log_id
  let lines : Array[String] = []
  let mut left = budget
  for row in db.query_all(sql, params=[channel]) {
    let id : Int64 = row.get(0)
    let role : String = row.get(1)
    let keywords : String = row.get(2)
    let text : String = row.get(3)
    let data : Json = {
      "id": id.to_string(),
      "role": role,
      "keywords": keywords,
      "preview": text,
    }
    let line = data
      .stringify()
      .replace_all(old="<", new="\\u003c")
      .replace_all(old=">", new="\\u003e")
    left -= estimate(line) + 1
    if left < 0 {
      break
    }
    lines.push(line)
  }
  lines.join("\n")
}
