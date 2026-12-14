//! 批量模糊匹配：一次预处理多个字段，按查询返回全部命中。
//!
//! 匹配由 [nucleo-matcher] 完成，配置固定在 `AtomKind::Fuzzy`、忽略大小写、
//! 智能 Unicode 归一化，不解析 `!`、`^`、`$`、`'` 等模式语法。查询的每个字符
//! 必须按顺序出现在字段中，空格也按普通字符参与匹配。
//!
//! 字段在构造时转成 [`Utf32String`]，因此重复查询不必重新切分文本。命中位置
//! 是字素簇下标，每个字素簇按它的首个码点参与匹配。调用方要用同样的方式切分
//! 原文（例如 `Intl.Segmenter`）才能把这些下标还原成文本片段。
//!
//! [nucleo-matcher]: https://docs.rs/nucleo-matcher/0.3.1/nucleo_matcher/

use napi_derive::napi;
use nucleo_matcher::{
    Config, Matcher, Utf32String,
    pattern::{Atom, AtomKind, CaseMatching, Normalization},
};

pub(crate) fn atom(query: &str) -> Atom {
    Atom::new(
        query,
        CaseMatching::Ignore,
        Normalization::Smart,
        AtomKind::Fuzzy,
        false,
    )
}

/// 一个匹配到的字段。
#[napi(object)]
pub struct FuzzyMatch {
    /// 命中的字段在构造 `FuzzyMatcher` 时 `fields` 数组中的下标。
    pub index: u32,
    /// 匹配质量，越大越好，可与其他字段的分数直接比较。
    pub score: u32,
    /// 命中的字素簇下标，升序。
    pub positions: Vec<u32>,
}

/// 固定字段列表上的模糊匹配器。
#[napi]
pub struct FuzzyMatcher {
    fields: Vec<Utf32String>,
    matcher: Matcher,
}

#[napi]
impl FuzzyMatcher {
    /// 预处理字段列表，之后对同一批字段反复调用 `find`。
    #[napi(constructor)]
    pub fn new(fields: Vec<String>) -> Self {
        Self {
            fields: fields.into_iter().map(Utf32String::from).collect(),
            matcher: Matcher::new(Config::DEFAULT),
        }
    }

    /// 返回所有匹配 `query` 的字段，顺序与分数无关，由调用方排序。
    ///
    /// 空查询命中全部字段，分数为 0，`positions` 为空。
    #[napi]
    pub fn find(&mut self, query: String) -> Vec<FuzzyMatch> {
        let atom = atom(&query);
        self.fields
            .iter()
            .enumerate()
            .filter_map(|(index, field)| {
                let mut positions = Vec::new();
                let score = atom.indices(field.slice(..), &mut self.matcher, &mut positions)?;
                positions.sort_unstable();
                Some(FuzzyMatch {
                    index: index as u32,
                    score: u32::from(score),
                    positions,
                })
            })
            .collect()
    }
}
