use nsh_platform_macos::AppView;
use objc2::{
    MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::ProtocolObject, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate,
    NSApplicationTerminateReply, NSAutoresizingMaskOptions as Resize, NSBackingStoreType, NSColor,
    NSEvent, NSEventModifierFlags, NSEventType, NSFont, NSLineBreakMode, NSMenu, NSMenuItem,
    NSTextField, NSView, NSWindow, NSWindowDelegate, NSWindowStyleMask as Style,
};
use objc2_foundation::{
    NSNotification, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
};

use crate::transport::Target;

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PiSurfaceDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSWindowDelegate for Delegate {
        #[unsafe(method(windowWillClose:))]
        fn closing(&self, _: &NSNotification) {
            stop(&NSApplication::sharedApplication(self.mtm()));
        }
    }

    unsafe impl NSApplicationDelegate for Delegate {
        #[unsafe(method(applicationShouldTerminate:))]
        fn quit(&self, app: &NSApplication) -> NSApplicationTerminateReply {
            stop(app);
            // Returning from run() lets Rust close the Rex tunnel before exit.
            NSApplicationTerminateReply::TerminateCancel
        }
    }
);

pub fn stop(app: &NSApplication) {
    app.stop(None);
    // stop: takes effect after the next event, even when invoked from a dispatch block.
    if let Some(event) = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
        NSEventType::ApplicationDefined, NSPoint::default(), NSEventModifierFlags::empty(), 0.0, 0, None, 0, 0, 0,
    ) {
        app.postEvent_atStart(&event, true);
    }
}

fn menu(app: &NSApplication, mtm: MainThreadMarker) {
    let bar = NSMenu::new(mtm);
    let submenu = |name: &str| {
        let item = NSMenuItem::new(mtm);
        bar.addItem(&item);
        let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(name));
        item.setSubmenu(Some(&menu));
        menu
    };
    let main = submenu("Pi Surface");
    let edit = submenu("Edit");
    for (menu, name, action, key) in [
        (&main, "Close Window", sel!(performClose:), "w"),
        (&main, "Quit Pi Surface", sel!(terminate:), "q"),
        (&edit, "Undo", sel!(undo:), "z"),
        (&edit, "Cut", sel!(cut:), "x"),
        (&edit, "Copy", sel!(copy:), "c"),
        (&edit, "Paste", sel!(paste:), "v"),
        (&edit, "Select All", sel!(selectAll:), "a"),
    ] {
        // SAFETY: these are standard single-sender AppKit responder actions.
        unsafe {
            menu.addItemWithTitle_action_keyEquivalent(
                &NSString::from_str(name),
                Some(action),
                &NSString::from_str(key),
            );
        }
    }
    app.setMainMenu(Some(&bar));
}

pub struct Shell {
    window: Retained<NSWindow>,
    _delegate: Retained<Delegate>,
    content: Retained<NSView>,
    status: Retained<NSTextField>,
    details: Retained<NSTextField>,
    source: String,
}

impl Shell {
    pub fn new(mtm: MainThreadMarker, target: Option<&Target>) -> Self {
        let app = NSApplication::sharedApplication(mtm);
        // Duplicate launchers and --check never enter the Dock or take focus.
        app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
        // SAFETY: the delegate has no ivars, and both weak delegate references
        // are backed by the retained value in Shell for the whole event loop.
        let delegate: Retained<Delegate> = unsafe { msg_send![Delegate::alloc(mtm), init] };
        app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        let rect = NSRect::new(NSPoint::default(), NSSize::new(940.0, 680.0));
        let style = Style::Titled | Style::Closable | Style::Miniaturizable | Style::Resizable;
        // SAFETY: AppKit runs on the main thread and Shell owns the window after close.
        let window = unsafe {
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                rect,
                style,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window
        };
        window.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        window.setTitle(&NSString::from_str("Pi Surface"));
        window.setContentMinSize(NSSize::new(460.0, 260.0));
        let root = NSView::initWithFrame(NSView::alloc(mtm), rect);
        window.setContentView(Some(&root));
        let content = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(
                NSPoint::new(0.0, 50.0),
                NSSize::new(rect.size.width, rect.size.height - 50.0),
            ),
        );
        content.setAutoresizingMask(Resize::ViewWidthSizable | Resize::ViewHeightSizable);
        content.setClipsToBounds(true);
        root.addSubview(&content);
        let label = |y, size| {
            let field = NSTextField::labelWithString(&NSString::from_str(""), mtm);
            field.setFrame(NSRect::new(
                NSPoint::new(14.0, y),
                NSSize::new(rect.size.width - 28.0, 18.0),
            ));
            field.setAutoresizingMask(Resize::ViewWidthSizable | Resize::ViewMaxYMargin);
            field.setFont(Some(&NSFont::systemFontOfSize(size)));
            field.setUsesSingleLineMode(true);
            field.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
            field.setSelectable(true);
            root.addSubview(&field);
            field
        };
        let status = label(26.0, 13.0);
        let details = label(5.0, 12.0);
        let source = target.map_or_else(String::new, |target| {
            window.center();
            let origin = match &target.origin {
                tlink::Origin::Rex { endpoint, block } => format!("Rex · {endpoint} · {block}"),
                _ => "本机".to_owned(),
            };
            format!("{origin} · Pi {}", target.session)
        });
        Self {
            window,
            _delegate: delegate,
            content,
            status,
            details,
            source,
        }
    }

    pub fn restore_frame(&self, key: uuid::Uuid) {
        let frame_name = NSString::from_str(&format!("Pi Surface {key}"));
        self.window.setFrameAutosaveName(&frame_name);
        self.window.setFrameUsingName(&frame_name);
    }

    pub fn activate(&self) {
        let app = NSApplication::sharedApplication(self.window.mtm());
        if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
            app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
            menu(&app, self.window.mtm());
        }
        app.unhide(None);
        if self.window.isMiniaturized() {
            self.window.deminiaturize(None);
        }
        self.window.makeKeyAndOrderFront(None);
        app.activate();
    }

    pub fn status(&self, connection: &str, detail: &str, error: bool) {
        let text = NSString::from_str(&format!("{connection}   ·   {}", self.source));
        self.status.setStringValue(&text);
        self.status.setToolTip(Some(&text));
        self.details
            .setStringValue(&NSString::from_str(&detail.replace(['\n', '\r'], " ")));
        self.details.setToolTip(Some(&NSString::from_str(detail)));
        let color = if error {
            NSColor::systemRedColor()
        } else {
            NSColor::secondaryLabelColor()
        };
        self.details.setTextColor(Some(&color));
    }

    pub fn stage(&self, app: &AppView) {
        let view = app.view();
        view.setFrame(self.content.bounds());
        view.setHidden(true);
        self.content.addSubview(&view);
    }

    pub fn reveal(&self, app: &AppView, title: &str) {
        let view = app.view();
        view.setHidden(false);
        self.window
            .setTitle(&NSString::from_str(&format!("{title} — Pi Surface")));
        if let Some(root) = view.subviews().firstObject() {
            self.window.makeFirstResponder(Some(&root));
        }
    }
}

pub fn mounted(app: &AppView) -> bool {
    // NSH 0.9 mounts OpenedWindowsHost even for an empty module. Wait for
    // an additional child; text and boxes may be backed only by CALayers.
    app.view().subviews().firstObject().is_some_and(|root| {
        root.subviews().count() > 1
            || root.layer().is_some_and(|layer| {
                // SAFETY: the root and its layer tree are accessed only on AppKit's main thread.
                unsafe { layer.sublayers() }.is_some_and(|layers| layers.count() > 1)
            })
    })
}
