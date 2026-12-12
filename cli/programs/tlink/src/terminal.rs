use std::env;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use tokio::process::Command;

use crate::{OpenFile, Origin};

fn home() -> Result<PathBuf> {
    env::home_dir().context("missing home directory")
}

fn kitty_dir() -> Result<PathBuf> {
    Ok(home()?.join(".local/state/kitty"))
}

impl Origin {
    pub async fn detect() -> Result<Self> {
        if env::var("TERM_PROGRAM").as_deref() == Ok("rex") {
            let block = env::var("REX_BLOCK").context("Rex did not supply REX_BLOCK")?;
            let info = rex_json(&["whoami", "--json"], false).await?;
            return Self::rex(rex_endpoint(&info)?.to_owned(), block);
        }
        if let Ok(window) = env::var("KITTY_WINDOW_ID") {
            let address =
                env::var("KITTY_LISTEN_ON").context("Kitty remote control socket is missing")?;
            let path = Path::new(
                address
                    .strip_prefix("unix:")
                    .context("expected a Kitty Unix socket")?,
            );
            let instance = path
                .strip_prefix(kitty_dir()?)
                .ok()
                .and_then(Path::to_str)
                .and_then(|name| name.strip_prefix("control-"))
                .and_then(|name| name.strip_suffix(".sock"))
                .context("expected ~/.local/state/kitty/control-<id>.sock")?;
            return Self::kitty(instance.to_owned(), window.parse()?);
        }
        Ok(Self::Local)
    }
}

fn rex_endpoint(info: &Value) -> Result<&str> {
    info.pointer("/tailscale/https/url")
        .and_then(Value::as_str)
        .or_else(|| info["host_id"].as_str())
        .context("missing Rex server identity")
}

fn rex_executable() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = env::home_dir() {
        let path = home.join("Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
        if path.is_file() {
            return path;
        }
    }
    PathBuf::from("rex")
}

fn command(exe: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(exe);
    command.stdin(Stdio::null()).kill_on_drop(true);
    command
}

async fn output(cmd: &mut Command) -> Result<Vec<u8>> {
    let result = cmd
        .output()
        .await
        .with_context(|| format!("start {:?}", cmd.as_std().get_program()))?;
    ensure!(
        result.status.success(),
        "{}: {}",
        result.status,
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(result.stdout)
}

/// Builds a Rex command without the originating pane's `REX_*` environment.
/// Pass the host label returned by [`rex_host`]. Dropping the child kills it.
pub fn rex_client(host: Option<&str>) -> Command {
    let mut cmd = command(rex_executable());
    for (name, _) in env::vars_os() {
        if name.as_encoded_bytes().starts_with(b"REX_") {
            cmd.env_remove(name);
        }
    }
    if let Some(host) = host {
        cmd.arg("-S").arg(host);
    }
    cmd
}

async fn rex_json(args: &[&str], client: bool) -> Result<Value> {
    let mut cmd = if client {
        rex_client(None)
    } else {
        command("rex")
    };
    let data = output(cmd.args(args)).await?;
    Ok(serde_json::from_slice(&data)?)
}

/// Returns `None` for the local server or a configured Rex host label for a remote server.
/// An endpoint that matches neither is an error.
pub async fn rex_host(endpoint: &str) -> Result<Option<String>> {
    let info = rex_json(&["whoami", "--json"], true).await?;
    if rex_endpoint(&info)? == endpoint {
        return Ok(None);
    }
    let hosts = rex_json(&["hosts", "--json"], true).await?;
    for entry in hosts["hosts"].as_array().context("invalid Rex host list")? {
        let host = &entry["host"];
        if host["endpoints"]
            .as_array()
            .is_some_and(|addrs| addrs.iter().any(|addr| addr == endpoint))
        {
            return Ok(Some(
                host["label"]
                    .as_str()
                    .context("missing Rex host label")?
                    .to_owned(),
            ));
        }
    }
    bail!("no configured Rex host matches {endpoint}")
}

pub(crate) async fn open_file(origin: Origin, file: OpenFile) -> Result<()> {
    match origin {
        Origin::Rex { endpoint, block } => {
            let host = rex_host(&endpoint).await?;
            output(rex_client(host.as_deref()).args([
                "do",
                "-s",
                &block,
                "-b",
                &block,
                "open_file",
                "--args",
                &serde_json::to_string(&file)?,
            ]))
            .await?;
        }
        Origin::Kitty { instance, window } => {
            let socket = kitty_dir()?.join(format!("control-{instance}.sock"));
            let mut cmd = command("kitten");
            cmd.args([
                "@",
                "--to",
                &format!("unix:{}", socket.display()),
                "launch",
                "--match",
                &format!("window_id:{window}"),
                "--next-to",
                &format!("id:{window}"),
                "--location=after",
                "--cwd",
            ])
            .arg(&file.cwd)
            .arg("nvim");
            if let Some(line) = file.line {
                cmd.arg(format!("+{line}"));
            }
            output(cmd.arg("--").arg(&file.path)).await?;
        }
        Origin::Local => {
            let mut cmd = Command::new("nvim");
            cmd.current_dir(&file.cwd);
            if let Some(line) = file.line {
                cmd.arg(format!("+{line}"));
            }
            ensure!(
                cmd.arg("--").arg(file.path).status().await?.success(),
                "Neovim failed"
            );
        }
    }
    Ok(())
}
