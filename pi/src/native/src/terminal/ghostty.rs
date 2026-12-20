mod input;
mod snapshot;

pub(super) use input::Input;
pub(super) use snapshot::{Region, Snapshot};

use std::cell::{Cell, RefCell, RefMut};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::fmt::Write;
use std::ptr;

use ghostty_vt_rs_sys::{self as vt, RenderStateRowCellsData as CellData};

use super::{TerminalCursor, TerminalUpdate, pty};

const SCROLLBACK_BYTES: usize = 4 * 1024 * 1024;

pub(super) struct Screen {
    terminal: vt::Terminal,
    effects: Option<Box<Effects>>,
}

struct Effects {
    size: Cell<vt::SizeReportSize>,
    input: RefCell<VecDeque<u8>>,
}

// Ghostty calls these synchronously during VT processing. The boxed state
// outlives the terminal and only the thread holding the screen lock uses it.
unsafe extern "C" fn write_pty(_: vt::Terminal, user: *mut c_void, bytes: *const u8, len: usize) {
    if len != 0 {
        let effects = unsafe { &*user.cast::<Effects>() };
        effects
            .input
            .borrow_mut()
            .extend(unsafe { std::slice::from_raw_parts(bytes, len) });
    }
}

unsafe extern "C" fn report_size(
    _: vt::Terminal,
    user: *mut c_void,
    out: *mut vt::SizeReportSize,
) -> bool {
    unsafe { *out = (*user.cast::<Effects>()).size.get() };
    true
}

// Ghostty has no thread affinity. The PTY reader and UI share the terminal
// under a mutex; only the UI owns the renderer.
// https://lib.ghostty.org/vt/conventions.html#conventions-threads
unsafe impl Send for Screen {}

pub(super) enum Scroll {
    By(i32),
    Top,
    Bottom,
}

impl Screen {
    pub(super) fn new(cols: u16, rows: u16, interactive: bool) -> Result<Self, String> {
        let mut screen = Self {
            terminal: ptr::null_mut(),
            effects: None,
        };
        unsafe {
            check(
                "create terminal",
                vt::ghostty_terminal_new(ptr::null(), &mut screen.terminal, cols, rows),
            )?;
            check(
                "set scrollback limit",
                vt::ghostty_terminal_set(
                    screen.terminal,
                    vt::TerminalOption::SCROLLBACK_MAX_BYTES,
                    ptr::from_ref(&SCROLLBACK_BYTES).cast(),
                ),
            )?;
        }
        if interactive {
            let effects = screen.effects.insert(Box::new(Effects {
                size: Cell::new(vt::SizeReportSize {
                    rows,
                    columns: cols,
                    cell_width: pty::CELL_WIDTH.into(),
                    cell_height: pty::CELL_HEIGHT.into(),
                }),
                input: RefCell::default(),
            }));
            for (option, value) in [
                (
                    vt::TerminalOption::USERDATA,
                    ptr::from_ref(effects.as_ref()).cast(),
                ),
                (vt::TerminalOption::WRITE_PTY, write_pty as *const c_void),
                (vt::TerminalOption::SIZE, report_size as *const c_void),
            ] {
                check("set terminal callbacks", unsafe {
                    vt::ghostty_terminal_set(screen.terminal, option, value)
                })?;
            }
            screen.resize(cols, rows)?;
        }
        Ok(screen)
    }

