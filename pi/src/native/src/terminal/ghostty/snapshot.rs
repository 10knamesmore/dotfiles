use std::ffi::c_void;
use std::ptr::{self, from_mut, from_ref};

use bytemuck::{Pod, Zeroable};
use ghostty_vt_rs_sys::{self as vt, CellWide, FormatterOption, TerminalData};
use napi_derive::napi;

use super::{Color, Screen, Sgr, SgrLine, background, check};
use crate::shared_memory::{SharedMemory, share_with};
use crate::terminal::{TerminalBuffer, TerminalCursor};

#[napi(object)]
pub struct Region {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[napi(object, object_from_js = false)]
#[derive(Default)]
pub struct Snapshot {
    pub cols: u16,
    pub rows: u16,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub cursor_visible: bool,
    pub alternate_screen: bool,
    pub application_cursor: bool,
    pub bracketed_paste: bool,
    pub lines: Vec<String>,
    /// Row-major records followed by UTF-8 text, omitted for an empty region.
    pub cells: Option<SharedMemory>,
}

impl Screen {
    pub(in crate::terminal) fn buffer(&self) -> Result<TerminalBuffer, String> {
        let metadata = self.snapshot_metadata()?;
        let mut history = 0usize;
        check("read scrollback length", unsafe {
            vt::ghostty_terminal_get(
                self.terminal,
                TerminalData::SCROLLBACK_ROWS,
                from_mut(&mut history).cast(),
            )
        })?;
        let history = history as u32;
        let rows = history + u32::from(metadata.rows);
        let mut lines = Vec::with_capacity(rows as usize);
        let mut grapheme = vec![0u32; 16];
        for row in 0..rows {
            let mut line = SgrLine::default();
            let mut padding = 0;
            for col in 0..metadata.cols {
                let (grid, raw, wide) = self.grid_cell(vt::PointTag::SCREEN, col, row)?;
                if wide == CellWide::SPACER_TAIL {
                    continue;
                }
                let text = grid_grapheme(&grid, &mut grapheme)?;
                let sgr = Sgr::cell(grid_style(&grid)?, raw, text)?;
                if sgr == Sgr::default() && (text.is_empty() || text == [u32::from(' ')]) {
                    padding += 1;
                    continue;
                }
                if padding > 0 {
                    line.spaces(padding);
                    padding = 0;
                }
                line.push(sgr, wide, text);
            }
            lines.push(line.finish());
        }
        Ok(TerminalBuffer {
            lines,
            cursor: TerminalCursor {
                row: history + u32::from(metadata.cursor_y),
                col: metadata.cursor_x,
            },
        })
    }

    // Grid references remain valid only until the next terminal mutation.
    fn grid_cell(
        &self,
        tag: vt::PointTag::Type,
        x: u16,
        y: u32,
    ) -> Result<(vt::GridRef, vt::Cell, CellWide::Type), String> {
        let point = vt::Point {
            tag,
            value: vt::PointValue {
                coordinate: vt::PointCoordinate { x, y },
            },
        };
        let mut grid = vt::GridRef::default();
        let mut raw: vt::Cell = 0;
        let mut wide = CellWide::NARROW;
        unsafe {
            check(
                "locate grid cell",
                vt::ghostty_terminal_grid_ref(self.terminal, point, &mut grid),
            )?;
            check("read cell", vt::ghostty_grid_ref_cell(&grid, &mut raw))?;
            check(
                "read cell width",
                vt::ghostty_cell_get(raw, vt::CellData::WIDE, from_mut(&mut wide).cast()),
            )?;
        }
        Ok((grid, raw, wide))
    }

