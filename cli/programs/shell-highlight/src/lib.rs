use std::{cmp::Reverse, ops::Range, sync::OnceLock};

use tree_sitter::{Language, Parser, Query, QueryCursor, StreamingIterator};

mod bash;

type Span = (Range<usize>, &'static str);
type Result<T> = std::result::Result<T, String>;

pub struct SyntaxRun {
    /// 本段在原字符串中的结束位置（UTF-8 字节，不含），起点为上一段的结束位置。
    pub end: usize,
    pub capture: &'static str,
    /// 插值里的表达式保留外层字符串的字体样式。
    pub in_string: bool,
}

fn configuration(language: &str) -> Result<&'static (Language, Query)> {
    type Config = OnceLock<std::result::Result<(Language, Query), String>>;
    static BASH: Config = OnceLock::new();
    static COMMANDS: Config = OnceLock::new();
    static CSS: Config = OnceLock::new();
    static HTML: Config = OnceLock::new();
    static JAVASCRIPT: Config = OnceLock::new();
    static JSON: Config = OnceLock::new();
    static PYTHON: Config = OnceLock::new();
    static RUST: Config = OnceLock::new();
    static TYPESCRIPT: Config = OnceLock::new();
    static TSX: Config = OnceLock::new();
    static REGEX: Config = OnceLock::new();
    static BRE: Config = OnceLock::new();
    static ERE: Config = OnceLock::new();
    let (slot, grammar, queries): (&Config, _, &[&str]) = match language {
        "commands" => (
            &COMMANDS,
            tree_sitter_bash::LANGUAGE,
            &["(command) @bash.command"],
        ),
        "bash" => (
            &BASH,
            tree_sitter_bash::LANGUAGE,
            &[include_str!("bash.scm")],
        ),
        "css" => (
            &CSS,
            tree_sitter_css::LANGUAGE,
            &[tree_sitter_css::HIGHLIGHTS_QUERY],
        ),
        "html" => (
            &HTML,
            tree_sitter_html::LANGUAGE,
            &[tree_sitter_html::HIGHLIGHTS_QUERY],
        ),
        "javascript" => (
            &JAVASCRIPT,
            tree_sitter_javascript::LANGUAGE,
            &[
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_javascript::JSX_HIGHLIGHT_QUERY,
                include_str!("javascript.scm"),
                "(formal_parameters (identifier) @variable.parameter)",
            ],
        ),
        "typescript" => (
            &TYPESCRIPT,
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT,
            &[
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_typescript::HIGHLIGHTS_QUERY,
                include_str!("javascript.scm"),
                include_str!("typescript.scm"),
            ],
        ),
        "tsx" => (
            &TSX,
            tree_sitter_typescript::LANGUAGE_TSX,
            &[
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_typescript::HIGHLIGHTS_QUERY,
                tree_sitter_javascript::JSX_HIGHLIGHT_QUERY,
                include_str!("javascript.scm"),
                include_str!("typescript.scm"),
            ],
        ),
        "json" => (
            &JSON,
            tree_sitter_json::LANGUAGE,
            &[tree_sitter_json::HIGHLIGHTS_QUERY, include_str!("json.scm")],
        ),
        "python" => (
            &PYTHON,
            tree_sitter_python::LANGUAGE,
            &[
                tree_sitter_python::HIGHLIGHTS_QUERY,
                include_str!("python.scm"),
            ],
        ),
        "rust" => (
            &RUST,
            tree_sitter_rust::LANGUAGE,
            &[tree_sitter_rust::HIGHLIGHTS_QUERY],
        ),
        "regex" => (
            &REGEX,
            tree_sitter_regex::LANGUAGE,
            &[include_str!("regex.scm"), include_str!("regex-perl.scm")],
        ),
        "bre" => (
            &BRE,
            tree_sitter_regex::LANGUAGE,
            &[include_str!("regex.scm"), include_str!("bre.scm")],
        ),
        "ere" => (
            &ERE,
            tree_sitter_regex::LANGUAGE,
            &[include_str!("regex.scm")],
        ),
        _ => return Err(format!("Unknown language: {language}")),
    };
    slot.get_or_init(|| {
        let grammar = grammar.into();
        let query = Query::new(&grammar, &queries.join("\n")).map_err(|e| e.to_string())?;
        Ok((grammar, query))
    })
    .as_ref()
    .map_err(Clone::clone)
}

#[derive(Default)]
pub struct Highlighter {
    parser: Parser,
    cursor: QueryCursor,
}

impl Highlighter {
    pub fn highlight(&mut self, language: &str, source: &str) -> Result<Vec<SyntaxRun>> {
        let mut runs = Vec::new();
        self.render(language, source, false, &mut runs)?;
        Ok(runs)
    }

    /// 仅补充命令参数与内嵌语言，保留 ZLE 已有的 Shell 高亮。
    pub fn commands(&mut self, source: &str, grep_is_rg: bool) -> Result<Vec<SyntaxRun>> {
        let mut runs = Vec::new();
        self.render("commands", source, grep_is_rg, &mut runs)?;
        Ok(runs)
    }

