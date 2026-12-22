//! Databases, as sources (a query read every so often: its rows go into variables and lists) and as
//! places rules write to (an INSERT or UPDATE when something happens). SQLite (a file on this computer,
//! or a data file in the exhibit), PostgreSQL and MySQL / MariaDB, whose connections are kept on this
//! computer. Values always go in as parameters — `?` (SQLite, MySQL), `?1` (SQLite) or `$1`
//! (PostgreSQL) — never pasted into the SQL.

use super::{connections, number_or_text};
use crate::core::CoreRef;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};
use std::time::Duration;

/// Rows a query gives at most.
pub const MAX_ROWS: usize = 10_000;

/// A database to talk to: a named connection, or a SQLite file of the exhibit.
pub fn target(core: &CoreRef, x: &Value) -> Result<Value> {
    if !s(x, "db").is_empty() {
        let db = connections(core).get("databases").and_then(|d| d.get(s(x, "db"))).cloned().filter(Value::is_object);
        return db.ok_or_else(|| anyhow!("no database “{}”: add it in Data → Connections", s(x, "db")));
    }
    let id = s(x, "asset");
    if id.is_empty() {
        bail!("choose the database");
    }
    let ex = core.exhibit.read();
    let l = ex.as_ref().ok_or_else(|| anyhow!("no exhibit"))?;
    let asset = l.doc.get("assets").and_then(|a| a.get(id)).cloned().ok_or_else(|| anyhow!("the database file is not in the exhibit"))?;
    let path = util::safe_join(&l.dir, s(&asset, "path")).ok_or_else(|| anyhow!("bad file path"))?;
    Ok(json!({ "engine": "sqlite", "path": path.to_string_lossy() }))
}

/// Runs SQL: `{ columns, rows, changed }`. `write`: a statement that may change the database.
pub async fn run(db: &Value, sql: &str, params: Vec<Value>, write: bool) -> Result<Value> {
    let sql = sql.trim().trim_end_matches(';').trim().to_string();
    if sql.is_empty() {
        bail!("write the SQL");
    }
    match s(db, "engine") {
        "sqlite" | "" => {
            let path = s(db, "path").to_string();
            if path.is_empty() {
                bail!("give the SQLite file");
            }
            tokio::task::spawn_blocking(move || sqlite(&path, &sql, &params, write)).await?
        }
        "postgres" => tokio::time::timeout(Duration::from_secs(30), postgres(db, &sql, &params, write)).await.map_err(|_| anyhow!("the database took too long"))?,
        "mysql" => tokio::time::timeout(Duration::from_secs(30), mysql(db, &sql, &params)).await.map_err(|_| anyhow!("the database took too long"))?,
        other => bail!("unknown database kind {other}"),
    }
}

fn result(columns: Vec<String>, rows: Vec<Value>, changed: u64) -> Value {
    json!({ "columns": columns, "rows": rows, "changed": changed })
}

// ---------------------------------------------------------------- SQLite

fn sqlite_value(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as V;
    match v {
        Value::Null => V::Null,
        Value::Bool(b) => V::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(V::Integer).unwrap_or_else(|| V::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(t) => V::Text(t.clone()),
        other => V::Text(other.to_string()),
    }
}

fn sqlite(path: &str, sql: &str, params: &[Value], write: bool) -> Result<Value> {
    use rusqlite::{types::ValueRef, OpenFlags};
    let flags = if write { OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE } else { OpenFlags::SQLITE_OPEN_READ_ONLY };
    let conn = rusqlite::Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| anyhow!("{path}: {e}"))?;
    conn.busy_timeout(Duration::from_secs(3))?;
    let mut stmt = conn.prepare(sql)?;
    let want = stmt.parameter_count();
    if want != params.len() {
        bail!("the SQL takes {want} value{} and {} {} given", if want == 1 { "" } else { "s" }, params.len(), if params.len() == 1 { "is" } else { "are" });
    }
    let values: Vec<rusqlite::types::Value> = params.iter().map(sqlite_value).collect();
    let columns: Vec<String> = stmt.column_names().iter().map(|c| c.to_string()).collect();
    if columns.is_empty() {
        let changed = stmt.execute(rusqlite::params_from_iter(values))?;
        return Ok(result(columns, vec![], changed as u64));
    }
    let mut rows = stmt.query(rusqlite::params_from_iter(values))?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        if out.len() >= MAX_ROWS {
            break;
        }
        let mut m = Map::new();
        for (i, c) in columns.iter().enumerate() {
            let v = match row.get_ref(i)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(x) => json!(x),
                ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                ValueRef::Blob(b) => json!(format!("({} bytes)", b.len())),
            };
            m.insert(c.clone(), v);
        }
        out.push(Value::Object(m));
    }
    drop(rows);
    let changed = conn.changes();
    Ok(result(columns, out, if write { changed } else { 0 }))
}

