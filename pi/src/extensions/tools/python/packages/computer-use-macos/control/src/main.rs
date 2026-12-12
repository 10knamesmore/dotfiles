use std::cell::Cell;
use std::io::{self, Write};
use std::{env, process, thread};

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{ProtocolObject, Sel};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate, NSBackingStoreType,
    NSButton, NSColor, NSFont, NSLineBreakMode, NSPanel, NSScreen, NSStatusWindowLevel,
    NSTextField, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{
    NSNotification, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, ns_string,
};
use objc2_quartz_core::CATransaction;

fn watch_worker() {
    for line in io::stdin().lines() {
        match line {
            Ok(line) if line != "close" => continue,
            _ => break,
        }
    }
    // EOF must dismiss the panel even while AppKit is tracking a mouse drag.
    process::exit(0);
}

fn send(event: &[u8]) {
    let mut out = io::stdout().lock();
    if out.write_all(event).and_then(|_| out.flush()).is_err() {
        process::exit(1);
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Asking,
    Active,
}

struct State {
    target: Retained<NSString>,
    handoff: Option<Retained<NSString>>,
    phase: Cell<Phase>,
    panels: Cell<Vec<Retained<NSPanel>>>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements. All AppKit state stays on the main thread.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = State]
    struct Controller;

    unsafe impl NSObjectProtocol for Controller {}

    unsafe impl NSApplicationDelegate for Controller {
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn launched(&self, _: &NSNotification) {
            self.show_panels();
        }

        #[unsafe(method(applicationDidChangeScreenParameters:))]
        fn screens_changed(&self, _: &NSNotification) {
            self.show_panels();
        }
    }

    impl Controller {
        #[unsafe(method(allow:))]
        fn allow(&self, _: &NSButton) {
            if self.ivars().phase.replace(Phase::Active) == Phase::Asking {
                self.show_panels();
                send(b"ready\n");
            }
        }

        #[unsafe(method(deny:))]
        fn deny(&self, _: &NSButton) {
            send(b"denied\n");
            process::exit(0);
        }

        #[unsafe(method(revoke:))]
        fn revoke(&self, _: &NSButton) {
            send(b"revoke\n");
            process::exit(0);
        }
    }
);

impl Controller {
    fn show_panels(&self) {
        let panels: Vec<_> = NSScreen::screens(self.mtm())
            .iter()
            .map(|screen| self.panel(screen.visibleFrame()))
            .collect();
        if !panels.iter().any(|panel| panel.isVisible()) {
            process::exit(1);
        }
        for old in self.ivars().panels.replace(panels) {
            old.orderOut(None);
        }
        // Submit the disconnect controls before the worker starts sending input.
        CATransaction::flush();
    }

