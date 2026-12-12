use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly, sel};
use objc2_app_kit::{
    NSApplication, NSBackingStoreType, NSBox, NSBoxType, NSButton, NSColor, NSFont, NSImage,
    NSImageSymbolConfiguration, NSImageView, NSLineBreakMode, NSMenu, NSMenuItem, NSTextField,
    NSTitlePosition, NSView, NSWindow, NSWindowStyleMask, NSWindowTitleVisibility, NSWorkspace,
};
use objc2_foundation::{NSPoint, NSProcessInfo, NSRect, NSSize, NSString, ns_string};

use crate::Delegate;
use crate::app_icon::AppIcon;
use crate::permissions::{Operation, Permission, Permissions};

pub struct View {
    pub window: Retained<NSWindow>,
    pub path: Retained<NSTextField>,
    icon: Retained<AppIcon>,
    copy: Retained<NSButton>,
    reveal: Retained<NSButton>,
    control: Row,
    screen: Row,
    message: Retained<NSTextField>,
    refresh: Retained<NSButton>,
    done: Retained<NSButton>,
}

struct Row {
    status: Retained<NSTextField>,
    settings: Retained<NSButton>,
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn label(parent: &NSView, text: &str, size: f64, frame: NSRect) -> Retained<NSTextField> {
    let field = NSTextField::labelWithString(&NSString::from_str(text), parent.mtm());
    field.setFrame(frame);
    field.setFont(Some(&NSFont::systemFontOfSize(size)));
    parent.addSubview(&field);
    field
}

fn button(parent: &NSView, title: &str, frame: NSRect) -> Retained<NSButton> {
    let title = NSString::from_str(title);
    // SAFETY: 所有按钮在显示前统一绑定委托和动作。
    let button =
        unsafe { NSButton::buttonWithTitle_target_action(&title, None, None, parent.mtm()) };
    button.setFrame(frame);
    parent.addSubview(&button);
    button
}

fn symbol(parent: &NSView, name: &str, color: &NSColor, size: f64, frame: NSRect) {
    if let Some(image) =
        NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None)
    {
        let view = NSImageView::imageViewWithImage(&image, parent.mtm());
        view.setSymbolConfiguration(Some(
            &NSImageSymbolConfiguration::configurationWithPointSize_weight(size, 0.0),
        ));
        view.setContentTintColor(Some(color));
        view.setFrame(frame);
        parent.addSubview(&view);
    }
}

impl Row {
    fn new(parent: &NSView, y: f64, title: &str, icon: &str, color: &NSColor) -> Self {
        symbol(parent, icon, color, 23.0, rect(44.0, y - 18.0, 38.0, 36.0));
        let heading = label(parent, title, 14.0, rect(96.0, y + 1.0, 304.0, 21.0));
        heading.setFont(Some(&NSFont::boldSystemFontOfSize(14.0)));
        let status = label(parent, "", 12.0, rect(96.0, y - 21.0, 304.0, 19.0));
        let settings = button(parent, "前往设置…", rect(414.0, y - 16.0, 112.0, 32.0));
        settings.setToolTip(Some(&NSString::from_str(&format!("设置{title}权限"))));
        Self { status, settings }
    }

    fn update(&self, text: &str, allowed: bool, can_request: bool) {
        self.status.setStringValue(&NSString::from_str(text));
        let color = if allowed {
            NSColor::systemGreenColor()
        } else {
            NSColor::secondaryLabelColor()
        };
        self.status.setTextColor(Some(&color));
        self.settings.setEnabled(can_request && !allowed);
    }
}

