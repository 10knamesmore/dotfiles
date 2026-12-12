mod appkit;
mod compiler;
mod instance;
mod rpc;
mod transport;
mod window;

use anyhow::{Result, bail, ensure};
use tlink::{Action, Link, Origin};
use tokio::runtime::Builder;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [url] = args.as_slice() else {
        bail!("usage: pi-surface <tlink://surface/…>")
    };
    if url == "--compile" {
        return compiler::compile_stdin();
    }
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    if url == "--check" {
        return window::run(window::Launch::Check(compiler::read_stdin()?), &runtime);
    }
    let Link {
        origin,
        action: Action::Surface { session, surface },
    } = Link::parse(url)?
    else {
        bail!("expected a surface link");
    };
    ensure!(
        matches!(origin, Origin::Rex { .. } | Origin::Local),
        "unsupported origin"
    );
    let target = transport::Target {
        origin,
        session,
        surface,
    };
    window::run(window::Launch::Session(target), &runtime)
}
