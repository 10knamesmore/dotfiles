use super::storage::Column;
use bytemuck::{Pod, Zeroable};
use memchr::memchr;
use std::io;
use std::ops::Range;

const MAX_LINE: usize = 4096;
const INDEX_BYTES: usize = 64 << 20;

#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Row {
    text: u64,
    path: u32,
    line: u32,
}

// rg 可能在输出多行后才发现 NUL。读到文件边界才能把该文件的行交给查询。
struct PendingFile {
    name: String,
    checkpoint: usize,
    binary: bool,
}

pub(super) struct Input {
    grep: bool,
    budget: usize,
    strings: Column<u8, { 1 << 20 }>,
    paths: Column<u64, 65536>,
    rows: Column<Row, 65536>,
    visible: usize,
    file: Option<PendingFile>,
    partial: Vec<u8>,
    oversized: bool,
}

impl Input {
    pub fn new(grep: bool) -> Self {
        Self {
            grep,
            budget: INDEX_BYTES,
            strings: Column::default(),
            paths: Column::default(),
            rows: Column::default(),
            visible: 0,
            file: None,
            partial: Vec::new(),
            oversized: false,
        }
    }

    pub fn len(&self) -> usize {
        self.visible
    }

    fn add_path(&mut self, path: &str) -> io::Result<()> {
        let offset = self.strings.store(path, &mut self.budget)?;
        self.paths.push(offset, &mut self.budget)
    }

    fn record(&mut self, bytes: &[u8]) -> io::Result<()> {
        let Some(file) = &mut self.file else {
            let name = std::str::from_utf8(bytes.strip_prefix(b"./").unwrap_or(bytes))
                .map_err(|_| io::Error::other("文件路径包含无效的 UTF-8 字节"))?;
            if self.grep {
                self.file = Some(PendingFile {
                    name: name.to_owned(),
                    checkpoint: self.strings.len(),
                    binary: false,
                });
            } else {
                self.add_path(name)?;
                self.visible = self.paths.len();
            }
            return Ok(());
        };
        if bytes.is_empty() {
            return self.commit();
        }
        if file.binary {
            return Ok(());
        }
        let Some(colon) =
            memchr(b':', bytes).filter(|&i| bytes[..i].iter().all(u8::is_ascii_digit))
        else {
            // --line-number 为每一行加数字前缀，二进制文件提示没有这个前缀。
            file.binary = true;
            return Ok(());
        };
        let text = &bytes[colon + 1..];
        let text = text.strip_suffix(b"\r").unwrap_or(text);
        if text.len() > MAX_LINE {
            return Ok(());
        }
        let line = std::str::from_utf8(&bytes[..colon])
            .unwrap()
            .parse::<u32>()
            .map_err(io::Error::other)?;
        let row = Row {
            text: self
                .strings
                .store(&String::from_utf8_lossy(text), &mut self.budget)?,
            path: self.paths.len() as u32,
            line,
        };
        self.rows.push(row, &mut self.budget)
    }

    fn commit(&mut self) -> io::Result<()> {
        if let Some(file) = self.file.take() {
            if file.binary {
                self.rows.truncate(self.visible);
                self.strings.truncate(file.checkpoint);
            } else if self.rows.len() != self.visible {
                self.add_path(&file.name)?;
                self.visible = self.rows.len();
            }
        }
        Ok(())
    }

    // fd -0: path\0…；rg --heading -0 -n: path\01:text\n2:text\n\npath\0…
    pub fn append(&mut self, mut bytes: &[u8]) -> io::Result<()> {
        while !bytes.is_empty() {
            let delimiter = if self.file.is_some() { b'\n' } else { 0 };
            let end = memchr(delimiter, bytes).unwrap_or(bytes.len());
            let part = &bytes[..end];
            let size = self.partial.len() + part.len();
            if self.file.is_some() && size > MAX_LINE + 12 {
                // 预留十位行号、冒号和 CR。超长行只消费到下一个 LF。
                self.oversized = true;
            } else if size > u16::MAX as usize {
                return Err(io::Error::other("文件路径过长"));
            }
            if end == bytes.len() {
                if !self.oversized {
                    self.partial.extend_from_slice(part);
                }
                break;
            }
            if self.oversized {
                self.partial.clear();
                self.oversized = false;
            } else if self.partial.is_empty() {
                self.record(part)?;
            } else {
                let mut whole = std::mem::take(&mut self.partial);
                whole.extend_from_slice(part);
                self.record(&whole)?;
                whole.clear();
                self.partial = whole;
            }
            if self.visible > u32::MAX as usize {
                return Err(io::Error::other("项目搜索记录数超出 32 位索引范围"));
            }
            bytes = &bytes[end + 1..];
        }
        Ok(())
    }

    pub fn finish(&mut self) -> io::Result<()> {
        if !self.partial.is_empty() || self.oversized {
            return Err(io::Error::other("项目搜索输出不完整"));
        }
        self.commit()
    }

    fn path(&self, index: usize) -> &str {
        self.strings.text(self.paths.get(index))
    }

    pub fn text(&self, index: usize) -> &str {
        if self.grep {
            self.strings.text(self.rows.get(index).text)
        } else {
            self.path(index)
        }
    }

    pub fn source(&self, index: usize) -> (&str, Option<u32>) {
        if self.grep {
            let row = self.rows.get(index);
            (self.path(row.path as usize), Some(row.line))
        } else {
            (self.path(index), None)
        }
    }

    pub fn locate(&self, path: &str, line: Option<u32>) -> Option<Range<usize>> {
        let id = (0..self.paths.len()).find(|&i| self.path(i) == path)?;
        if !self.grep {
            return Some(id..id + 1);
        }
        let lower = |target| {
            self.rows
                .partition(self.visible, |r| (r.path, r.line) < target)
        };
        let id = id as u32;
        let first = lower((id, line.unwrap_or(0)));
        if first == self.visible || self.rows.get(first).path != id {
            return None;
        }
        match line {
            Some(n) => (self.rows.get(first).line == n).then_some(first..first + 1),
            None => Some(first..lower((id + 1, 0))),
        }
    }
}