impl View {
    pub fn new(app: &NSApplication, mtm: MainThreadMarker) -> Self {
        menu(app, mtm);
        // SAFETY: 委托持有窗口，关闭时由 AppKit 自动释放会导致重复释放。
        let window = unsafe {
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                rect(0.0, 0.0, 570.0, 420.0),
                NSWindowStyleMask::Titled
                    | NSWindowStyleMask::Closable
                    | NSWindowStyleMask::Miniaturizable,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window
        };
        window.setTitle(ns_string!("PiPython Setup"));
        window.setTitleVisibility(NSWindowTitleVisibility::Hidden);
        window.setTitlebarAppearsTransparent(true);
        window.center();

        let parent = window.contentView().unwrap();
        symbol(
            &parent,
            "lock.shield.fill",
            &NSColor::controlAccentColor(),
            36.0,
            rect(23.0, 361.0, 48.0, 48.0),
        );
        let heading = label(
            &parent,
            "PiPython 权限设置",
            21.0,
            rect(82.0, 382.0, 450.0, 30.0),
        );
        heading.setFont(Some(&NSFont::boldSystemFontOfSize(21.0)));
        label(
            &parent,
            "在系统设置中为 PiPython.app 开启以下权限。",
            13.0,
            rect(82.0, 359.0, 450.0, 21.0),
        );
        let name = label(
            &parent,
            "PiPython.app",
            15.0,
            rect(96.0, 309.0, 200.0, 23.0),
        );
        name.setFont(Some(&NSFont::boldSystemFontOfSize(15.0)));
        let path = label(&parent, "", 13.0, rect(96.0, 283.0, 448.0, 21.0));
        path.setLineBreakMode(NSLineBreakMode::ByTruncatingMiddle);
        path.setSelectable(true);
        let icon = AppIcon::new(&path, rect(24.0, 263.0, 64.0, 64.0));
        parent.addSubview(&icon);
        let copy = button(&parent, "复制路径", rect(302.0, 305.0, 96.0, 32.0));
        let reveal = button(&parent, "在 Finder 中显示", rect(400.0, 305.0, 147.0, 32.0));
        let drag_hint = label(
            &parent,
            "将左侧图标拖到权限列表，或点“+”后拖入文件选择窗口。",
            12.0,
            rect(96.0, 261.0, 448.0, 19.0),
        );
        drag_hint.setTextColor(Some(&NSColor::secondaryLabelColor()));

        let card = NSBox::initWithFrame(NSBox::alloc(mtm), rect(26.0, 84.0, 518.0, 154.0));
        card.setBoxType(NSBoxType::Custom);
        card.setTitlePosition(NSTitlePosition::NoTitle);
        card.setCornerRadius(14.0);
        card.setBorderWidth(0.5);
        card.setBorderColor(&NSColor::separatorColor());
        card.setFillColor(&NSColor::controlBackgroundColor());
        parent.addSubview(&card);
        let divider = NSBox::initWithFrame(NSBox::alloc(mtm), rect(96.0, 160.0, 427.0, 2.0));
        divider.setBoxType(NSBoxType::Separator);
        parent.addSubview(&divider);
        let control = Row::new(
            &parent,
            199.0,
            "控制电脑",
            "cursorarrow.click.2",
            &NSColor::systemIndigoColor(),
        );
        control.status.setToolTip(Some(ns_string!(
            "界面访问使用辅助功能（AX），键鼠事件使用 PostEvent。"
        )));
        let screen = Row::new(
            &parent,
            123.0,
            "屏幕录制",
            "display",
            &NSColor::systemTealColor(),
        );

        let message = NSTextField::wrappingLabelWithString(ns_string!(""), mtm);
        message.setFrame(rect(26.0, 13.0, 300.0, 48.0));
        message.setFont(Some(&NSFont::systemFontOfSize(12.0)));
        message.setMaximumNumberOfLines(2);
        message.setSelectable(true);
        parent.addSubview(&message);
        let refresh = button(&parent, "重新检查", rect(333.0, 22.0, 110.0, 32.0));
        let done = button(&parent, "完成", rect(447.0, 22.0, 100.0, 32.0));
        done.setKeyEquivalent(ns_string!("\r"));
        Self {
            window,
            path,
            icon,
            copy,
            reveal,
            control,
            screen,
            message,
            refresh,
            done,
        }
    }

