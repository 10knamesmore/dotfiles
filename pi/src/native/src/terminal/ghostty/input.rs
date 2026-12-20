use std::ptr;

use ghostty_vt_rs_sys::{self as vt, Key, MouseAction, MouseButton};
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

use super::pty::{CELL_HEIGHT, CELL_WIDTH};
use super::{Screen, check};

#[napi(object)]
pub struct Input {
    pub kind: String,
    pub key: Option<String>,
    pub text: Option<String>,
    pub data: Option<Buffer>,
    pub action: Option<String>,
    pub button: Option<String>,
    pub col: Option<u32>,
    pub row: Option<u32>,
    pub modifiers: Option<Vec<String>>,
    pub steps: Option<u32>,
    pub direction: Option<String>,
}

impl Screen {
    /// Returns the bytes to write to the PTY. The active reporting mode can
    /// suppress an event, in which case the result is empty.
    pub(in crate::terminal) fn encode(
        &self,
        event: Input,
        size: (u16, u16),
    ) -> Result<Vec<u8>, String> {
        match event.kind.as_str() {
            "key" => self.encode_key(event.key.as_deref().ok_or("Missing key")?),
            "mouse" => self.encode_mouse(&event, size),
            "paste" => self.encode_paste(event.text.ok_or("Missing paste text")?.into_bytes()),
            "text" => Ok(event.text.ok_or("Missing text")?.into_bytes()),
            "raw" => Ok(event.data.ok_or("Missing raw data")?.to_vec()),
            kind => Err(format!("Unknown input kind: {kind}")),
        }
    }

    fn encode_paste(&self, mut data: Vec<u8>) -> Result<Vec<u8>, String> {
        let mut bracketed = vt::TerminalModeConfig {
            mode: 2004,
            value: false,
        };
        check("read bracketed paste mode", unsafe {
            vt::ghostty_terminal_get(
                self.terminal,
                vt::TerminalData::MODE,
                ptr::from_mut(&mut bracketed).cast(),
            )
        })?;
        let mut bytes = vec![0; data.len() + b"\x1b[200~\x1b[201~".len()];
        let mut written = 0;
        check("encode paste", unsafe {
            vt::ghostty_paste_encode(
                data.as_mut_ptr().cast(),
                data.len(),
                bracketed.value,
                bytes.as_mut_ptr(),
                bytes.len(),
                &mut written,
            )
        })?;
        bytes.truncate(written);
        Ok(bytes)
    }

    fn encode_key(&self, chord: &str) -> Result<Vec<u8>, String> {
        let mut mods = 0;
        let mut base = None;
        for part in chord.split('+') {
            if let Some(flag) = modifier(part) {
                mods |= flag;
            } else if base.replace(part).is_some() {
                return Err(format!("Expected one base key: {chord}"));
            }
        }
        let (code, unshifted, shifted) = us_key(base.ok_or("Missing base key")?)?;
        // Ghostty borrows this byte until the event is freed.
        let text = [if mods & vt::MODS_SHIFT != 0 {
            shifted
        } else {
            unshifted
        }];
        let mut key = KeyInput::default();
        unsafe {
            check(
                "create key encoder",
                vt::ghostty_key_encoder_new(ptr::null(), &mut key.encoder),
            )?;
            check(
                "create key event",
                vt::ghostty_key_event_new(ptr::null(), &mut key.event),
            )?;
            check(
                "read keyboard modes",
                vt::ghostty_key_encoder_set_from_terminal(key.encoder, self.terminal),
            )?;
            check(
                "enable Alt modifier",
                vt::ghostty_key_encoder_set(
                    key.encoder,
                    vt::KeyEncoderOption::MACOS_OPTION_AS_ALT,
                    ptr::from_ref(&vt::OptionAsAlt::TRUE).cast(),
                ),
            )?;
            check("set key", vt::ghostty_key_event_set_key(key.event, code))?;
            check(
                "set key modifiers",
                vt::ghostty_key_event_set_mods(key.event, mods),
            )?;
            if unshifted != 0 {
                check(
                    "set unshifted key",
                    vt::ghostty_key_event_set_unshifted_codepoint(key.event, unshifted.into()),
                )?;
                check(
                    "set key text",
                    vt::ghostty_key_event_set_utf8(
                        key.event,
                        vt::String {
                            ptr: text.as_ptr(),
                            len: text.len(),
                        },
                    ),
                )?;
                if text[0] != unshifted {
                    check(
                        "consume Shift",
                        vt::ghostty_key_event_set_consumed_mods(key.event, vt::MODS_SHIFT),
                    )?;
                }
            }
            let mut bytes = Vec::new();
            // Ghostty only emits a release when the application requests it.
            for action in [vt::KeyAction::PRESS, vt::KeyAction::RELEASE] {
                check(
                    "set key action",
                    vt::ghostty_key_event_set_action(key.event, action),
                )?;
                let mut buf = [0; 128];
                let mut written = 0;
                check(
                    "encode key",
                    vt::ghostty_key_encoder_encode(
                        key.encoder,
                        key.event,
                        buf.as_mut_ptr(),
                        buf.len(),
                        &mut written,
                    ),
                )?;
                bytes.extend_from_slice(&buf[..written]);
            }
            Ok(bytes)
        }
    }