    pub(super) fn input(&self) -> Option<RefMut<'_, VecDeque<u8>>> {
        self.effects
            .as_ref()
            .map(|effects| effects.input.borrow_mut())
    }

    pub(super) fn feed(&mut self, bytes: &[u8]) {
        unsafe { vt::ghostty_terminal_vt_write(self.terminal, bytes.as_ptr(), bytes.len()) }
    }

    pub(super) fn resize(&mut self, cols: u16, rows: u16) -> Result<(), String> {
        let (width, height) = if let Some(effects) = &self.effects {
            let size = effects.size.get();
            effects.size.set(vt::SizeReportSize {
                columns: cols,
                rows,
                ..size
            });
            (size.cell_width, size.cell_height)
        } else {
            (0, 0)
        };
        check("resize terminal", unsafe {
            vt::ghostty_terminal_resize(self.terminal, cols, rows, width, height)
        })
    }

    pub(super) fn scroll(&mut self, scroll: Scroll) -> Result<(), String> {
        use vt::TerminalScrollViewportTag as Tag;

        let (tag, delta) = match scroll {
            Scroll::By(lines) => (Tag::DELTA, lines as isize),
            Scroll::Top => (Tag::TOP, 0),
            Scroll::Bottom => (Tag::BOTTOM, 0),
        };
        let behavior = vt::TerminalScrollViewport {
            tag,
            value: vt::TerminalScrollViewportValue { delta },
        };
        check("scroll viewport", unsafe {
            vt::ghostty_terminal_scroll_viewport(self.terminal, behavior)
        })
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        unsafe { vt::ghostty_terminal_free(self.terminal) }
    }
}

pub(super) struct Renderer {
    state: vt::RenderState,
    rows: vt::RenderStateRowIterator,
    cells: vt::RenderStateRowCells,
}

impl Renderer {
    pub(super) fn new() -> Result<Self, String> {
        let mut renderer = Self {
            state: ptr::null_mut(),
            rows: ptr::null_mut(),
            cells: ptr::null_mut(),
        };
        unsafe {
            check(
                "create render state",
                vt::ghostty_render_state_new(ptr::null(), &mut renderer.state),
            )?;
            check(
                "create row iterator",
                vt::ghostty_render_state_row_iterator_new(ptr::null(), &mut renderer.rows),
            )?;
            check(
                "create cell iterator",
                vt::ghostty_render_state_row_cells_new(ptr::null(), &mut renderer.cells),
            )?;
        }
        Ok(renderer)
    }

    /// Only the capture phase borrows the live terminal. The row walk uses
    /// the renderer's own copy so the PTY can keep accepting output.
    pub(super) fn capture(&mut self, screen: &mut Screen) -> Result<bool, String> {
        let mut following = false;
        unsafe {
            check(
                "read viewport position",
                vt::ghostty_terminal_get(
                    screen.terminal,
                    vt::TerminalData::VIEWPORT_ACTIVE,
                    ptr::from_mut(&mut following).cast(),
                ),
            )?;
            check(
                "capture render state",
                vt::ghostty_render_state_begin_update(self.state, screen.terminal),
            )?;
        }
        Ok(following)
    }

    pub(super) fn read_changes(&mut self, following: bool) -> Result<TerminalUpdate, String> {
        let mut changes = Vec::new();
        let mut grapheme = vec![0u32; 16];
        let mut cursor = vt::RenderStateCursor {
            size: size_of::<vt::RenderStateCursor>(),
            ..Default::default()
        };
        // Both iterators borrow the frame. Repopulate them after each update.
        unsafe {
            check(
                "update render state",
                vt::ghostty_render_state_end_update(self.state),
            )?;
            check(
                "read render cursor",
                vt::ghostty_render_state_get(
                    self.state,
                    vt::RenderStateData::CURSOR,
                    ptr::from_mut(&mut cursor).cast(),
                ),
            )?;
            check(
                "read rows",
                vt::ghostty_render_state_get(
                    self.state,
                    vt::RenderStateData::ROW_ITERATOR,
                    ptr::from_mut(&mut self.rows).cast(),
                ),
            )?;
            let mut y = 0;
            while vt::ghostty_render_state_row_iterator_next_dirty(self.rows, &mut y) {
                check(
                    "read cells",
                    vt::ghostty_render_state_row_get(
                        self.rows,
                        vt::RenderStateRowData::CELLS,
                        ptr::from_mut(&mut self.cells).cast(),
                    ),
                )?;
                changes.push((y, self.render_row(&mut grapheme)?));
            }
            check(
                "clean render state",
                vt::ghostty_render_state_clean(self.state),
            )?;
        }
        let cursor = if following && cursor.visible && cursor.viewport_has_value {
            Some(TerminalCursor {
                row: cursor.viewport_y.into(),
                col: cursor.viewport_x,
            })
        } else {
            None
        };
        Ok(TerminalUpdate {
            changes,
            following,
            cursor,
        })
    }

