//! 项目搜索。Worker 独占一份索引，交替追加命令输出、分批评分和读取当前窗口。

mod input;
mod storage;

use crate::fuzzy::atom;
use input::Input;
use napi::Result;
use napi_derive::napi;
use nucleo_matcher::{Config, Matcher, Utf32Str, chars, pattern::Atom};
use std::{cmp::Reverse, collections::BTreeMap, ops::Range};
use storage::Column;

#[napi(object)]
pub struct ProjectFocus {
    pub path: String,
    pub line: Option<u32>,
}

#[napi(object)]
pub struct ProjectHit {
    pub path: String,
    pub line: Option<u32>,
    pub text: String,
    /// 原文中的字素簇下标，从 0 开始。
    pub positions: Vec<u32>,
}

#[napi(object)]
pub struct ProjectWindow {
    pub start: u32,
    pub count: u32,
    pub hits: Vec<ProjectHit>,
    pub focus: Option<u32>,
}

// 与 FuzzyMatcher 的 Utf32String::from 一样，非 ASCII 原文始终按字素簇处理。
fn field<'a>(text: &'a str, scratch: &'a mut Vec<char>) -> Utf32Str<'a> {
    if text.is_ascii() {
        Utf32Str::Ascii(text.as_bytes())
    } else {
        scratch.clear();
        scratch.extend(chars::graphemes(text));
        Utf32Str::Unicode(scratch)
    }
}

fn rank(text: &str, lower: &str) -> u8 {
    let (prefix, exact) = if text.is_ascii() {
        let prefix = text
            .get(..lower.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(lower));
        (prefix, text.len() == lower.len())
    } else {
        let text = text.to_lowercase();
        (text.starts_with(lower), text.len() == lower.len())
    };
    if !prefix {
        0
    } else if exact {
        2
    } else {
        1
    }
}

struct Search {
    query: String,
    lower: String,
    atom: Atom,
    matcher: Matcher,
    scratch: Vec<char>,
    // 同分组内按扫描顺序追加，流式更新时已有结果无需重排。
    groups: BTreeMap<Reverse<(u8, u16)>, Column<u32, 16384>>,
    budget: usize,
    count: usize,
    candidates: std::vec::IntoIter<u32>,
    cursor: usize,
}

impl Search {
    fn new(query: String, previous: Option<Self>) -> Self {
        let mut candidates = Vec::new();
        let mut cursor = 0;
        // 只收窄较小的命中集。ASCII 追加不会重组末尾字素簇或改变 Smart 归一化。
        if let Some(old) = previous
            && old.candidates.len() == 0
            && old.count <= 65536
            && query.is_ascii()
            && query.starts_with(&old.query)
        {
            for group in old.groups.values() {
                candidates.extend((0..group.len()).map(|i| group.get(i)));
            }
            candidates.sort_unstable();
            cursor = old.cursor;
        }
        Self {
            lower: query.to_lowercase(),
            atom: atom(&query),
            query,
            matcher: Matcher::new(Config::DEFAULT),
            scratch: Vec::new(),
            groups: BTreeMap::new(),
            budget: 8 << 20,
            count: 0,
            candidates: candidates.into_iter(),
            cursor,
        }
    }

    fn advance(&mut self, input: &Input, limit: u32) -> Result<bool> {
        for _ in 0..limit {
            let id = if let Some(id) = self.candidates.next() {
                id as usize
            } else if self.cursor < input.len() {
                self.cursor += 1;
                self.cursor - 1
            } else {
                return Ok(true);
            };
            let text = input.text(id);
            if let Some(score) = self
                .atom
                .score(field(text, &mut self.scratch), &mut self.matcher)
            {
                self.groups
                    .entry(Reverse((rank(text, &self.lower), score)))
                    .or_default()
                    .push(id as u32, &mut self.budget)?;
                self.count += 1;
            }
        }
        Ok(self.candidates.len() == 0 && self.cursor == input.len())
    }

    fn locate(&self, range: Range<usize>) -> Option<usize> {
        let mut base = 0;
        for group in self.groups.values() {
            let index = group.partition(group.len(), |id| (id as usize) < range.start);
            if index < group.len() && (group.get(index) as usize) < range.end {
                return Some(base + index);
            }
            base += group.len();
        }
        None
    }

    fn window(&self, mut start: usize, size: usize) -> Vec<usize> {
        let mut ids = Vec::new();
        for group in self.groups.values() {
            if start < group.len() {
                let end = group.len().min(start + size - ids.len());
                ids.extend((start..end).map(|i| group.get(i) as usize));
                if ids.len() == size {
                    break;
                }
            }
            start = start.saturating_sub(group.len());
        }
        ids
    }
}

#[napi]
pub struct ProjectIndex {
    input: Input,
    search: Option<Search>,
}

#[napi]
impl ProjectIndex {
    #[napi(constructor)]
    pub fn new(grep: bool) -> Self {
        Self {
            input: Input::new(grep),
            search: None,
        }
    }

    /// 追加 fd -0 或 rg --heading -0 -n 的任意一段标准输出。
    #[napi]
    pub fn append(&mut self, bytes: &[u8]) -> Result<()> {
        Ok(self.input.append(bytes)?)
    }

    /// 在命令成功结束后提交最后一个文件。
    #[napi]
    pub fn finish(&mut self) -> Result<()> {
        Ok(self.input.finish()?)
    }

    #[napi]
    pub fn query(&mut self, query: String) {
        if query.is_empty() {
            self.search = None;
        } else if self.search.as_ref().is_none_or(|s| s.query != query) {
            self.search = Some(Search::new(query, self.search.take()));
        }
    }

    /// 最多评分 limit 条记录，返回是否已处理完当前可见的数据。
    #[napi]
    pub fn advance(&mut self, limit: u32) -> Result<bool> {
        match &mut self.search {
            Some(search) => search.advance(&self.input, limit),
            None => Ok(true),
        }
    }

    /// start 和 focus 都是绝对下标。空查询直接使用输入顺序。
    #[napi]
    pub fn page(&mut self, start: u32, size: u32, focus: Option<ProjectFocus>) -> ProjectWindow {
        let count = self.search.as_ref().map_or(self.input.len(), |s| s.count);
        let focus = focus
            .and_then(|f| self.input.locate(&f.path, f.line))
            .and_then(|range| match &self.search {
                Some(s) => s.locate(range),
                None => Some(range.start),
            });
        let size = (size as usize).max(1);
        let mut start = (start as usize).min(count.saturating_sub(size));
        if let Some(index) = focus
            && !(start..start + size).contains(&index)
        {
            start = index
                .saturating_sub(size / 2)
                .min(count.saturating_sub(size));
        }
        let ids = match &self.search {
            Some(s) => s.window(start, size),
            None => (start..count.min(start + size)).collect(),
        };
        let hits = ids
            .into_iter()
            .map(|id| {
                let (path, line) = self.input.source(id);
                let text = self.input.text(id);
                let mut positions = Vec::new();
                if let Some(s) = &mut self.search {
                    s.atom
                        .indices(field(text, &mut s.scratch), &mut s.matcher, &mut positions);
                    positions.sort_unstable();
                }
                ProjectHit {
                    path: path.to_owned(),
                    line,
                    text: text.to_owned(),
                    positions,
                }
            })
            .collect();
        ProjectWindow {
            start: start as u32,
            count: count as u32,
            hits,
            focus: focus.map(|n| n as u32),
        }
    }

    /// 立即释放索引和临时文件映射，无需等待 JS 垃圾回收。
    #[napi]
    pub fn clear(&mut self) {
        *self = Self::new(false);
    }
}
