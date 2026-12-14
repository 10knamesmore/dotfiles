use bytemuck::{Pod, cast_slice};
use memmap2::Mmap;
use std::io::{self, Write};

enum Block<T> {
    Memory(Vec<T>),
    Disk(Mmap),
}

impl<T: Pod> Block<T> {
    fn data(&self) -> &[T] {
        match self {
            Self::Memory(values) => values,
            Self::Disk(map) => cast_slice(map),
        }
    }
}

/// 各列共用已封块的堆内存预算。每列最后一个块可继续追加，单独占用内存。
pub(super) struct Column<T, const N: usize> {
    blocks: Vec<Block<T>>,
    tail: Vec<T>,
}

impl<T, const N: usize> Default for Column<T, N> {
    fn default() -> Self {
        Self {
            blocks: Vec::new(),
            tail: Vec::new(),
        }
    }
}

impl<T: Pod, const N: usize> Column<T, N> {
    pub fn len(&self) -> usize {
        self.blocks.len() * N + self.tail.len()
    }

    fn at(&self, index: usize) -> &[T] {
        let block = self.blocks.get(index / N);
        let values = block.map_or(self.tail.as_slice(), Block::data);
        &values[index % N..]
    }

    pub fn get(&self, index: usize) -> T {
        self.at(index)[0]
    }

    pub fn partition(&self, mut end: usize, before: impl Fn(T) -> bool) -> usize {
        let mut start = 0;
        while start < end {
            let mid = (start + end) / 2;
            if before(self.get(mid)) {
                start = mid + 1;
            } else {
                end = mid;
            }
        }
        start
    }

    fn seal(&mut self, budget: &mut usize) -> io::Result<()> {
        let bytes = std::mem::size_of_val(self.tail.as_slice());
        let block = if let Some(left) = budget.checked_sub(bytes) {
            *budget = left;
            Block::Memory(std::mem::take(&mut self.tail))
        } else {
            let mut file = tempfile::tempfile()?;
            file.write_all(cast_slice(&self.tail))?;
            // SAFETY: 文件匿名且仅在此处持有写句柄。写满后建立只读映射，随即关闭句柄。
            let map = unsafe { Mmap::map(&file)? };
            self.tail.clear();
            Block::Disk(map)
        };
        self.blocks.push(block);
        Ok(())
    }

    pub fn push(&mut self, value: T, budget: &mut usize) -> io::Result<()> {
        if self.tail.len() == N {
            self.seal(budget)?;
        }
        self.tail.push(value);
        Ok(())
    }

    pub fn truncate(&mut self, len: usize) {
        if len / N < self.blocks.len() {
            self.tail = self.blocks[len / N].data()[..len % N].to_vec();
            self.blocks.truncate(len / N);
        } else {
            self.tail.truncate(len - self.blocks.len() * N);
        }
    }
}

impl<const N: usize> Column<u8, N> {
    // 长度和 UTF-8 原文留在同一块内，匹配时可以直接借用。
    pub fn store(&mut self, value: &str, budget: &mut usize) -> io::Result<u64> {
        let len = u16::try_from(value.len()).map_err(io::Error::other)?;
        if self.tail.len() + 2 + value.len() > N {
            self.tail.resize(N, 0);
            self.seal(budget)?;
        }
        let offset = self.len() as u64;
        self.tail.extend_from_slice(&len.to_ne_bytes());
        self.tail.extend_from_slice(value.as_bytes());
        Ok(offset)
    }

    pub fn text(&self, offset: u64) -> &str {
        let bytes = self.at(offset as usize);
        let length = u16::from_ne_bytes([bytes[0], bytes[1]]) as usize;
        std::str::from_utf8(&bytes[2..2 + length]).unwrap()
    }
}