    fn render_row(&mut self, grapheme: &mut Vec<u32>) -> Result<String, String> {
        let mut line = SgrLine::default();
        while unsafe { vt::ghostty_render_state_row_cells_next(self.cells) } {
            let mut raw: vt::Cell = 0;
            let mut wide = vt::CellWide::NARROW;
            let mut style = vt::Style::default();
            unsafe {
                check(
                    "read cell",
                    vt::ghostty_render_state_row_cells_get(
                        self.cells,
                        CellData::RAW,
                        ptr::from_mut(&mut raw).cast(),
                    ),
                )?;
                check(
                    "read cell width",
                    vt::ghostty_cell_get(raw, vt::CellData::WIDE, ptr::from_mut(&mut wide).cast()),
                )?;
                if wide == vt::CellWide::SPACER_TAIL {
                    continue;
                }
                check(
                    "read cell style",
                    vt::ghostty_render_state_row_cells_get(
                        self.cells,
                        CellData::STYLE,
                        ptr::from_mut(&mut style).cast(),
                    ),
                )?;
            }
            let text = self.grapheme(grapheme)?;
            line.push(Sgr::cell(style, raw, text)?, wide, text);
        }
        Ok(line.finish())
    }

    fn grapheme<'a>(&self, storage: &'a mut Vec<u32>) -> Result<&'a [u32], String> {
        loop {
            let mut buffer = vt::CodepointBuffer {
                ptr: storage.as_mut_ptr(),
                cap: storage.len(),
                len: 0,
            };
            let result = unsafe {
                vt::ghostty_render_state_row_cells_get(
                    self.cells,
                    CellData::GRAPHEMES_BUF,
                    ptr::from_mut(&mut buffer).cast(),
                )
            };
            if result == vt::Result::OUT_OF_SPACE {
                storage.resize(buffer.len, 0);
                continue;
            }
            check("read grapheme", result)?;
            return Ok(&storage[..buffer.len]);
        }
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        // Ghostty accepts null handles, including those left by a failed constructor.
        unsafe {
            vt::ghostty_render_state_row_cells_free(self.cells);
            vt::ghostty_render_state_row_iterator_free(self.rows);
            vt::ghostty_render_state_free(self.state);
        }
    }
}

