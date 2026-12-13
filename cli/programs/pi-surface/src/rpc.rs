use std::io::Cursor;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use nsh_engine::{HostCall, HostChannel, HostReply};
use rustc_hash::FxHashMap;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::UnixStream,
    sync::mpsc,
    time::{Instant, timeout},
};
use uuid::Uuid;

use crate::{compiler::ACTIONS, window};

const MAX_FRAME: usize = 4 << 20;
const MAX_PENDING: usize = 32;
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
pub struct Snapshot {
    pub revision: u64,
    pub title: String,
    pub source: String,
    pub location: Value,
}

impl Snapshot {
    fn parse(data: Value) -> Result<Self> {
        ensure!(data.is_object(), "expected a Surface snapshot object");
        let snapshot: Self = serde_json::from_value(data)?;
        ensure!(
            (1..=9_007_199_254_740_991).contains(&snapshot.revision),
            "invalid revision"
        );
        Ok(snapshot)
    }
}

async fn read(stream: &mut (impl AsyncRead + Unpin)) -> Result<Value> {
    let len = stream.read_u32().await? as usize;
    ensure!(
        (1..=MAX_FRAME).contains(&len),
        "invalid frame length: {len}"
    );
    let mut bytes = vec![0; len];
    stream.read_exact(&mut bytes).await?;
    let mut decoder = rmp_serde::Deserializer::new(Cursor::new(bytes));
    decoder.set_max_depth(128);
    let message = Value::deserialize(&mut decoder)?;
    ensure!(
        decoder.position() == len as u64,
        "trailing MessagePack data"
    );
    Ok(message)
}

async fn write(stream: &mut (impl AsyncWrite + Unpin), message: Value) -> Result<()> {
    let bytes = rmp_serde::to_vec_named(&message)?;
    ensure!(bytes.len() <= MAX_FRAME, "message exceeds 4 MiB");
    timeout(Duration::from_secs(10), async {
        stream.write_u32(bytes.len() as u32).await?;
        stream.write_all(&bytes).await
    })
    .await
    .context("Pi write timed out")??;
    Ok(())
}

enum Incoming {
    Response(u64, Result<Value, String>),
    Update(Snapshot),
    Location(Value),
}

fn parse(mut message: Value) -> Result<Incoming> {
    match message
        .as_array_mut()
        .context("expected an RPC array")?
        .as_mut_slice()
    {
        [kind, id, error, result] if kind.as_u64() == Some(1) => {
            let id = id.as_u64().context("invalid RPC id")?;
            let value = match error {
                Value::Null if result.is_object() => Ok(result.take()),
                Value::String(text) if result.is_null() => Err(std::mem::take(text)),
                _ => bail!("invalid RPC error"),
            };
            Ok(Incoming::Response(id, value))
        }
        [kind, method, Value::Array(params)] if kind.as_u64() == Some(2) && params.len() == 1 => {
            let data = params.pop().unwrap();
            match method.as_str() {
                Some("surface.update") => Ok(Incoming::Update(Snapshot::parse(data)?)),
                Some("nvim.location") => Ok(Incoming::Location(data)),
                _ => bail!("unknown Pi notification"),
            }
        }
        _ => bail!("invalid Pi RPC message"),
    }
}

async fn hello(stream: &mut UnixStream, session: Uuid, surface: Uuid) -> Result<Snapshot> {
    write(
        stream,
        json!([0, 1, "session.hello", [{"session":session, "surface":surface}]]),
    )
    .await?;
    match parse(read(stream).await?)? {
        Incoming::Response(1, result) => Snapshot::parse(result.map_err(anyhow::Error::msg)?),
        _ => bail!("expected session.hello response"),
    }
}

/// Each connection owns a fresh queue. Once the stream closes no call in that
/// queue can reach a subsequent session, even when the view stays alive.
#[derive(Clone)]
pub struct Connection {
    calls: mpsc::Sender<HostCall>,
    reports: mpsc::UnboundedSender<Value>,
}

impl Connection {
    pub fn bind(&self, host: &HostChannel) {
        for method in ACTIONS {
            let calls = self.calls.clone();
            host.handle(method, move |call| {
                if call.is_post() {
                    return;
                }
                let data = call.data();
                let count = if method == "pi.attach" { 2 } else { 1 };
                let valid_string = |s: &Value| s.as_str().is_some_and(|s| s.len() <= 64 * 1024);
                if !valid_string(&data["id"])
                    || !data.as_object().is_some_and(|m| m.len() == count)
                    || (method == "pi.attach" && !valid_string(&data["comment"]))
                {
                    return call.reject(format!("invalid arguments for {method}"));
                }
                if let Err(error) = calls.try_send(call) {
                    error
                        .into_inner()
                        .reject("Pi disconnected or busy; request not sent");
                }
            });
        }
    }

    pub fn report(&self, revision: u64, error: Option<&str>) {
        let notification = match error {
            None => json!([2, "surface.ready", [{"revision":revision}]]),
            Some(message) => json!([2, "surface.error", [{"revision":revision,"message":message}]]),
        };
        let _ = self.reports.send(notification);
    }
}

#[derive(Default)]
struct Pending(FxHashMap<u64, (Instant, HostReply)>);

impl Drop for Pending {
    fn drop(&mut self) {
        for (_, (_, reply)) in self.0.drain() {
            reply.reject("Pi disconnected; request result unknown");
        }
    }
}

pub async fn run(mut stream: UnixStream, session: Uuid, surface: Uuid) -> Result<()> {
    let snapshot = timeout(
        Duration::from_secs(20),
        hello(&mut stream, session, surface),
    )
    .await
    .context("session.hello timed out")??;
    let (tx, mut calls) = mpsc::channel(MAX_PENDING);
    let (reports, mut notifications) = mpsc::unbounded_channel();
    let connection = Connection { calls: tx, reports };
    window::deliver(move |ui| ui.connected(connection, snapshot)).await;

    let (mut reader, mut writer) = stream.split();
    let mut id = 1_u64;
    let mut pending = Pending::default();
    let mut deadlines = tokio::time::interval(Duration::from_secs(1));
    deadlines.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        // Keep the same read future across outgoing writes: read_exact may
        // already have consumed part of the next frame.
        let mut frame = std::pin::pin!(read(&mut reader));
        let incoming = loop {
            tokio::select! {
                value = &mut frame => break parse(value?)?,
                Some(report) = notifications.recv() => write(&mut writer, report).await?,
                Some(mut call) = calls.recv() => {
                    if pending.0.len() >= MAX_PENDING {
                        call.reject("too many pending Pi requests");
                        continue;
                    }
                    let mut params = call.take_data();
                    params["requestId"] = Value::String(Uuid::new_v4().to_string());
                    id += 1;
                    let request = json!([0, id, call.name(), [params]]);
                    let reply = call.into_reply().expect("host.call");
                    pending.0.insert(id, (Instant::now(), reply));
                    write(&mut writer, request).await?;
                }
                _ = deadlines.tick(), if !pending.0.is_empty() => {
                    for (_, (_, reply)) in pending.0.extract_if(|_, (sent, _)| sent.elapsed() >= CALL_TIMEOUT) {
                        reply.reject("Pi timed out; request result unknown");
                    }
                }
            }
        };
        match incoming {
            Incoming::Response(id, result) => {
                if let Some((_, reply)) = pending.0.remove(&id) {
                    reply.reply(result);
                }
            }
            Incoming::Update(snapshot) => window::deliver(move |ui| ui.update(snapshot)).await,
            Incoming::Location(location) => window::deliver(move |ui| ui.location(location)).await,
        }
    }
}
