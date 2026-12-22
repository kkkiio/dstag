///|
/// Lists work in a caller-authorized Channel, newest first, before an optional exclusive ID.
pub async fn list(
  db : &@database.GenericClient,
  channel : Int64,
  before~ : Int64? = None,
) -> Array[Json] {
  let sql =
    #|SELECT json_build_object('id',t.id::text,'title',t.title,'status',t.status,
    #| 'outcome',t.outcome,'updated',greatest(t.updated_at,a.idle_at,a.started_at,a.created_at),
    #| 'state',a.state,'report',CASE WHEN a.delivery_error IS NOT NULL THEN 'failed' WHEN a.idle_at IS NOT NULL THEN 'ready' END,'worker',s.alias,'source',src.name)
    #|FROM tickets t JOIN threads th ON th.id=t.origin_thread_id
    #|JOIN sources src ON src.id=th.source_id AND src.channel_id=t.channel_id
    #|LEFT JOIN LATERAL (SELECT * FROM assignments WHERE ticket_id=t.id ORDER BY id DESC LIMIT 1) a ON true
    #|LEFT JOIN agent_sessions s ON s.id=a.agent_session_id AND s.channel_id=t.channel_id
    #|WHERE t.channel_id=$1 AND ($2::bigint IS NULL OR t.id<$2)
    #|ORDER BY t.id DESC LIMIT 50
  db.query_all(sql, params=[channel, before]).map(row => row.get(0))
}

///|
/// Returns a mandate and attempt history, or NotFound outside the caller-authorized Channel.
pub async fn detail(
  db : &@database.GenericClient,
  channel : Int64,
  id : Int64,
) -> Json {
  let sql =
    #|SELECT json_build_object('id',t.id::text,'title',t.title,'scope',m.scope,
    #| 'created',t.created_at,'ended',t.ended_at,'reason',t.end_reason,
    #| 'strength',m.strength,'outcome',t.outcome,'source',src.name,
    #| 'subscriptions',COALESCE((SELECT json_agg(json_build_object(
    #|   'thread',sub.thread_id::text,'kind',sub.kind,'dropped',sub.dropped_at IS NOT NULL
    #| ) ORDER BY sub.kind,sub.thread_id) FROM thread_subscriptions sub WHERE sub.ticket_id=t.id),'[]'::json),
    #| 'inputs',COALESCE((SELECT json_agg(json_build_object(
    #|   'id',i.id::text,'kind',i.kind,'context',i.is_context,'human',i.is_human,
    #|   'state',CASE WHEN i.failed_at IS NOT NULL THEN 'failed' WHEN i.acted_at IS NOT NULL THEN 'acted' WHEN i.read_at IS NOT NULL THEN 'read' WHEN i.claimed_at IS NOT NULL THEN 'claimed' ELSE 'queued' END,
    #|   'trigger',i.trigger_id::text,'owned',COALESCE(d.owned AND d.released_at IS NULL,false),
    #|   'handed_back',d.handed_back_at IS NOT NULL,'outcome',i.outcome
    #| ) ORDER BY i.id DESC) FROM inputs i
    #| LEFT JOIN trigger_dispositions d ON d.input_id=i.id AND d.ticket_id=i.ticket_id
    #| WHERE i.ticket_id=t.id),'[]'::json),
    #| 'assignments',COALESCE((SELECT json_agg(json_build_object(
    #|   'id',a.id::text,'worker',s.alias,'state',a.state,'report',CASE WHEN a.delivery_error IS NOT NULL THEN 'failed' WHEN a.idle_at IS NOT NULL THEN 'ready' END,
    #|   'summary',(SELECT content_snapshot FROM triggers WHERE assignment_id=a.id AND kind='worker_response' ORDER BY id DESC LIMIT 1),'created',a.created_at,'started',a.started_at,'ended',a.ended_at
    #| ) ORDER BY a.id DESC) FROM assignments a
    #| LEFT JOIN agent_sessions s ON s.id=a.agent_session_id AND s.channel_id=t.channel_id
    #| WHERE a.ticket_id=t.id),'[]'::json))
    #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
    #|JOIN threads th ON th.id=t.origin_thread_id
    #|JOIN sources src ON src.id=th.source_id AND src.channel_id=t.channel_id
    #|WHERE t.channel_id=$1 AND t.id=$2
  guard db.query_opt(sql, params=[channel, id]) is Some(row) else {
    raise @channels.NotFound
  }
  row.get(0)
}
