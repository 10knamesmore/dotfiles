use tree_sitter::Node;

use super::Span;

mod search;

// 输入到一半时，未闭合的单引号可能是 command 外的 ERROR，双引号则可能只缺结束符。
pub(super) fn unfinished_quote(mut node: Node, source: &str) -> Option<char> {
    while node.has_error() {
        if node.is_missing() && node.kind() == "\"" {
            return Some('"');
        }
        if node.is_error()
            && let Some(quote @ ('\'' | '"')) =
                source[node.byte_range()].trim_start().chars().next()
        {
            return Some(quote);
        }
        node = node.child(node.child_count().checked_sub(1)?)?;
    }
    None
}

pub(super) fn command(node: Node, source: &str, spans: &mut Vec<Span>, grep_is_rg: bool) {
    let Some(name) = node.child_by_field_name("name") else {
        return;
    };
    let word = &source[name.byte_range()];
    let mut program = if grep_is_rg && word == "grep" {
        "rg"
    } else {
        basename(word.trim_start_matches('\\'))
    };
    let mut cursor = node.walk();
    let mut args = node.children_by_field_name("argument", &mut cursor);
    let mut options = true;
    let mut subcommand = "";
    let mut positional = 0;
    let mut stdin_script = true;
    loop {
        if matches!(program, "rg" | "grep" | "egrep" | "fgrep") {
            search::arguments(program, args, source, spans);
            break;
        }
        let Some(arg) = args.next() else { break };
        let text = &source[arg.byte_range()];
        if options && text == "--" {
            spans.push((arg.byte_range(), "punctuation.delimiter"));
            options = false;
            continue;
        }
        if options && is_option(text) {
            argument(arg, source, "option", spans);
            if stdin_script
                && positional == 0
                && let Some(language) = interpreter(program)
            {
                let inline = match language {
                    "embedded.javascript" => matches!(
                        text.split_once('=').map_or(text, |(flag, _)| flag),
                        "-e" | "--eval" | "-p" | "--print" | "-pe"
                    ),
                    _ => !text.starts_with("--") && text.ends_with('c'),
                };
                if inline {
                    let script = if let Some((flag, _)) = text.split_once('=') {
                        arg.named_child(1).filter(|value| {
                            value.start_byte() == arg.start_byte() + flag.len() + 1
                                && value.end_byte() == arg.end_byte()
                        })
                    } else {
                        args.next()
                    };
                    if let Some(script) = script {
                        quoted_input(script, language, spans);
                    }
                    stdin_script = false;
                    continue;
                }
                if language == "embedded.python" && text == "-m" {
                    stdin_script = false;
                    if let Some(module) = args.next() {
                        let name = &source[module.byte_range()];
                        argument(module, source, "module", spans);
                        if has_subcommands(name) {
                            program = name;
                        }
                    }
                    continue;
                }
            }
            if takes_value(program, subcommand, text)
                && let Some(value) = args.next()
            {
                argument(value, source, "option.value", spans);
            }
            continue;
        }
        if matches!(program, "env" | "sudo" | "command" | "exec") {
            if text.contains('=') {
                continue;
            }
            program = basename(text);
            argument(arg, source, "function.call", spans);
            options = true;
            continue;
        }
        if options && subcommand.is_empty() && has_subcommands(program) {
            subcommand = text;
            argument(arg, source, "subcommand", spans);
            continue;
        }
        if positional == 0 && text != "-" {
            stdin_script = false;
        }
        let role = match (program, subcommand, positional) {
            ("git", "push" | "pull" | "fetch", 0) => "git.remote",
            ("git", "push" | "pull" | "fetch", _) => "git.ref",
            ("git", "add" | "rm" | "restore" | "mv", _) => "string.special.path",
            _ => "variable.parameter",
        };
        argument(arg, source, role, spans);
        positional += 1;
    }
    let stdin = if stdin_script {
        interpreter(program)
    } else {
        None
    };
    heredoc(node, source, stdin, spans);
}

fn basename(name: &str) -> &str {
    name.rsplit('/').next().unwrap()
}

fn has_subcommands(program: &str) -> bool {
    [
        "git",
        "gh",
        "cargo",
        "rustup",
        "npm",
        "pnpm",
        "yarn",
        "bun",
        "uv",
        "pip",
        "pip3",
        "docker",
        "podman",
        "kubectl",
        "brew",
        "go",
        "systemctl",
    ]
    .contains(&program)
}