    fn panel(&self, screen: NSRect) -> Retained<NSPanel> {
        let mtm = self.mtm();
        let phase = self.ivars().phase.get();
        let handoff = self.ivars().handoff.as_deref();
        let status = match (phase, handoff) {
            (_, Some(message)) => message,
            (Phase::Asking, None) => ns_string!("允许 Pi 接管前台？"),
            (Phase::Active, None) => ns_string!("Pi 已接管前台"),
        };
        let text_width = if handoff.is_some() { 256.0 } else { 156.0 };
        let width = text_width + if phase == Phase::Asking { 184.0 } else { 110.0 };
        let size = NSSize::new(width, 60.0);
        let origin = NSPoint::new(
            screen.origin.x + screen.size.width - width - 12.0,
            screen.origin.y + 12.0,
        );
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            NSRect::new(origin, size),
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setHidesOnDeactivate(false);
        panel.setCanHide(false);
        panel.setMovableByWindowBackground(true);
        panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
        panel.setLevel(NSStatusWindowLevel);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::CanJoinAllApplications
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(true);

        let view = NSVisualEffectView::initWithFrame(
            NSVisualEffectView::alloc(mtm),
            NSRect::new(NSPoint::ZERO, size),
        );
        view.setMaterial(NSVisualEffectMaterial::Popover);
        view.setState(NSVisualEffectState::Active);
        view.setWantsLayer(true);
        if let Some(layer) = view.layer() {
            layer.setCornerRadius(14.0);
            layer.setMasksToBounds(true);
        }

        let target = NSTextField::labelWithString(&self.ivars().target, mtm);
        target.setFont(Some(&NSFont::boldSystemFontOfSize(14.0)));
        target.setUsesSingleLineMode(true);
        target.setLineBreakMode(NSLineBreakMode::ByTruncatingMiddle);
        target.setToolTip(Some(&self.ivars().target));
        target.setFrame(NSRect::new(
            NSPoint::new(14.0, 30.0),
            NSSize::new(text_width, 20.0),
        ));
        view.addSubview(&target);

        let caption = NSTextField::labelWithString(status, mtm);
        caption.setUsesSingleLineMode(true);
        caption.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        caption.setToolTip(Some(status));
        caption.setFont(Some(&NSFont::systemFontOfSize(12.0)));
        caption.setTextColor(Some(&NSColor::secondaryLabelColor()));
        caption.setFrame(NSRect::new(
            NSPoint::new(14.0, 10.0),
            NSSize::new(text_width, 18.0),
        ));
        view.addSubview(&caption);

        match phase {
            Phase::Asking => {
                view.addSubview(&self.button(ns_string!("拒绝"), sel!(deny:), width - 164.0));
                let allow = self.button(ns_string!("允许"), sel!(allow:), width - 88.0);
                allow.setBezelColor(Some(&NSColor::controlAccentColor()));
                view.addSubview(&allow);
            }
            Phase::Active => {
                let revoke = self.button(ns_string!("断开"), sel!(revoke:), width - 88.0);
                revoke.setBezelColor(Some(&NSColor::systemRedColor()));
                view.addSubview(&revoke);
            }
        }
        panel.setContentView(Some(&view));
        panel.orderFrontRegardless();
        panel.displayIfNeeded();
        panel
    }

    fn button(&self, title: &NSString, action: Sel, x: f64) -> Retained<NSButton> {
        // SAFETY: All three selectors above take the sending NSButton. The controller
        // outlives every button and remains retained throughout app.run().
        let button = unsafe {
            NSButton::buttonWithTitle_target_action(title, Some(self), Some(action), self.mtm())
        };
        button.setRefusesFirstResponder(true);
        button.setFrame(NSRect::new(NSPoint::new(x, 14.0), NSSize::new(76.0, 32.0)));
        button
    }
}

fn main() -> Result<(), &'static str> {
    let mut args = env::args().skip(1);
    let target = args
        .next()
        .filter(|name| !name.trim().is_empty())
        .ok_or("usage: pi-control <application name> [return application]")?;
    let return_to = args.next();
    thread::spawn(watch_worker);
    let mtm = MainThreadMarker::new().unwrap();
    autoreleasepool(|_| {
        let app = NSApplication::sharedApplication(mtm);
        let accessory = NSApplicationActivationPolicy::Accessory;
        if app.activationPolicy() != accessory
            && !app.setActivationPolicy(accessory)
            && app.activationPolicy() != accessory
        {
            eprintln!("pi-control activation policy: {:?}", app.activationPolicy());
            return Err("could not start pi-control as an accessory");
        }
        let target = if return_to.is_some() {
            format!("将 {target} 移到虚拟屏")
        } else {
            target
        };
        let controller = Controller::alloc(mtm).set_ivars(State {
            target: NSString::from_str(&target),
            handoff: return_to
                .map(|name| NSString::from_str(&format!("短暂接管前台，然后切回 {name}"))),
            phase: Cell::new(Phase::Asking),
            panels: Cell::default(),
        });
        // SAFETY: State is initialized before calling NSObject's init.
        let controller: Retained<Controller> = unsafe { msg_send![super(controller), init] };
        app.setDelegate(Some(ProtocolObject::from_ref(&*controller)));
        app.run();
        Ok(())
    })
}