    fn encode_mouse(&self, input: &Input, (cols, rows): (u16, u16)) -> Result<Vec<u8>, String> {
        let col = input.col.ok_or("Missing mouse column")?;
        let row = input.row.ok_or("Missing mouse row")?;
        if col >= u32::from(cols) || row >= u32::from(rows) {
            return Err("Mouse coordinates are outside the terminal grid".into());
        }
        let (action, button, steps) = mouse_action(input)?;
        let mut mods = 0;
        for name in input.modifiers.iter().flatten() {
            mods |= modifier(name).ok_or_else(|| format!("Unknown mouse modifier: {name}"))?;
        }
        let mut size = vt::sized!(vt::MouseEncoderSize);
        size.cell_width = CELL_WIDTH.into();
        size.cell_height = CELL_HEIGHT.into();
        size.screen_width = u32::from(cols) * size.cell_width;
        size.screen_height = u32::from(rows) * size.cell_height;
        let position = vt::MousePosition {
            x: (col as f32 + 0.5) * f32::from(CELL_WIDTH),
            y: (row as f32 + 0.5) * f32::from(CELL_HEIGHT),
        };
        let mut mouse = MouseInput::default();
        unsafe {
            check(
                "create mouse encoder",
                vt::ghostty_mouse_encoder_new(ptr::null(), &mut mouse.encoder),
            )?;
            check(
                "create mouse event",
                vt::ghostty_mouse_event_new(ptr::null(), &mut mouse.event),
            )?;
            check(
                "read mouse modes",
                vt::ghostty_mouse_encoder_set_from_terminal(mouse.encoder, self.terminal),
            )?;
            check(
                "set mouse geometry",
                vt::ghostty_mouse_encoder_set(
                    mouse.encoder,
                    vt::MouseEncoderOption::SIZE,
                    ptr::from_ref(&size).cast(),
                ),
            )?;
            check(
                "set mouse action",
                vt::ghostty_mouse_event_set_action(mouse.event, action),
            )?;
            if let Some(button) = button {
                check(
                    "set mouse button",
                    vt::ghostty_mouse_event_set_button(mouse.event, button),
                )?;
                let pressed = action != MouseAction::RELEASE;
                check(
                    "set pressed button state",
                    vt::ghostty_mouse_encoder_set(
                        mouse.encoder,
                        vt::MouseEncoderOption::ANY_BUTTON_PRESSED,
                        ptr::from_ref(&pressed).cast(),
                    ),
                )?;
            }
            check(
                "set mouse modifiers",
                vt::ghostty_mouse_event_set_mods(mouse.event, mods),
            )?;
            check(
                "set mouse position",
                vt::ghostty_mouse_event_set_position(mouse.event, position),
            )?;
            let mut buf = [0; 128];
            let mut written = 0;
            check(
                "encode mouse",
                vt::ghostty_mouse_encoder_encode(
                    mouse.encoder,
                    mouse.event,
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut written,
                ),
            )?;
            Ok(buf[..written].repeat(steps as usize))
        }
    }
}

#[derive(Default)]
struct KeyInput {
    encoder: vt::KeyEncoder,
    event: vt::KeyEvent,
}

impl Drop for KeyInput {
    fn drop(&mut self) {
        unsafe {
            vt::ghostty_key_event_free(self.event);
            vt::ghostty_key_encoder_free(self.encoder);
        }
    }
}

#[derive(Default)]
struct MouseInput {
    encoder: vt::MouseEncoder,
    event: vt::MouseEvent,
}

impl Drop for MouseInput {
    fn drop(&mut self) {
        unsafe {
            vt::ghostty_mouse_event_free(self.event);
            vt::ghostty_mouse_encoder_free(self.encoder);
        }
    }
}