    pub(in crate::terminal) fn snapshot(
        &self,
        region: Option<Region>,
        trim: bool,
        cells: bool,
    ) -> Result<Snapshot, String> {
        let mut snapshot = self.snapshot_metadata()?;
        let cols = u32::from(snapshot.cols);
        let rows = u32::from(snapshot.rows);
        let region = region.unwrap_or(Region {
            x: 0,
            y: 0,
            width: cols,
            height: rows,
        });
        let x = region.x.min(cols);
        let y = region.y.min(rows);
        let width = region.width.min(cols - x);
        let height = region.height.min(rows - y);
        let count = width as usize * height as usize;
        let mut output = (cells && count > 0).then(|| CellBuffer {
            records: Vec::with_capacity(count),
            text: String::with_capacity(count),
        });
        let mut grapheme = vec![0u32; 16];
        for row in y..y + height {
            let mut line = String::with_capacity(width as usize);
            for col in x..x + width {
                let (grid, raw, wide) = self.grid_cell(vt::PointTag::ACTIVE, col as u16, row)?;
                let start = line.len();
                if wide != CellWide::SPACER_TAIL {
                    let text = grid_grapheme(&grid, &mut grapheme)?;
                    if text.is_empty() || wide == CellWide::SPACER_HEAD {
                        line.push(' ');
                    } else {
                        for &cp in text {
                            line.push(char::from_u32(cp).unwrap_or(char::REPLACEMENT_CHARACTER));
                        }
                    }
                }
                if let Some(output) = &mut output {
                    let mut sgr = Sgr::from(grid_style(&grid)?);
                    sgr.background = background(raw)?.or(sgr.background);
                    output.push(&line[start..], wide, sgr)?;
                }
                // A clipped wide glyph still has a cell record, but no text in the line.
                if wide == CellWide::WIDE && col + 1 == x + width {
                    line.truncate(start);
                }
            }
            if trim {
                line.truncate(line.trim_end_matches(' ').len());
            }
            snapshot.lines.push(line);
        }
        snapshot.cells = output.map(CellBuffer::share).transpose()?;
        Ok(snapshot)
    }

    fn snapshot_metadata(&self) -> Result<Snapshot, String> {
        let mut snapshot = Snapshot::default();
        let mut screen = vt::TerminalScreen::PRIMARY;
        // DEC private modes use the mode number with the ANSI bit clear.
        let mut cursor_keys = vt::TerminalModeConfig {
            mode: 1,
            value: false,
        };
        let mut paste = vt::TerminalModeConfig {
            mode: 2004,
            value: false,
        };
        for (field, out) in [
            (TerminalData::COLS, from_mut(&mut snapshot.cols).cast()),
            (TerminalData::ROWS, from_mut(&mut snapshot.rows).cast()),
            (
                TerminalData::CURSOR_X,
                from_mut(&mut snapshot.cursor_x).cast(),
            ),
            (
                TerminalData::CURSOR_Y,
                from_mut(&mut snapshot.cursor_y).cast(),
            ),
            (
                TerminalData::CURSOR_VISIBLE,
                from_mut(&mut snapshot.cursor_visible).cast(),
            ),
            (TerminalData::ACTIVE_SCREEN, from_mut(&mut screen).cast()),
            (TerminalData::MODE, from_mut(&mut cursor_keys).cast()),
            (TerminalData::MODE, from_mut(&mut paste).cast()),
        ] {
            check("read snapshot metadata", unsafe {
                vt::ghostty_terminal_get(self.terminal, field, out)
            })?;
        }
        snapshot.alternate_screen = screen == vt::TerminalScreen::ALTERNATE;
        snapshot.application_cursor = cursor_keys.value;
        snapshot.bracketed_paste = paste.value;
        Ok(snapshot)
    }