    fn spans(&mut self, language: &str, source: &str, grep_is_rg: bool) -> Result<Vec<Span>> {
        let (grammar, query) = configuration(language)?;
        self.parser
            .set_language(grammar)
            .map_err(|e| e.to_string())?;
        let mut tree = self.parser.parse(source, None).ok_or("Parsing cancelled")?;
        let original_len = source.len();
        let completed;
        let source = if tree.root_node().has_error()
            && (language == "commands" || (language == "bash" && source.contains("<<")))
            && let Some(suffix) = bash::unfinished_quote(tree.root_node(), source).or_else(|| {
                // heredoc 词法分析器读到换行才会交出正在编辑的这一行。
                (source.contains("<<") && !source.ends_with('\n')).then_some('\n')
            }) {
            completed = format!("{source}{suffix}");
            tree = self
                .parser
                .parse(&completed, None)
                .ok_or("Parsing cancelled")?;
            &completed
        } else {
            source
        };
        let mut captures = self
            .cursor
            .captures(query, tree.root_node(), source.as_bytes());
        let mut spans = Vec::new();
        let mut arguments = Vec::new();
        while let Some((m, i)) = captures.next() {
            let capture = m.captures()[*i];
            let name = query.capture_names()[capture.index as usize];
            if name == "bash.command" {
                bash::command(capture.node, source, &mut arguments, grep_is_rg);
            } else if !name.starts_with('_') {
                spans.push((capture.node.byte_range(), name));
            }
        }
        if !arguments.is_empty() {
            // 外层先入栈；同一区间保留查询顺序，最后由命令语义覆盖通用样式。
            spans.extend(arguments);
            spans.sort_by_key(|(range, _)| (range.start, Reverse(range.end)));
        }
        if source.len() != original_len {
            spans.retain_mut(|(range, _)| {
                range.end = range.end.min(original_len);
                range.start < range.end
            });
        }
        Ok(spans)
    }

    fn render(
        &mut self,
        language: &str,
        source: &str,
        grep_is_rg: bool,
        runs: &mut Vec<SyntaxRun>,
    ) -> Result<()> {
        let mut spans = self.spans(language, source, grep_is_rg)?;
        spans.push((source.len()..source.len(), "none"));
        let mut stack = Vec::new();
        let mut pos = 0;
        let mut spans = spans.into_iter().peekable();
        while let Some((range, name)) = spans.next() {
            if range.start < pos || spans.peek().is_some_and(|(next, _)| next == &range) {
                continue;
            }
            while let Some(&(end, _)) = stack.last()
                && end <= range.start
            {
                append(runs, &source[pos..end], &stack);
                pos = end;
                stack.pop();
            }
            append(runs, &source[pos..range.start], &stack);
            pos = range.start;
            if let Some(inner) = name.strip_prefix("embedded.") {
                let input = &source[range.clone()];
                let prefix = &source[..range.start];
                let double_quoted = prefix.ends_with('"');
                let bare_pattern =
                    matches!(inner, "regex" | "bre" | "ere") && !prefix.ends_with(['\'', '"']);
                if (double_quoted || bare_pattern) && input.contains('\\') {
                    self.escaped(inner, input, double_quoted, runs)?;
                } else {
                    self.render(inner, input, false, runs)?;
                }
                pos = range.end;
                // -efoo[ab] 的模式从一个 Bash word 内部开始，可能跨过其后的多个 word。
                while stack.last().is_some_and(|&(end, _)| end <= pos) {
                    stack.pop();
                }
            } else {
                stack.push((range.end, name));
            }
        }
        Ok(())
    }

    fn escaped(
        &mut self,
        language: &str,
        input: &str,
        double_quoted: bool,
        runs: &mut Vec<SyntaxRun>,
    ) -> Result<()> {
        let (code, offsets) = bash::unquote(input, double_quoted);
        let nested = self.highlight(language, &code)?;
        let base = runs.last().map_or(0, |run| run.end);
        if nested.is_empty() {
            append(runs, input, &[(input.len(), "string")]);
        }
        for mut run in nested {
            run.end = base + offsets[run.end];
            runs.push(run);
        }
        Ok(())
    }
}

fn append(runs: &mut Vec<SyntaxRun>, text: &str, stack: &[(usize, &'static str)]) {
    if text.is_empty() {
        return;
    }
    let capture = stack.last().map_or("none", |&(_, name)| name);
    let in_string = stack
        .iter()
        .any(|&(_, name)| matches!(name, "string" | "string.documentation"));
    let end = runs.last().map_or(0, |run| run.end) + text.len();
    if let Some(last) = runs.last_mut()
        && last.capture == capture
        && last.in_string == in_string
    {
        last.end = end;
    } else {
        runs.push(SyntaxRun {
            end,
            capture,
            in_string,
        });
    }
}