fn modifier(name: &str) -> Option<vt::Mods> {
    match name {
        "ctrl" => Some(vt::MODS_CTRL),
        "shift" => Some(vt::MODS_SHIFT),
        "alt" => Some(vt::MODS_ALT),
        "super" => Some(vt::MODS_SUPER),
        _ => None,
    }
}

// Physical key, plain US character and shifted character. Nonprinting
// keys leave both characters empty so Ghostty selects the control sequence.
fn us_key(name: &str) -> Result<(Key::Type, u8, u8), String> {
    match *name.as_bytes() {
        [c @ b'a'..=b'z'] => return Ok((Key::A + u32::from(c - b'a'), c, c.to_ascii_uppercase())),
        [c @ b'0'..=b'9'] => {
            let digit = c - b'0';
            return Ok((
                Key::DIGIT_0 + u32::from(digit),
                c,
                b")!@#$%^&*("[digit as usize],
            ));
        }
        _ => {}
    }
    Ok(match name {
        "space" | " " => (Key::SPACE, b' ', b' '),
        "grave_accent" | "`" => (Key::BACKQUOTE, b'`', b'~'),
        "minus" | "-" => (Key::MINUS, b'-', b'_'),
        "equal" | "=" => (Key::EQUAL, b'=', b'+'),
        "left_bracket" | "[" => (Key::BRACKET_LEFT, b'[', b'{'),
        "right_bracket" | "]" => (Key::BRACKET_RIGHT, b']', b'}'),
        "backslash" | "\\" => (Key::BACKSLASH, b'\\', b'|'),
        "semicolon" | ";" => (Key::SEMICOLON, b';', b':'),
        "apostrophe" | "'" => (Key::QUOTE, b'\'', b'"'),
        "comma" | "," => (Key::COMMA, b',', b'<'),
        "period" | "." => (Key::PERIOD, b'.', b'>'),
        "slash" | "/" => (Key::SLASH, b'/', b'?'),
        "enter" => (Key::ENTER, 0, 0),
        "tab" => (Key::TAB, 0, 0),
        "backspace" => (Key::BACKSPACE, 0, 0),
        "escape" => (Key::ESCAPE, 0, 0),
        "up" => (Key::ARROW_UP, 0, 0),
        "down" => (Key::ARROW_DOWN, 0, 0),
        "left" => (Key::ARROW_LEFT, 0, 0),
        "right" => (Key::ARROW_RIGHT, 0, 0),
        "home" => (Key::HOME, 0, 0),
        "end" => (Key::END, 0, 0),
        "page_up" => (Key::PAGE_UP, 0, 0),
        "page_down" => (Key::PAGE_DOWN, 0, 0),
        "insert" => (Key::INSERT, 0, 0),
        "delete" => (Key::DELETE, 0, 0),
        _ => {
            let number = name
                .strip_prefix('f')
                .and_then(|n| n.parse::<u32>().ok())
                .filter(|n| (1..=25).contains(n))
                .ok_or_else(|| format!("Unknown key: {name}"))?;
            (Key::F1 + number - 1, 0, 0)
        }
    })
}

fn mouse_action(
    input: &Input,
) -> Result<(MouseAction::Type, Option<MouseButton::Type>, u32), String> {
    let action = match input.action.as_deref() {
        Some("press") => MouseAction::PRESS,
        Some("release") => MouseAction::RELEASE,
        Some("move") => MouseAction::MOTION,
        Some("scroll") => {
            let button = match input.direction.as_deref() {
                Some("up") => MouseButton::FOUR,
                Some("down") => MouseButton::FIVE,
                Some("left") => MouseButton::SIX,
                Some("right") => MouseButton::SEVEN,
                _ => return Err("Scroll requires a direction".into()),
            };
            let steps = input.steps.unwrap_or(1);
            if steps == 0 {
                return Err("Scroll requires positive steps".into());
            }
            return Ok((MouseAction::PRESS, Some(button), steps));
        }
        _ => return Err("Unknown mouse action".into()),
    };
    let button = match input.button.as_deref() {
        Some("left") => Some(MouseButton::LEFT),
        Some("middle") => Some(MouseButton::MIDDLE),
        Some("right") => Some(MouseButton::RIGHT),
        None if action == MouseAction::MOTION => None,
        _ => return Err("Mouse button must be left, middle or right".into()),
    };
    Ok((action, button, 1))
}
