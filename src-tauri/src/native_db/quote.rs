use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum HistoryAnchor {
    Local {
        seq: i64,
    },
    Origin {
        namespace_id: i64,
        origin_seq: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        local_seq: Option<i64>,
    },
}

impl HistoryAnchor {
    fn coordinate(&self) -> Result<(i64, i64), String> {
        // A localSeq hint never changes the identity of an origin lookup.
        match *self {
            Self::Local { seq } if seq > 0 => Ok((0, seq)),
            Self::Origin {
                namespace_id,
                origin_seq,
                ..
            } if namespace_id >= 0 && origin_seq > 0 => Ok((namespace_id, origin_seq)),
            _ => Err("invalid quote coordinate".into()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Outcome {
    Missing { target: HistoryAnchor },
    Syncing { target: HistoryAnchor },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct QuoteEvidence {
    pub(crate) thread_id: i64,
    outcome: Outcome,
}

impl QuoteEvidence {
    pub(crate) fn missing_local(thread_id: i64, seq: i64) -> Self {
        Self {
            thread_id,
            outcome: Outcome::Missing {
                target: HistoryAnchor::Local { seq },
            },
        }
    }
}

// One snapshot. A visibility denial hides a stale body for quote reads only;
// syncing never hides a live body or downgrades a terminal result.
pub(crate) fn read_quote_target(
    conn: &Connection,
    thread: i64,
    anchor: &HistoryAnchor,
) -> Result<Option<Value>, String> {
    if thread <= 0 {
        return Err("invalid quote thread".into());
    }
    let (ns, seq) = anchor.coordinate()?;
    let result = conn.query_row(
        "SELECT 1 AS slot, payload_json, CASE WHEN json_extract(payload_json,'$.isDeleted')=1 THEN 0 ELSE 2 END AS priority
         FROM messages WHERE thread_id=?1 AND ?2=0 AND seq=?3
         UNION ALL SELECT 1, payload_json, 2 FROM messages WHERE thread_id=?1 AND ?2>0
           AND json_extract(payload_json,'$.publisherNamespaceId')=?2 AND json_extract(payload_json,'$.originSeq')=?3
         UNION ALL SELECT 0, outcome_json, CASE WHEN json_extract(outcome_json,'$.kind')='syncing' THEN 3 ELSE 1 END
         FROM quote_evidence WHERE thread_id=?1 AND namespace_id=?2 AND seq=?3
         ORDER BY priority LIMIT 1",
        params![thread, ns, seq], |r| Ok((r.get::<_,bool>(0)?, r.get::<_,String>(1)?)),
    ).optional().map_err(|e| format!("read quote target: {e}"))?;
    let Some((slot, raw)) = result else {
        return Ok(None);
    };
    let value = super::parse_json(raw)?;
    Ok(Some(
        if value["kind"] == "tomb" || value["isDeleted"] == true || value["contentType"] == "TOMB" {
            json!({"kind":"missing", "target":anchor})
        } else if slot {
            json!({"kind":"message", "message":value})
        } else {
            value
        },
    ))
}

pub(super) fn store_outcome(
    tx: &Transaction<'_>,
    evidence: QuoteEvidence,
) -> Result<Value, String> {
    let thread = evidence.thread_id;
    let anchor = match &evidence.outcome {
        Outcome::Syncing {
            target: HistoryAnchor::Local { .. },
        } => return Err("syncing requires an origin".into()),
        Outcome::Syncing { target } | Outcome::Missing { target } => target,
    };
    let (ns, seq) = anchor.coordinate()?;
    if let Some(current) = read_quote_target(tx, thread, anchor)? {
        if current["kind"] == "missing" || matches!(evidence.outcome, Outcome::Syncing { .. }) {
            return Ok(current);
        }
    }
    let outcome = serde_json::to_value(&evidence.outcome).map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT OR REPLACE INTO quote_evidence VALUES(?1,?2,?3,?4)",
        params![thread, ns, seq, outcome.to_string()],
    )
    .map_err(|e| format!("store quote outcome: {e}"))?;
    Ok(outcome)
}

// A deletion destroys the body's by-origin index entry. Keep only its coordinate.
pub(super) fn remember_deletion(
    tx: &Transaction<'_>,
    thread: i64,
    seq: i64,
) -> Result<(), String> {
    tx.execute("INSERT OR REPLACE INTO quote_evidence
        SELECT thread_id, json_extract(payload_json,'$.publisherNamespaceId'),
               json_extract(payload_json,'$.originSeq'), json_object('kind','tomb')
        FROM messages WHERE thread_id=?1 AND seq=?2
          AND json_extract(payload_json,'$.publisherNamespaceId')>0 AND json_extract(payload_json,'$.originSeq')>0",
        params![thread, seq]).map_err(|e| format!("remember deleted quote alias: {e}"))?;
    Ok(())
}

// Reconcile against actual slots, not attempted writes: coverage may suppress a
// body without a tomb and an existing live body may differ from the incoming one.
pub(super) fn reconcile(
    tx: &Transaction<'_>,
    thread: i64,
    incoming: &[Value],
) -> Result<(), String> {
    let mut clear = tx.prepare_cached("DELETE FROM quote_evidence WHERE thread_id=?1 AND namespace_id=?2 AND seq=?3")
        .map_err(|e| e.to_string())?;
    let mut tomb = tx
        .prepare_cached(
            "INSERT OR REPLACE INTO quote_evidence VALUES(?1,?2,?3,json_object('kind','tomb'))",
        )
        .map_err(|e| e.to_string())?;
    let mut slots = tx.prepare_cached("SELECT seq, json_extract(payload_json,'$.isDeleted') IS 1,
               json_extract(payload_json,'$.publisherNamespaceId'), json_extract(payload_json,'$.originSeq'), requested.key
         FROM json_each(?1) AS requested JOIN messages ON messages.seq=json_extract(requested.value,'$.seq')
         WHERE thread_id=?2").map_err(|e| e.to_string())?;
    let input = serde_json::to_string(incoming).map_err(|e| e.to_string())?;
    let rows = slots
        .query_map(params![input, thread], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, usize>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (seq, deleted, ns, origin, index) = row.map_err(|e| e.to_string())?;
        clear
            .execute(params![thread, 0, seq])
            .map_err(|e| e.to_string())?;
        let alias = if deleted {
            let message = &incoming[index];
            message["publisherNamespaceId"]
                .as_i64()
                .zip(message["originSeq"].as_i64())
        } else {
            ns.zip(origin)
        };
        if let Some((ns, origin)) = alias.filter(|(n, s)| *n > 0 && *s > 0) {
            let statement = if deleted { &mut tomb } else { &mut clear };
            statement
                .execute(params![thread, ns, origin])
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
