use std::env;
use std::io::{self, Write};
use std::num::NonZeroU32;
use std::path::PathBuf;

use anyhow::Result;
use clap::{Args, CommandFactory, Parser, Subcommand};
use serde::Deserialize;
use serde_json::json;
use tlink::{Action, Event, Link, OpenFile, Origin, Receiver};

#[cfg(target_os = "macos")]
#[path = "platform/macos.rs"]
mod macos;

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Print an OSC 8 link to a file, relative to the current directory.
    File {
        path: PathBuf,
        #[arg(long)]
        line: Option<NonZeroU32>,
        #[command(flatten)]
        output: Output,
    },
    /// Print a Pi Surface link using the current Rex or local origin.
    Surface {
        /// Hyphenated UUID of the Pi session.
        #[arg(long, value_name = "UUID")]
        session: String,
        /// Hyphenated UUID of the Surface.
        #[arg(long, value_name = "UUID")]
        id: String,
        #[command(flatten)]
        output: Output,
    },
    /// Read a JSON action from stdin. Use --label to wrap the URL in OSC 8.
    #[command(
        after_help = r#"Example: echo '{"action":"file.open","params":{"path":"src/main.rs","line":42}}' | tlink encode"#
    )]
    Encode {
        #[command(flatten)]
        output: Output,
    },
    /// Write the terminal origin and a file URL prefix as JSON.
    Context,
    /// Write a ready message and incoming events as JSONL until stdin closes.
    Listen,
    /// Open a file, launch Pi Surface on macOS, or send an event and wait for acknowledgement.
    Open { url: String },
}

#[derive(Args)]
struct Output {
    /// Print the URL without OSC 8 formatting.
    #[arg(long, conflicts_with = "label")]
    url_only: bool,
    /// Show this text as the clickable link.
    #[arg(long)]
    label: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "params", deny_unknown_fields)]
enum Input {
    #[serde(rename = "file.open")]
    File {
        path: PathBuf,
        cwd: Option<PathBuf>,
        line: Option<NonZeroU32>,
    },
    #[serde(rename = "event")]
    Event { receiver: String, token: String },
    #[serde(rename = "surface")]
    Surface { session: String, id: String },
}

impl Output {
    async fn emit(self, action: Action, default_label: Option<String>) -> Result<()> {
        let origin = if matches!(action, Action::Surface { .. })
            && env::var("TERM_PROGRAM").as_deref() != Ok("rex")
        {
            Origin::Local
        } else {
            Origin::detect().await?
        };
        let link = Link { origin, action };
        match self.label.or(default_label) {
            Some(label) if !self.url_only => println!("{}", link.hyperlink(&label)?),
            _ => println!("{}", link.to_url()?),
        }
        Ok(())
    }
}

fn message(value: serde_json::Value) -> Result<()> {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{value}")?;
    stdout.flush()?;
    Ok(())
}

async fn listen() -> Result<()> {
    use tokio::signal::unix::{SignalKind, signal};

    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut hangup = signal(SignalKind::hangup())?;
    let mut receiver = Receiver::bind().await?;
    message(json!({
        "type": "ready",
        "receiver": receiver.id().simple().to_string(),
        "urlTemplate": receiver.url_template(),
    }))?;
    // A blocked terminal read must not delay shutdown on a signal.
    let (done, mut eof) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = done.send(io::copy(&mut io::stdin(), &mut io::sink()));
    });
    loop {
        tokio::select! {
            result = &mut eof => { result??; break; }
            _ = terminate.recv() => break,
            _ = interrupt.recv() => break,
            _ = hangup.recv() => break,
            event = receiver.next() => message(json!({"type": "event", "token": event?.token()}))?,
        }
    }
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    match Cli::parse().command {
        Some(Command::Context) => {
            let origin = Origin::detect().await?;
            message(json!({"origin": origin, "fileUrl": origin.file_url().as_str()}))
        }
        Some(Command::Open { url }) => tlink::open(Link::parse(&url)?).await,
        Some(Command::Listen) => listen().await,
        Some(Command::File { path, line, output }) => {
            let mut label = path.display().to_string();
            if let Some(line) = line {
                label.push_str(&format!(":{line}"));
            }
            let file = OpenFile::new(path, env::current_dir()?, line)?;
            output.emit(Action::OpenFile(file), Some(label)).await
        }
        Some(Command::Surface {
            session,
            id,
            output,
        }) => {
            output
                .emit(Action::surface(&session, &id)?, Some("Pi Surface".into()))
                .await
        }
        Some(Command::Encode { output }) => {
            let input = serde_json::from_reader(io::stdin().lock())?;
            let action = match input {
                Input::File { path, cwd, line } => Action::OpenFile(OpenFile::new(
                    path,
                    cwd.map(std::path::absolute)
                        .transpose()?
                        .unwrap_or(env::current_dir()?),
                    line,
                )?),
                Input::Event { receiver, token } => {
                    Action::Event(Event::new(receiver.parse()?, token)?)
                }
                Input::Surface { session, id } => Action::surface(&session, &id)?,
            };
            output.emit(action, None).await
        }
        #[cfg(target_os = "macos")]
        None if env::current_exe()?.ends_with("Contents/MacOS/tlink") => {
            let (sender, input) = tokio::sync::mpsc::unbounded_channel();
            let worker = tokio::spawn(tlink::dispatch(input));
            macos::run(move |url| {
                let _ = sender.send(url);
            })?;
            worker.await?;
            Ok(())
        }
        None => Ok(Cli::command().print_help()?),
    }
}
