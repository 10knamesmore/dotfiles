use tree_sitter::Node;

use super::{Span, argument, is_option, quoted_input};

enum Value {
    Pattern,
    File,
    Other,
}

fn takes_value(rg: bool, name: &str) -> bool {
    match name {
        "A" | "B" | "C" | "m" | "after-context" | "before-context" | "context" | "max-count"
        | "context-separator" => true,
        "d" => true,
        "D" | "devices" | "directories" | "include" | "include-dir" | "exclude" | "exclude-dir"
        | "exclude-from" | "binary-files" | "label" => !rg,
        "g" | "t" | "T" | "r" | "E" | "M" | "j" => rg,
        "glob" | "iglob" | "type" | "type-not" | "type-add" | "type-clear" | "ignore-file"
        | "max-filesize" | "max-depth" => rg,
        "encoding" | "threads" | "pre" | "pre-glob" | "engine" | "dfa-size-limit"
        | "regex-size-limit" => rg,
        "replace" | "color" | "colors" | "sort" | "sortr" | "max-columns" => rg,
        "path-separator"
        | "field-match-separator"
        | "field-context-separator"
        | "hostname-bin"
        | "hyperlink-format" => rg,
        _ => false,
    }
}

pub(super) fn arguments<'tree>(
    program: &str,
    mut args: impl Iterator<Item = Node<'tree>>,
    source: &str,
    spans: &mut Vec<Span>,
) {
    let rg = program == "rg";
    let mut syntax = match program {
        "grep" => Some("embedded.bre"),
        "egrep" => Some("embedded.ere"),
        "fgrep" => None,
        _ => Some("embedded.regex"),
    };
    let mut explicit = false;
    let mut files_only = false;
    let mut patterns = Vec::new();
    let mut first = None;
    let mut options = true;

    // -F 可以出现在模式之后；-e 或 -f 会让所有位置参数都变为搜索路径。
    let mut flag = |name: &str| {
        match name {
            "F" | "fixed-strings" => syntax = None,
            "no-fixed-strings" if rg => syntax = Some("embedded.regex"),
            "G" | "basic-regexp" if !rg => syntax = Some("embedded.bre"),
            "E" | "extended-regexp" if !rg => syntax = Some("embedded.ere"),
            "P" | "perl-regexp" if !rg => syntax = Some("embedded.regex"),
            "files" | "type-list" if rg => files_only = true,
            "e" | "regexp" => return Some(Value::Pattern),
            "f" | "file" => return Some(Value::File),
            _ if takes_value(rg, name) => return Some(Value::Other),
            _ => {}
        }
        None
    };
    while let Some(arg) = args.next() {
        let text = &source[arg.byte_range()];
        if options && text == "--" {
            spans.push((arg.byte_range(), "punctuation.delimiter"));
            options = false;
            continue;
        }
        let special = if rg {
            text.starts_with("-0") || text.starts_with("-.")
        } else {
            text.strip_prefix('-')
                .is_some_and(|s| s.parse::<u32>().is_ok())
        };
        if !options || !(is_option(text) || special) {
            if first.is_none() {
                first = Some(arg);
            } else {
                argument(arg, source, "string.special.path", spans);
            }
            continue;
        }

        // 短选项可以合并；第一个需要值的选项消费余下的文本或下一个参数。
        let value = if let Some(long) = text.strip_prefix("--") {
            let name = long.split('=').next().unwrap();
            flag(name).map(|kind| (kind, 2 + name.len()))
        } else {
            text[1..].char_indices().find_map(|(i, ch)| {
                let end = 1 + i + ch.len_utf8();
                flag(&text[1 + i..end]).map(|kind| (kind, end))
            })
        };
        let Some((kind, prefix)) = value else {
            if special {
                spans.push((arg.byte_range(), "option"));
            } else {
                argument(arg, source, "option", spans);
            }
            continue;
        };
        if matches!(kind, Value::Pattern | Value::File) {
            explicit = true;
        }
        let end = arg.start_byte() + prefix;
        spans.push((arg.start_byte()..end, "option"));
        let (value, start) = if prefix == text.len() {
            let Some(next) = args.next() else { break };
            (next, next.start_byte())
        } else if text.starts_with("--") || rg && text[prefix..].starts_with('=') {
            spans.push((end..end + 1, "operator"));
            (arg, end + 1)
        } else {
            (arg, end)
        };
        match kind {
            Value::Pattern => patterns.push((value, start)),
            Value::File | Value::Other => {
                let role = if matches!(kind, Value::File) {
                    "string.special.path"
                } else {
                    "option.value"
                };
                if start == value.start_byte() {
                    argument(value, source, role, spans);
                } else if value.kind() == "word" && start < value.end_byte() {
                    spans.push((
                        start..value.end_byte(),
                        super::value_role(&source[start..value.end_byte()], role),
                    ));
                }
            }
        }
    }
    if let Some(arg) = first {
        if explicit || files_only {
            argument(arg, source, "string.special.path", spans);
        } else {
            patterns.push((arg, arg.start_byte()));
        }
    }
    if !files_only && let Some(language) = syntax {
        for (arg, start) in patterns {
            pattern(arg, start, language, spans);
        }
    }
}

fn pattern(arg: Node, start: usize, language: &'static str, spans: &mut Vec<Span>) {
    let end = arg.end_byte();
    if start >= end || arg.has_error() {
        return;
    }
    let literal = if arg.kind() == "concatenation" {
        let mut cursor = arg.walk();
        let mut parts = arg
            .children(&mut cursor)
            .filter(|part| part.end_byte() > start);
        let Some(first) = parts.next() else { return };
        if first.start_byte() == start && first.end_byte() == end {
            first
        } else if std::iter::once(first)
            .chain(parts)
            .all(|part| matches!(part.kind(), "word" | "number" | "$"))
        {
            spans.push((start..end, language));
            return;
        } else {
            return;
        }
    } else {
        arg
    };
    match literal.kind() {
        "word" | "number" => spans.push((start..end, language)),
        "raw_string" | "string" => quoted_input(literal, language, spans),
        _ => {}
    }
}