// ---------------------------------------------------------------- PostgreSQL

fn port_of(db: &Value, default: u16) -> u16 {
    db.get("port").and_then(|p| p.as_u64().or_else(|| p.as_str().and_then(|x| x.parse().ok()))).filter(|p| *p > 0 && *p < 65536).unwrap_or(default as u64) as u16
}

fn tls_config() -> Result<rustls::ClientConfig> {
    super::tls_provider();
    use rustls_platform_verifier::ConfigVerifierExt;
    rustls::ClientConfig::with_platform_verifier().map_err(|e| anyhow!("TLS: {e}"))
}

type PgParam = Box<dyn tokio_postgres::types::ToSql + Sync + Send>;

/// A value as the parameter type PostgreSQL asks for.
pub fn pg_param(v: &Value, t: &tokio_postgres::types::Type, k: usize) -> Result<PgParam> {
    use tokio_postgres::types::Type;
    let text = || match v {
        Value::String(x) => x.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let num = || v.as_f64().or_else(|| text().trim().parse::<f64>().ok()).ok_or_else(|| anyhow!("value {} is not a number", k + 1));
    let int = || -> Result<i64> {
        let x = num()?;
        if x.fract() != 0.0 {
            bail!("value {} is not a whole number", k + 1);
        }
        Ok(x as i64)
    };
    if v.is_null() {
        // NULL of the asked type.
        return Ok(match *t {
            Type::BOOL => Box::new(Option::<bool>::None) as PgParam,
            Type::INT2 => Box::new(Option::<i16>::None),
            Type::INT4 => Box::new(Option::<i32>::None),
            Type::INT8 => Box::new(Option::<i64>::None),
            Type::FLOAT4 => Box::new(Option::<f32>::None),
            Type::FLOAT8 => Box::new(Option::<f64>::None),
            Type::JSON | Type::JSONB => Box::new(Option::<Value>::None),
            Type::TIMESTAMPTZ => Box::new(Option::<chrono::DateTime<chrono::Utc>>::None),
            Type::TIMESTAMP => Box::new(Option::<chrono::NaiveDateTime>::None),
            Type::DATE => Box::new(Option::<chrono::NaiveDate>::None),
            _ => Box::new(Option::<String>::None),
        });
    }
    Ok(match *t {
        Type::BOOL => Box::new(match v {
            Value::Bool(b) => *b,
            _ => matches!(text().trim().to_lowercase().as_str(), "true" | "1" | "yes" | "on"),
        }),
        Type::INT2 => Box::new(i16::try_from(int()?).map_err(|_| anyhow!("value {} is too big", k + 1))?),
        Type::INT4 => Box::new(i32::try_from(int()?).map_err(|_| anyhow!("value {} is too big", k + 1))?),
        Type::INT8 => Box::new(int()?),
        Type::FLOAT4 => Box::new(num()? as f32),
        Type::FLOAT8 => Box::new(num()?),
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => Box::new(text()),
        Type::JSON | Type::JSONB => Box::new(match v {
            Value::String(x) => serde_json::from_str(x).unwrap_or_else(|_| v.clone()),
            _ => v.clone(),
        }),
        Type::TIMESTAMPTZ | Type::TIMESTAMP | Type::DATE => {
            let at = time_of(v).ok_or_else(|| anyhow!("value {} is not a date and time", k + 1))?;
            match *t {
                Type::TIMESTAMPTZ => Box::new(at),
                Type::TIMESTAMP => Box::new(at.with_timezone(&chrono::Local).naive_local()),
                _ => Box::new(at.with_timezone(&chrono::Local).date_naive()),
            }
        }
        _ => bail!("value {} is a {} in the database: write ${}::text and convert it in the SQL (for example ${}::text::{})", k + 1, t.name(), k + 1, k + 1, t.name()),
    })
}

/// A time from milliseconds since 1970, RFC 3339 text or a plain date.
fn time_of(v: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    if let Some(ms) = v.as_i64() {
        return chrono::DateTime::from_timestamp_millis(ms);
    }
    let t = v.as_str()?.trim();
    if let Ok(x) = chrono::DateTime::parse_from_rfc3339(t) {
        return Some(x.with_timezone(&chrono::Utc));
    }
    for f in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M"] {
        if let Ok(x) = chrono::NaiveDateTime::parse_from_str(t, f) {
            return x.and_local_timezone(chrono::Local).single().map(|x| x.with_timezone(&chrono::Utc));
        }
    }
    let d = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d").ok()?;
    d.and_hms_opt(0, 0, 0)?.and_local_timezone(chrono::Local).single().map(|x| x.with_timezone(&chrono::Utc))
}