    pub fn connect(&self, delegate: &Delegate) {
        for (button, action) in [
            (&self.control.settings, sel!(setupControl:)),
            (&self.screen.settings, sel!(setupScreen:)),
            (&self.copy, sel!(copyPath:)),
            (&self.reveal, sel!(reveal:)),
            (&self.refresh, sel!(refresh:)),
            (&self.done, sel!(done:)),
        ] {
            // SAFETY: 委托的生命周期覆盖窗口，表中方法都接收一个 NSButton。
            unsafe {
                button.setTarget(Some(delegate));
                button.setAction(Some(action));
            }
        }
    }

    pub fn show_status(&self, status: Option<&Permissions>, busy: Option<Operation>) {
        let describe = |value| if value { "已允许" } else { "未允许" };
        let control = status.is_some_and(|p| Permission::Control.granted(p));
        let screen = status.is_some_and(|p| p.screen);
        let ready = status.is_some() && busy.is_none();
        if let Some(p) = status {
            let path = NSString::from_str(&p.app);
            if self.path.stringValue() != path {
                self.path.setStringValue(&path);
                self.path.setToolTip(Some(&path));
                let image = NSWorkspace::sharedWorkspace().iconForFile(&path);
                self.icon.setImage(Some(&image));
            }
            let details = format!(
                "界面访问：{}    键鼠事件：{}",
                describe(p.ax),
                describe(p.post)
            );
            self.control.update(&details, control, ready);
            self.screen.update(describe(screen), screen, ready);
        } else {
            let unknown = if busy.is_some() {
                "正在检查…"
            } else {
                "未能检查"
            };
            self.path.setStringValue(ns_string!(""));
            self.path.setToolTip(None);
            self.control.update(unknown, false, false);
            self.screen.update(unknown, false, false);
        }
        self.reveal.setEnabled(status.is_some());
        self.copy.setEnabled(status.is_some());
        self.icon.setHidden(status.is_none());
        self.refresh.setEnabled(busy.is_none());
        self.done.setEnabled(ready && control && screen);
        let hint = match busy {
            Some(Operation::Request(Permission::Control)) => control_hint(),
            Some(Operation::Request(Permission::Screen)) => {
                "请在系统提示中允许 PiPython 录制屏幕。"
            }
            Some(Operation::Check) => "正在检查 PiPython 的权限…",
            None if control && screen => "权限已就绪。点击“完成”关闭向导。",
            None if !control => control_hint(),
            None => "在系统设置中允许 PiPython 录制屏幕。\n返回此窗口时会自动复查。",
        };
        self.message.setStringValue(&NSString::from_str(hint));
        self.message
            .setTextColor(Some(&NSColor::secondaryLabelColor()));
        self.message.setToolTip(None);
    }

    pub fn error(&self, error: &str) {
        let text = NSString::from_str(error);
        self.message.setStringValue(&text);
        self.message.setToolTip(Some(&text));
        self.message.setTextColor(Some(&NSColor::systemRedColor()));
    }
}

fn control_hint() -> &'static str {
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    if version.majorVersion >= 27 {
        "在“系统与 App 保护覆盖”中允许 PiPython。\n返回此窗口时会自动复查。"
    } else {
        "在“辅助功能”中允许 PiPython。\n返回此窗口时会自动复查。"
    }
}

fn menu(app: &NSApplication, mtm: MainThreadMarker) {
    let bar = NSMenu::new(mtm);
    let item = NSMenuItem::new(mtm);
    bar.addItem(&item);
    let menu = NSMenu::new(mtm);
    item.setSubmenu(Some(&menu));
    for (title, action, key) in [
        ("复制", sel!(copy:), "c"),
        ("关闭窗口", sel!(performClose:), "w"),
        ("退出 PiPython Setup", sel!(terminate:), "q"),
    ] {
        // SAFETY: 标准动作交给 AppKit 的响应链处理。
        unsafe {
            menu.addItemWithTitle_action_keyEquivalent(
                &NSString::from_str(title),
                Some(action),
                &NSString::from_str(key),
            );
        }
    }
    app.setMainMenu(Some(&bar));
}
