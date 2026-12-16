use std::cell::RefCell;

use napi::{Error, Result};
use napi_derive::napi;
use shell_highlight::Highlighter;

#[napi(object)]
pub struct SyntaxRun {
    /// 本段在原字符串中的结束位置（UTF-16，不含），起点为上一段的结束位置。
    pub end: u32,
    pub capture: String,
    /// 插值里的表达式保留外层字符串的字体样式。
    pub in_string: bool,
}

/// 返回按源码顺序连续覆盖整个输入的语法分组，嵌套表达式取最内层的分组。
#[napi]
pub fn highlight_input(
    #[napi(ts_arg_type = "'bash' | 'python'")] language: String,
    source: String,
) -> Result<Vec<SyntaxRun>> {
    thread_local! {
        static HIGHLIGHTER: RefCell<Highlighter> = RefCell::default();
    }
    let runs = HIGHLIGHTER
        .with_borrow_mut(|highlighter| highlighter.highlight(&language, &source))
        .map_err(Error::from_reason)?;
    let mut start = 0;
    let mut end = 0;
    Ok(runs
        .into_iter()
        .map(|run| {
            end += source[start..run.end].encode_utf16().count() as u32;
            start = run.end;
            SyntaxRun {
                end,
                capture: run.capture.into(),
                in_string: run.in_string,
            }
        })
        .collect())
}
