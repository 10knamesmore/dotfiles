use std::fs::File;
use std::io::{self, Seek, SeekFrom, Write};

/// The agent can read the current line before the program prints a newline.
/// A progress update replaces only that line; completed lines stay on disk.
pub(super) struct Log {
    file: File,
    parser: vte::Parser,
    text: Text,
    line_offset: u64,
}

#[derive(Default)]
struct Text {
    buffer: String,
    line_start: usize,
    carriage_return: bool,
    replace_tail: bool,
}

impl vte::Perform for Text {
    fn print(&mut self, c: char) {
        if self.carriage_return {
            self.carriage_return = false;
            self.buffer.truncate(self.line_start);
            self.replace_tail |= self.line_start == 0;
        }
        self.buffer.push(c);
    }

    fn execute(&mut self, byte: u8) {
        match byte {
            b'\r' => self.carriage_return = true,
            b'\n' => {
                self.carriage_return = false;
                self.buffer.push('\n');
                self.line_start = self.buffer.len();
            }
            b'\t' => self.print('\t'),
            _ => {}
        }
    }
}

impl Log {
    pub(super) fn new(file: File) -> Self {
        Self {
            file,
            parser: vte::Parser::new(),
            text: Text::default(),
            line_offset: 0,
        }
    }

    pub(super) fn append(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.parser.advance(&mut self.text, bytes);
        let text = &mut self.text;
        if text.replace_tail {
            self.file.seek(SeekFrom::Start(self.line_offset))?;
        }
        self.file.write_all(text.buffer.as_bytes())?;
        if text.replace_tail || text.line_start != 0 {
            let end = self.file.stream_position()?;
            if text.replace_tail {
                self.file.set_len(end)?;
            }
            self.line_offset = end - (text.buffer.len() - text.line_start) as u64;
        }
        text.buffer.clear();
        text.line_start = 0;
        text.replace_tail = false;
        Ok(())
    }
}
