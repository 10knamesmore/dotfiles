use std::io::{self, BufRead, Write};

use shell_highlight::Highlighter;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("zsh") {
        return Err("usage: shell-highlight zsh".into());
    }
    let mut highlighter = Highlighter::default();
    let mut output = io::BufWriter::new(io::stdout().lock());
    // 每帧首字节标记 grep 是否为 rg 的别名，随后是以 NUL 结尾的多行命令。
    for frame in io::stdin().lock().split(0) {
        let frame = frame?;
        let Some((&alias, bytes)) = frame.split_first() else {
            continue;
        };
        let source = std::str::from_utf8(bytes)?;
        let mut start = 0;
        let mut pos = 0;
        for run in highlighter.commands(source, alias == b'1')? {
            let text = &source[start..run.end];
            let end = pos + text.chars().count();
            if run.capture != "none" && !text.trim().is_empty() {
                write!(output, "{pos} {end} {};", run.capture)?;
            }
            pos = end;
            start = run.end;
        }
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}