fn takes_value(program: &str, subcommand: &str, option: &str) -> bool {
    let flags: &[&str] = match (program, subcommand) {
        ("git", "") => &[
            "-C",
            "-c",
            "--git-dir",
            "--work-tree",
            "--namespace",
            "--config-env",
        ],
        ("git", "log" | "rev-list") => &["-n", "--max-count", "--author", "--since", "--until"],
        ("git", "commit" | "merge" | "tag") => &["-m", "--message", "-F", "--file"],
        ("git", "pull" | "fetch" | "clone") => &["--depth", "--deepen", "-j", "--jobs"],
        ("git", "push") => &["-o", "--push-option"],
        ("pnpm" | "npm" | "yarn", _) => &[
            "-C",
            "--dir",
            "--cwd",
            "--prefix",
            "-F",
            "--filter",
            "--workspace",
        ],
        ("cargo", _) => &[
            "-p",
            "--package",
            "--features",
            "--target",
            "--manifest-path",
            "--config",
        ],
        ("docker" | "podman", "") => &["-H", "--host", "--context", "--config"],
        ("kubectl", _) => &["-n", "--namespace", "--context", "--kubeconfig"],
        ("node" | "nodejs", _) => &["--input-type", "-r", "--require", "--import", "--loader"],
        ("uv", _) => &["--directory", "--project", "--python"],
        ("env", _) => &["-u", "--unset", "-C", "--chdir"],
        ("sudo", _) => &["-u", "--user", "-g", "--group", "-h", "--host"],
        _ => &[],
    };
    flags.contains(&option)
}

fn is_option(text: &str) -> bool {
    let name = text.strip_prefix("--").or_else(|| text.strip_prefix('-'));
    name.is_some_and(|s| s.starts_with(|c: char| c.is_ascii_alphabetic()))
}

fn argument(arg: Node, source: &str, role: &'static str, spans: &mut Vec<Span>) {
    let text = &source[arg.byte_range()];
    let bracket_glob = text.contains('[') && text.contains(']');
    let mut word = |node: Node| {
        let range = node.byte_range();
        let part = &source[range.clone()];
        if role == "option" && range.start == arg.start_byte() {
            if let Some((key, value)) = part.split_once('=') {
                let eq = range.start + key.len();
                spans.push((range.start..eq, "option"));
                spans.push((eq..eq + 1, "operator"));
                if !value.is_empty() {
                    spans.push((eq + 1..range.end, value_role(value, "option.value")));
                }
            } else {
                spans.push((range, "option"));
            }
        } else {
            let capture = match role {
                "option" => value_role(part, "option.value"),
                "variable.parameter" | "string.special.path" if bracket_glob => "glob",
                _ => value_role(part, role),
            };
            if capture != "variable.parameter" {
                spans.push((range, capture));
            }
        }
    };
    match arg.kind() {
        "word" => word(arg),
        "concatenation" => {
            for child in arg
                .named_children(&mut arg.walk())
                .filter(|n| n.kind() == "word")
            {
                word(child);
            }
        }
        _ => {}
    }
}

fn value_role(text: &str, role: &'static str) -> &'static str {
    if matches!(
        role,
        "variable.parameter" | "option.value" | "string.special.path"
    ) {
        if text.contains(['*', '?']) {
            return "glob";
        }
        if matches!(text, "." | ".." | "~")
            || text.contains('/') && !text.starts_with('@') && !text.contains("://")
        {
            return "string.special.path";
        }
        if role != "string.special.path" && text.parse::<f64>().is_ok_and(f64::is_finite) {
            return "number";
        }
    }
    role
}

fn interpreter(program: &str) -> Option<&'static str> {
    match program {
        "bash" | "sh" | "zsh" => Some("embedded.bash"),
        "node" | "nodejs" => Some("embedded.javascript"),
        name if name
            .strip_prefix("python")
            .is_some_and(|suffix| suffix.bytes().all(|b| b.is_ascii_digit() || b == b'.')) =>
        {
            Some("embedded.python")
        }
        _ => None,
    }
}