fn check(operation: &str, result: vt::Result::Type) -> Result<(), String> {
    match result {
        vt::Result::SUCCESS => Ok(()),
        vt::Result::OUT_OF_MEMORY => Err(format!("Ghostty: {operation}: out of memory")),
        vt::Result::INVALID_VALUE => Err(format!("Ghostty: {operation}: invalid value")),
        _ => Err(format!("Ghostty: {operation} failed ({result})")),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Color {
    Indexed(u8),
    Rgb(u8, u8, u8),
}

impl Color {
    fn from_style(color: vt::StyleColor) -> Option<Self> {
        // The tag selects the initialized member of the C union.
        match color.kind() {
            vt::StyleColorTag::PALETTE => Some(Self::Indexed(unsafe { color.value.palette })),
            vt::StyleColorTag::RGB => {
                let vt::ColorRgb { r, g, b } = unsafe { color.value.rgb };
                Some(Self::Rgb(r, g, b))
            }
            _ => None,
        }
    }
}

fn background(cell: vt::Cell) -> Result<Option<Color>, String> {
    let mut tag = vt::CellContentTag::CODEPOINT;
    unsafe {
        check(
            "read cell content",
            vt::ghostty_cell_get(
                cell,
                vt::CellData::CONTENT_TAG,
                ptr::from_mut(&mut tag).cast(),
            ),
        )?;
        match tag {
            vt::CellContentTag::BG_COLOR_PALETTE => {
                let mut index = 0u8;
                check(
                    "read indexed background",
                    vt::ghostty_cell_get(
                        cell,
                        vt::CellData::COLOR_PALETTE,
                        ptr::from_mut(&mut index).cast(),
                    ),
                )?;
                Ok(Some(Color::Indexed(index)))
            }
            vt::CellContentTag::BG_COLOR_RGB => {
                let mut rgb = vt::ColorRgb::default();
                check(
                    "read RGB background",
                    vt::ghostty_cell_get(
                        cell,
                        vt::CellData::COLOR_RGB,
                        ptr::from_mut(&mut rgb).cast(),
                    ),
                )?;
                Ok(Some(Color::Rgb(rgb.r, rgb.g, rgb.b)))
            }
            _ => Ok(None),
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Sgr {
    flags: vt::StyleFlags,
    foreground: Option<Color>,
    background: Option<Color>,
    underline: Option<Color>,
}

impl From<vt::Style> for Sgr {
    fn from(style: vt::Style) -> Self {
        Self {
            flags: style.flags,
            foreground: Color::from_style(style.fg_color),
            background: Color::from_style(style.bg_color),
            underline: Color::from_style(style.underline_color),
        }
    }
}

impl Sgr {
    fn cell(style: vt::Style, raw: vt::Cell, text: &[u32]) -> Result<Self, String> {
        let mut sgr = Self::from(style);
        if text.is_empty() {
            // Erased cells can store their background in the cell itself.
            sgr.background = background(raw)?.or(sgr.background);
        }
        Ok(sgr)
    }

    fn write_to(self, line: &mut String) {
        line.push_str("\x1b[0");
        for (flag, code) in [
            (vt::STYLE_FLAG_BOLD, ";1"),
            (vt::STYLE_FLAG_FAINT, ";2"),
            (vt::STYLE_FLAG_ITALIC, ";3"),
            (vt::STYLE_FLAG_BLINK, ";5"),
            (vt::STYLE_FLAG_INVERSE, ";7"),
            (vt::STYLE_FLAG_INVISIBLE, ";8"),
            (vt::STYLE_FLAG_STRIKETHROUGH, ";9"),
            (vt::STYLE_FLAG_OVERLINE, ";53"),
        ] {
            if self.flags & flag != 0 {
                line.push_str(code);
            }
        }
        let underline = (self.flags & vt::STYLE_UNDERLINE_MASK) >> vt::STYLE_UNDERLINE_SHIFT;
        match u32::from(underline) {
            vt::SgrUnderline::NONE => {}
            vt::SgrUnderline::SINGLE => line.push_str(";4"),
            _ => write!(line, ";4:{underline}").unwrap(),
        }
        for (code, color) in [
            (38, self.foreground),
            (48, self.background),
            (58, self.underline),
        ] {
            match color {
                Some(Color::Indexed(index)) => write!(line, ";{code};5;{index}").unwrap(),
                Some(Color::Rgb(r, g, b)) => write!(line, ";{code};2;{r};{g};{b}").unwrap(),
                None => {}
            }
        }
        line.push('m');
    }
}

#[derive(Default)]
struct SgrLine {
    text: String,
    previous: Option<Sgr>,
}

impl SgrLine {
    fn set_style(&mut self, sgr: Sgr) {
        if self.previous != Some(sgr) {
            sgr.write_to(&mut self.text);
            self.previous = Some(sgr);
        }
    }

    fn spaces(&mut self, count: usize) {
        self.set_style(Sgr::default());
        self.text.extend(std::iter::repeat_n(' ', count));
    }

    fn push(&mut self, sgr: Sgr, wide: vt::CellWide::Type, text: &[u32]) {
        self.set_style(sgr);
        if text.is_empty() || wide == vt::CellWide::SPACER_HEAD {
            self.text.push(' ');
        } else {
            for &codepoint in text {
                let ch = char::from_u32(codepoint).unwrap_or(char::REPLACEMENT_CHARACTER);
                self.text.push(if ch.is_control() { ' ' } else { ch });
            }
        }
    }

    fn finish(mut self) -> String {
        if !self.text.is_empty() {
            self.text.push_str("\x1b[0m");
        }
        self.text
    }
}