    /// Format the active screen including scrollback, joining soft-wrapped lines.
    pub(in crate::terminal) fn history(&self, ansi: bool) -> Result<String, String> {
        let mut formatter = Formatter(ptr::null_mut());
        let mut bytes = Vec::<u8>::new();
        unsafe {
            check(
                "create history formatter",
                vt::ghostty_formatter_terminal_new(ptr::null(), &mut formatter.0, self.terminal),
            )?;
            let emit = if ansi {
                vt::FormatterFormat::VT
            } else {
                vt::FormatterFormat::PLAIN
            };
            for (option, value) in [
                (FormatterOption::EMIT, from_ref(&emit).cast()),
                (FormatterOption::UNWRAP, from_ref(&true).cast()),
                (
                    FormatterOption::EXTRAS,
                    from_ref(&vt::FORMATTER_EXTRAS_NONE).cast(),
                ),
            ] {
                check(
                    "set history format",
                    vt::ghostty_formatter_set(formatter.0, option, value),
                )?;
            }
            let writer = vt::Writer {
                write: Some(write_history),
                userdata: from_mut(&mut bytes).cast(),
            };
            check(
                "format history",
                vt::ghostty_formatter_format(formatter.0, writer),
            )?;
        }
        String::from_utf8(bytes).map_err(|error| error.to_string())
    }
}

struct Formatter(vt::Formatter);

impl Drop for Formatter {
    fn drop(&mut self) {
        unsafe { vt::ghostty_formatter_free(self.0) }
    }
}

// Ghostty calls the writer synchronously while history owns the output buffer.
unsafe extern "C" fn write_history(user: *mut c_void, data: *const u8, len: usize) -> bool {
    if len != 0 {
        let bytes = unsafe { &mut *user.cast::<Vec<u8>>() };
        bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(data, len) });
    }
    true
}

fn grid_style(grid: &vt::GridRef) -> Result<vt::Style, String> {
    let mut style = vt::Style::default();
    check("read cell style", unsafe {
        vt::ghostty_grid_ref_style(grid, &mut style)
    })?;
    Ok(style)
}

fn grid_grapheme<'a>(grid: &vt::GridRef, storage: &'a mut Vec<u32>) -> Result<&'a [u32], String> {
    loop {
        let mut len = 0;
        let result = unsafe {
            vt::ghostty_grid_ref_graphemes(grid, storage.as_mut_ptr(), storage.len(), &mut len)
        };
        if result == vt::Result::OUT_OF_SPACE {
            storage.resize(len, 0);
            continue;
        }
        check("read cell grapheme", result)?;
        return Ok(&storage[..len]);
    }
}

// Little-endian <IHHII. Offsets are relative to the end of the record array.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CellRecord {
    offset: u32,
    len: u16,
    flags: u16,
    foreground: u32,
    background: u32,
}

struct CellBuffer {
    records: Vec<CellRecord>,
    text: String,
}

impl CellBuffer {
    fn push(&mut self, text: &str, wide: CellWide::Type, sgr: Sgr) -> Result<(), String> {
        let flags = u16::from(wide == CellWide::WIDE)
            | u16::from(wide == CellWide::SPACER_TAIL) << 1
            | u16::from(sgr.flags & vt::STYLE_FLAG_BOLD != 0) << 2
            | u16::from(sgr.flags & vt::STYLE_FLAG_FAINT != 0) << 3
            | u16::from(sgr.flags & vt::STYLE_FLAG_ITALIC != 0) << 4
            | u16::from(sgr.flags & vt::STYLE_UNDERLINE_MASK != 0) << 5
            | u16::from(sgr.flags & vt::STYLE_FLAG_INVERSE != 0) << 6;
        let offset = u32::try_from(self.text.len()).map_err(|_| "Snapshot text exceeds 4 GiB")?;
        let len = u16::try_from(text.len()).map_err(|_| "Cell text exceeds 65535 bytes")?;
        self.records.push(CellRecord {
            offset: offset.to_le(),
            len: len.to_le(),
            flags: flags.to_le(),
            foreground: encode_color(sgr.foreground).to_le(),
            background: encode_color(sgr.background).to_le(),
        });
        self.text.push_str(text);
        Ok(())
    }

    fn share(self) -> Result<SharedMemory, String> {
        let records = bytemuck::cast_slice(&self.records);
        share_with(records.len() + self.text.len(), |out| {
            let (cells, text) = out.split_at_mut(records.len());
            cells.copy_from_slice(records);
            text.copy_from_slice(self.text.as_bytes());
        })
        .map_err(|error| error.to_string())
    }
}

fn encode_color(color: Option<Color>) -> u32 {
    match color {
        None => 0,
        Some(Color::Indexed(index)) => 0x01000000 | u32::from(index),
        Some(Color::Rgb(r, g, b)) => u32::from_be_bytes([2, r, g, b]),
    }
}