fn quoted_input(arg: Node, language: &'static str, spans: &mut Vec<Span>) {
    if matches!(arg.kind(), "raw_string" | "string")
        && arg.byte_range().len() > 2
        && !arg.has_error()
        && (language == "embedded.bash" || !has_shell_expansion(arg))
    {
        spans.push((arg.start_byte() + 1..arg.end_byte() - 1, language));
    }
}

fn has_shell_expansion(node: Node) -> bool {
    node.named_children(&mut node.walk()).any(|child| {
        matches!(
            child.kind(),
            "simple_expansion" | "expansion" | "command_substitution" | "arithmetic_expansion"
        )
    })
}

/// 还原 Bash 传给命令的参数，并记录每个字节边界在原文中的位置。
pub(super) fn unquote(input: &str, double_quoted: bool) -> (String, Vec<usize>) {
    let mut code = String::new();
    let mut offsets = vec![0];
    let mut pos = 0;
    let mut chars = input.chars().peekable();
    while let Some(mut ch) = chars.next() {
        if ch == '\\'
            && chars
                .peek()
                .is_some_and(|c| !double_quoted || matches!(c, '"' | '\\' | '$' | '`' | '\n'))
        {
            pos += 1;
            ch = chars.next().unwrap();
            if ch == '\n' {
                pos += 1;
                *offsets.last_mut().unwrap() = pos;
                continue;
            }
        }
        code.push(ch);
        for _ in 0..ch.len_utf8() {
            pos += 1;
            offsets.push(pos);
        }
    }
    (code, offsets)
}

fn heredoc_language(name: &str) -> Option<&'static str> {
    match name.to_ascii_lowercase().as_str() {
        "sh" | "bash" | "zsh" => Some("embedded.bash"),
        "js" | "jsx" | "mjs" | "cjs" | "javascript" => Some("embedded.javascript"),
        "ts" | "mts" | "cts" | "typescript" => Some("embedded.typescript"),
        "tsx" => Some("embedded.tsx"),
        "py" | "python" => Some("embedded.python"),
        "json" => Some("embedded.json"),
        "css" => Some("embedded.css"),
        "html" | "htm" => Some("embedded.html"),
        "rs" | "rust" => Some("embedded.rust"),
        _ => None,
    }
}

fn output_language(nodes: [Node; 3], source: &str) -> Option<&'static str> {
    // `>file` 在命令前、<< 前、<< 后分别属于 command、redirected_statement、heredoc_redirect。
    let mut output = None;
    for node in nodes {
        for redirect in node.children_by_field_name("redirect", &mut node.walk()) {
            if redirect.kind() != "file_redirect" {
                continue;
            }
            let descriptor = redirect.child_by_field_name("descriptor");
            if descriptor.is_some_and(|fd| &source[fd.byte_range()] != "1") {
                continue;
            }
            let op = redirect.child(u32::from(descriptor.is_some()))?;
            if matches!(op.kind(), ">" | ">>" | ">|" | "&>" | "&>>" | ">&") {
                output = redirect.child_by_field_name("destination");
            }
        }
    }
    let path = source[output?.byte_range()].trim_matches(['\'', '"']);
    heredoc_language(path.rsplit_once('.')?.1)
}

fn heredoc(command: Node, source: &str, stdin: Option<&'static str>, spans: &mut Vec<Span>) {
    let Some(mut parent) = command.parent() else {
        return;
    };
    if parent.kind() == "pipeline" && command.next_named_sibling().is_none() {
        let Some(statement) = parent.parent() else {
            return;
        };
        parent = statement;
    }
    if parent.kind() != "redirected_statement" {
        return;
    }
    for redirect in parent.children_by_field_name("redirect", &mut parent.walk()) {
        if redirect.kind() != "heredoc_redirect" {
            continue;
        }
        let mut cursor = redirect.walk();
        let mut children = redirect.named_children(&mut cursor);
        let marker = children.find(|n| n.kind() == "heredoc_start");
        let language = marker
            .and_then(|n| heredoc_language(source[n.byte_range()].trim_matches(['\'', '"', '\\'])))
            .or_else(|| output_language([command, parent, redirect], source))
            .or(stdin);
        if let Some(language) = language
            && let Some(body) = children.find(|n| n.kind() == "heredoc_body")
            && (language != "embedded.python" || !has_shell_expansion(body))
        {
            spans.push((body.byte_range(), language));
        }
    }
}