/// A column value as JSON (the common types; others as text when they can be).
fn pg_value(row: &tokio_postgres::Row, i: usize) -> Value {
    use tokio_postgres::types::Type;
    let t = row.columns()[i].type_().clone();
    macro_rules! get {
        ($ty:ty) => {
            row.try_get::<_, Option<$ty>>(i).ok().flatten().map(|x| json!(x)).unwrap_or(Value::Null)
        };
    }
    match t {
        Type::BOOL => get!(bool),
        Type::INT2 => get!(i16),
        Type::INT4 => get!(i32),
        Type::INT8 => get!(i64),
        Type::OID => get!(u32),
        Type::FLOAT4 => get!(f32),
        Type::FLOAT8 => get!(f64),
        Type::JSON | Type::JSONB => row.try_get::<_, Option<Value>>(i).ok().flatten().unwrap_or(Value::Null),
        Type::TIMESTAMPTZ => row.try_get::<_, Option<chrono::DateTime<chrono::Utc>>>(i).ok().flatten().map(|x| json!(x.to_rfc3339())).unwrap_or(Value::Null),
        Type::TIMESTAMP => row.try_get::<_, Option<chrono::NaiveDateTime>>(i).ok().flatten().map(|x| json!(x.format("%Y-%m-%d %H:%M:%S").to_string())).unwrap_or(Value::Null),
        Type::DATE => row.try_get::<_, Option<chrono::NaiveDate>>(i).ok().flatten().map(|x| json!(x.to_string())).unwrap_or(Value::Null),
        _ => get!(String),
    }
}

/// Whether SQL only reads (a query that can be wrapped to come back as JSON rows).
fn reads(sql: &str) -> bool {
    let first = sql.trim_start().split(|c: char| c.is_whitespace() || c == '(').next().unwrap_or("").to_lowercase();
    matches!(first.as_str(), "select" | "with" | "values" | "table")
}

