use std::{cell::RefCell, sync::OnceLock};

use napi::{Error, Result};
use napi_derive::napi;
use tree_sitter_highlight::{HighlightConfiguration, HighlightEvent, Highlighter};

#[napi(object)]
pub struct SyntaxRun {
    /// 本段在原字符串中的结束位置（UTF-16，不含），起点为上一段的结束位置。
    pub end: u32,
    pub capture: String,
    /// 插值里的表达式保留外层字符串的字体样式。
    pub in_string: bool,
}

fn configuration(language: &str) -> Result<&'static HighlightConfiguration> {
    type Config = OnceLock<std::result::Result<HighlightConfiguration, String>>;
    static BASH: Config = OnceLock::new();
    static PYTHON: Config = OnceLock::new();
    let (slot, grammar, base, extra) = match language {
        "bash" => (
            &BASH,
            tree_sitter_bash::LANGUAGE,
            "",
            include_str!("bash.scm"),
        ),
        "python" => (
            &PYTHON,
            tree_sitter_python::LANGUAGE,
            tree_sitter_python::HIGHLIGHTS_QUERY,
            include_str!("python.scm"),
        ),
        _ => return Err(Error::from_reason(format!("Unknown language: {language}"))),
    };
    slot.get_or_init(|| {
        let mut config = HighlightConfiguration::new(
            grammar.into(),
            language,
            &format!("{base}\n{extra}"),
            "",
            "",
        )
        .map_err(|e| e.to_string())?;
        let names: Vec<_> = config.names().iter().map(|name| name.to_string()).collect();
        config.configure(&names);
        Ok(config)
    })
    .as_ref()
    .map_err(|e| Error::from_reason(e.clone()))
}

/// 返回按源码顺序连续覆盖整个输入的语法分组，嵌套表达式取最内层的分组。
#[napi]
pub fn highlight_input(
    #[napi(ts_arg_type = "'bash' | 'python'")] language: String,
    source: String,
) -> Result<Vec<SyntaxRun>> {
    thread_local! {
        static HIGHLIGHTER: RefCell<Highlighter> = RefCell::new(Highlighter::new());
    }
    let config = configuration(&language)?;
    HIGHLIGHTER.with_borrow_mut(|highlighter| {
        let error = |e: tree_sitter_highlight::Error| Error::from_reason(e.to_string());
        let events = highlighter
            .highlight(config, source.as_bytes(), None, None, |_| None)
            .map_err(error)?;
        let mut captures = Vec::new();
        let mut runs = Vec::<SyntaxRun>::new();
        let mut offset = 0;
        for event in events {
            match event.map_err(error)? {
                HighlightEvent::HighlightStart(group) => captures.push(config.names()[group.0]),
                HighlightEvent::HighlightEnd => {
                    captures.pop();
                }
                HighlightEvent::Source { start, end } => {
                    offset += source[start..end].encode_utf16().count() as u32;
                    let in_string =
                        captures.contains(&"string") || captures.contains(&"string.documentation");
                    let capture = captures.last().copied().unwrap_or("none");
                    if let Some(last) = runs.last_mut()
                        && last.capture == capture
                        && last.in_string == in_string
                    {
                        last.end = offset;
                    } else {
                        runs.push(SyntaxRun {
                            capture: capture.to_owned(),
                            end: offset,
                            in_string,
                        });
                    }
                }
            }
        }
        Ok(runs)
    })
}
