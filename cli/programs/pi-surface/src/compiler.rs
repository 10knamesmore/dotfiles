use std::io::{self, Read, Write};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use nsh_engine::{Bundle, Capabilities, Limits, Policy};
use oxc::{
    allocator::Allocator,
    ast::ast::{IdentifierReference, TSImportEqualsDeclaration, TSImportType},
    ast_visit::Visit,
    parser::Parser,
    span::SourceType,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

pub const ACTIONS: [&str; 2] = ["nvim.open", "pi.attach"];
const SOURCE_LIMIT: usize = 1024 * 1024;

pub fn limits() -> Limits {
    Limits {
        memory_bytes: 64 << 20,
        load_budget: Duration::from_secs(3),
        call_budget: Duration::from_millis(500),
        max_nodes: 20_000,
        max_op_values: 1_000_000,
        max_canvas_ops: 100_000,
        ..Limits::default()
    }
}

// Oxc records static imports, re-exports and dynamic imports. TypeScript also
// has its own import syntax, and `require` is an ordinary identifier.
#[derive(Default)]
struct UnsupportedImport(bool);

impl<'a> Visit<'a> for UnsupportedImport {
    fn visit_ts_import_equals_declaration(&mut self, _: &TSImportEqualsDeclaration<'a>) {
        self.0 = true;
    }
    fn visit_ts_import_type(&mut self, _: &TSImportType<'a>) {
        self.0 = true;
    }
    fn visit_identifier_reference(&mut self, name: &IdentifierReference<'a>) {
        self.0 |= name.name == "require";
    }
}

fn check_imports(source: &str, compiled: bool) -> Result<()> {
    let arena = Allocator::default();
    let ty = if compiled {
        SourceType::mjs()
    } else {
        SourceType::tsx()
    };
    let parsed = Parser::new(&arena, source, ty).parse();
    if let Some(error) = parsed.diagnostics.into_iter().next() {
        bail!("{}", error.render_with_source_code(source.to_owned()));
    }
    for name in parsed.module_record.requested_modules.keys() {
        // Only the local JSX transform may introduce the runtime helpers.
        ensure!(
            matches!(name.as_str(), "nsh" | "nsh/base") || (compiled && name.as_str() == "nsh:rt"),
            "App.tsx: unsupported import {name:?}; use only nsh and nsh/base"
        );
    }
    let mut unsupported = UnsupportedImport::default();
    unsupported.visit_program(&parsed.program);
    ensure!(
        parsed.module_record.dynamic_imports.is_empty() && !unsupported.0,
        "App.tsx: use static ES imports from nsh and nsh/base"
    );
    Ok(())
}

pub fn read_stdin() -> Result<String> {
    let mut source = String::new();
    io::stdin()
        .take(SOURCE_LIMIT as u64 + 1)
        .read_to_string(&mut source)?;
    ensure!(source.len() <= SOURCE_LIMIT, "App.tsx exceeds 1 MiB");
    Ok(source)
}

/// Compiles stdin without a project directory, asset resolver or module loader.
pub fn compile_stdin() -> Result<()> {
    let source = read_stdin()?;
    check_imports(&source, false)?;
    let js = nsh_bundler::compile_module("App.tsx", &source, &[nsh_base::registry().into()])
        .map_err(anyhow::Error::msg)?;
    check_imports(&js, true)?;
    io::stdout().write_all(js.as_bytes())?;
    Ok(())
}

/// Run the parser separately so even a compiler crash leaves the current view alive.
pub async fn compile(source: String) -> Result<Bundle> {
    ensure!(source.len() <= SOURCE_LIMIT, "App.tsx exceeds 1 MiB");
    let output = timeout(Duration::from_secs(10), async {
        let mut child = Command::new(std::env::current_exe()?)
            .arg("--compile")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        input.write_all(source.as_bytes()).await?;
        drop(input);
        child.wait_with_output().await
    })
    .await
    .context("App.tsx compilation timed out")??;
    ensure!(
        output.status.success(),
        "App.tsx ({}): {}",
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let mut caps = Capabilities::default();
    caps.host = ACTIONS.map(String::from).into();
    Ok(
        Bundle::source(String::from_utf8(output.stdout)?).with_policy(Policy {
            declared: Some(caps.clone()),
            granted: Some(caps),
            harden: true,
        }),
    )
}