async fn postgres(db: &Value, sql: &str, params: &[Value], write: bool) -> Result<Value> {
    let mut cfg = tokio_postgres::Config::new();
    cfg.host(s(db, "host")).port(port_of(db, 5432)).user(s(db, "user")).dbname(s(db, "database")).connect_timeout(Duration::from_secs(10)).application_name("OpenExhibit");
    if !s(db, "password").is_empty() {
        cfg.password(s(db, "password"));
    }
    let client = if db.get("tls").and_then(Value::as_bool).unwrap_or(false) {
        cfg.ssl_mode(tokio_postgres::config::SslMode::Require);
        let (client, conn) = cfg.connect(tokio_postgres_rustls::MakeRustlsConnect::new(tls_config()?)).await.map_err(|e| anyhow!("PostgreSQL: {e}"))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        client
    } else {
        let (client, conn) = cfg.connect(tokio_postgres::NoTls).await.map_err(|e| anyhow!("PostgreSQL: {e}"))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        client
    };
    // A query that only reads comes back as JSON rows: every type of column arrives as it should.
    let wrapped = !write && reads(sql);
    let text = if wrapped { format!("SELECT row_to_json(oex_q)::text FROM ({sql}) AS oex_q") } else { sql.to_string() };
    let stmt = client.prepare(&text).await.map_err(|e| anyhow!("PostgreSQL: {}", pg_error(&e)))?;
    if stmt.params().len() != params.len() {
        bail!("the SQL takes {} values and {} are given", stmt.params().len(), params.len());
    }
    let boxed: Vec<PgParam> = params.iter().zip(stmt.params()).enumerate().map(|(k, (v, t))| pg_param(v, t, k)).collect::<Result<_>>()?;
    let refs: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = boxed.iter().map(|b| b.as_ref() as &(dyn tokio_postgres::types::ToSql + Sync)).collect();
    if stmt.columns().is_empty() {
        let changed = client.execute(&stmt, &refs).await.map_err(|e| anyhow!("PostgreSQL: {}", pg_error(&e)))?;
        return Ok(result(vec![], vec![], changed));
    }
    let rows = client.query(&stmt, &refs).await.map_err(|e| anyhow!("PostgreSQL: {}", pg_error(&e)))?;
    let mut out = vec![];
    let mut columns: Vec<String> = stmt.columns().iter().map(|c| c.name().to_string()).collect();
    for row in rows.iter().take(MAX_ROWS) {
        if wrapped {
            let t: String = row.try_get(0)?;
            let v: Value = serde_json::from_str(&t)?;
            if out.is_empty() {
                columns = v.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
            }
            out.push(v);
        } else {
            out.push(Value::Object(columns.iter().enumerate().map(|(i, c)| (c.clone(), pg_value(row, i))).collect()));
        }
    }
    let changed = if write { rows.len() as u64 } else { 0 };
    Ok(result(columns, out, changed))
}

fn pg_error(e: &tokio_postgres::Error) -> String {
    e.as_db_error().map(|d| d.message().to_string()).unwrap_or_else(|| e.to_string())
}

// ---------------------------------------------------------------- MySQL / MariaDB

fn my_value(v: &Value) -> mysql_async::Value {
    use mysql_async::Value as V;
    match v {
        Value::Null => V::NULL,
        Value::Bool(b) => V::Int(*b as i64),
        Value::Number(n) => n.as_i64().map(V::Int).unwrap_or_else(|| V::Double(n.as_f64().unwrap_or(0.0))),
        Value::String(t) => V::Bytes(t.clone().into_bytes()),
        other => V::Bytes(other.to_string().into_bytes()),
    }
}

fn my_json(v: &mysql_async::Value, decimal: bool) -> Value {
    use mysql_async::Value as V;
    match v {
        V::NULL => Value::Null,
        V::Int(n) => json!(n),
        V::UInt(n) => json!(n),
        V::Float(x) => json!(x),
        V::Double(x) => json!(x),
        V::Bytes(b) => {
            let t = String::from_utf8_lossy(b).to_string();
            if decimal { number_or_text(&t) } else { json!(t) }
        }
        V::Date(y, mo, d, h, mi, s, _) => {
            if *h == 0 && *mi == 0 && *s == 0 { json!(format!("{y:04}-{mo:02}-{d:02}")) } else { json!(format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}")) }
        }
        V::Time(neg, d, h, mi, s, _) => json!(format!("{}{:02}:{mi:02}:{s:02}", if *neg { "-" } else { "" }, *d as u32 * 24 + *h as u32)),
    }
}

async fn mysql(db: &Value, sql: &str, params: &[Value]) -> Result<Value> {
    use mysql_async::prelude::*;
    let mut opts = mysql_async::OptsBuilder::default()
        .ip_or_hostname(s(db, "host"))
        .tcp_port(port_of(db, 3306))
        .user(Some(s(db, "user")))
        .db_name(Some(s(db, "database")).filter(|d| !d.is_empty()))
        .prefer_socket(false);
    if !s(db, "password").is_empty() {
        opts = opts.pass(Some(s(db, "password")));
    }
    if db.get("tls").and_then(Value::as_bool).unwrap_or(false) {
        opts = opts.ssl_opts(mysql_async::SslOpts::default());
    }
    let mut conn = mysql_async::Conn::new(opts).await.map_err(|e| anyhow!("MySQL: {e}"))?;
    let values: Vec<mysql_async::Value> = params.iter().map(my_value).collect();
    let out = async {
        let mut r = conn.exec_iter(sql, mysql_async::Params::Positional(values)).await?;
        let columns: Vec<(String, bool)> = r.columns().map(|c| c.iter().map(|c| (c.name_str().to_string(), matches!(c.column_type(), mysql_async::consts::ColumnType::MYSQL_TYPE_DECIMAL | mysql_async::consts::ColumnType::MYSQL_TYPE_NEWDECIMAL))).collect()).unwrap_or_default();
        let rows: Vec<mysql_async::Row> = r.collect().await?;
        let changed = r.affected_rows();
        drop(r);
        let rows: Vec<Value> = rows
            .iter()
            .take(MAX_ROWS)
            .map(|row| Value::Object(columns.iter().enumerate().map(|(i, (c, dec))| (c.clone(), row.as_ref(i).map(|v| my_json(v, *dec)).unwrap_or(Value::Null))).collect()))
            .collect();
        Ok::<_, mysql_async::Error>(result(columns.into_iter().map(|c| c.0).collect(), rows, changed))
    }
    .await
    .map_err(|e| anyhow!("MySQL: {e}"));
    let _ = conn.disconnect().await;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sqlite_reads_and_writes_with_values() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("visits.db").to_string_lossy().to_string();
        let db = json!({ "engine": "sqlite", "path": path });
        run(&db, "CREATE TABLE visits (exhibit TEXT, seconds REAL, happy INTEGER)", vec![], true).await.unwrap();
        let w = run(&db, "INSERT INTO visits VALUES (?, ?, ?);", vec![json!("Wind tunnel"), json!(42.5), json!(true)], true).await.unwrap();
        assert_eq!(w["changed"], json!(1));
        run(&db, "INSERT INTO visits VALUES (?1, ?2, ?3)", vec![json!("Robot'); DROP TABLE visits; --"), json!(12), json!(false)], true).await.unwrap();
        let r = run(&db, "SELECT exhibit, seconds, happy FROM visits WHERE seconds > ? ORDER BY seconds DESC", vec![json!("10")], false).await.unwrap();
        assert_eq!(r["columns"], json!(["exhibit", "seconds", "happy"]));
        assert_eq!(r["rows"][0], json!({ "exhibit": "Wind tunnel", "seconds": 42.5, "happy": 1 }));
        assert_eq!(r["rows"][1]["exhibit"], json!("Robot'); DROP TABLE visits; --"));
        assert!(run(&db, "SELECT * FROM visits WHERE exhibit = ?", vec![], false).await.unwrap_err().to_string().contains("takes 1 value"));
        // Reading never writes.
        assert!(run(&db, "DELETE FROM visits", vec![], false).await.is_err());
    }

    /// Real servers, when the environment names them: OEX_TEST_PG / OEX_TEST_MYSQL as host:port:database:user:password.
    #[tokio::test]
    async fn postgres_and_mysql_servers() {
        for (var, engine) in [("OEX_TEST_PG", "postgres"), ("OEX_TEST_MYSQL", "mysql")] {
            let Ok(spec) = std::env::var(var) else { continue };
            let p: Vec<&str> = spec.splitn(5, ':').collect();
            let db = json!({ "engine": engine, "host": p[0], "port": p[1].parse::<u16>().unwrap(), "database": p[2], "user": p[3], "password": p[4] });
            let ph = |k: usize| if engine == "postgres" { format!("${k}") } else { "?".into() };
            run(&db, "DROP TABLE IF EXISTS oex_visits", vec![], true).await.unwrap();
            let create = if engine == "postgres" {
                "CREATE TABLE oex_visits (id SERIAL PRIMARY KEY, exhibit TEXT, seconds NUMERIC(8,2), happy BOOLEAN, at TIMESTAMPTZ, info JSONB)"
            } else {
                "CREATE TABLE oex_visits (id INT AUTO_INCREMENT PRIMARY KEY, exhibit TEXT, seconds DECIMAL(8,2), happy BOOLEAN, at DATETIME, info JSON)"
            };
            run(&db, create, vec![], true).await.unwrap();
            let insert = format!("INSERT INTO oex_visits (exhibit, seconds, happy, at, info) VALUES ({}, {}, {}, {}, {})", ph(1), ph(2), ph(3), ph(4), ph(5));
            let (secs, at) = if engine == "postgres" { (json!("42.5"), json!("2026-12-20T10:00:00Z")) } else { (json!(42.5), json!("2026-12-20 10:00:00")) };
            // NUMERIC needs a cast in PostgreSQL parameters: the message says so.
            if engine == "postgres" {
                let e = run(&db, &insert, vec![json!("Wind tunnel"), secs.clone(), json!(true), at.clone(), json!({ "lang": "en" })], true).await.unwrap_err().to_string();
                assert!(e.contains("::text"), "{e}");
            }
            let insert = if engine == "postgres" { insert.replace("$2,", "$2::text::numeric,") } else { insert };
            let w = run(&db, &insert, vec![json!("Wind tunnel"), secs, json!(true), at, json!({ "lang": "en" })], true).await.unwrap();
            assert_eq!(w["changed"], json!(1), "{engine}");
            // PostgreSQL converts text to the column's type; MySQL takes values as they are.
            let (happy, when) = if engine == "postgres" { (json!("false"), json!(0)) } else { (json!(false), json!("2026-12-21 09:30:00")) };
            run(&db, &insert, vec![json!("x'); DROP TABLE oex_visits; --"), json!("7"), happy, when, json!(null)], true).await.unwrap();
            let r = run(&db, &format!("SELECT exhibit, seconds, happy, info FROM oex_visits WHERE exhibit = {} ORDER BY id", ph(1)), vec![json!("Wind tunnel")], false).await.unwrap();
            let row = &r["rows"][0];
            assert_eq!(row["exhibit"], json!("Wind tunnel"), "{engine}: {r}");
            assert_eq!(row["seconds"], json!(42.5), "{engine}: {r}");
            assert!(row["happy"] == json!(true) || row["happy"] == json!(1), "{engine}: {r}");
            let all = run(&db, "SELECT COUNT(*) AS n FROM oex_visits", vec![], false).await.unwrap();
            assert_eq!(all["rows"][0]["n"], json!(2), "{engine}: {all}");
            run(&db, "DROP TABLE oex_visits", vec![], true).await.unwrap();
        }
    }

    #[test]
    fn postgres_parameters_take_their_types() {
        use tokio_postgres::types::Type;
        let ok = |v: Value, t: Type| pg_param(&v, &t, 0).map(|_| ());
        ok(json!("42"), Type::INT4).unwrap();
        ok(json!(42.0), Type::INT8).unwrap();
        assert!(ok(json!(4.5), Type::INT4).unwrap_err().to_string().contains("whole number"));
        assert!(ok(json!("lots"), Type::FLOAT8).is_err());
        ok(json!(true), Type::BOOL).unwrap();
        ok(json!({ "a": 1 }), Type::JSONB).unwrap();
        ok(json!("2026-12-20T10:00:00+05:30"), Type::TIMESTAMPTZ).unwrap();
        ok(json!("2026-12-20"), Type::DATE).unwrap();
        ok(json!(null), Type::INT4).unwrap();
        assert!(ok(json!("x"), Type::UUID).unwrap_err().to_string().contains("::text"));
        assert!(reads("  WITH x AS (SELECT 1) SELECT * FROM x") && reads("select(1)") && !reads("INSERT INTO t VALUES (1)"));
        assert_eq!(my_json(&mysql_async::Value::Bytes(b"12.50".to_vec()), true), json!(12.5));
        assert_eq!(my_json(&mysql_async::Value::Date(2026, 12, 20, 0, 0, 0, 0), false), json!("2026-12-20"));
        assert_eq!(time_of(&json!(0)).unwrap().timestamp(), 0);
    }
}
