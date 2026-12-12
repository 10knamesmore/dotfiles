use std::cell::Cell;
use std::io::{self, Write};
use std::{env, process, thread};

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::ProtocolObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate, NSBackingStoreType,
    NSButton, NSColor, NSPanel, NSScreen, NSStatusWindowLevel, NSWindowAnimationBehavior,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSObject, NSObjectProtocol, NSPoint, NSRect};
use objc2_quartz_core::CATransaction;

mod view;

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
    target: String,
    return_to: Option<String>,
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
        let available = screen.size.width - 24.;
        let (view, top) = match self.ivars().phase.get() {
            Phase::Asking => (self.request(available), (screen.size.height * 0.14).round()),
            Phase::Active => (self.active(available), 12.),
        };
        let size = view.frame().size;
        let origin = NSPoint::new(
            screen.origin.x + ((screen.size.width - size.width) / 2.).round(),
            screen.origin.y + (screen.size.height - size.height - top).max(0.),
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

        panel.setContentView(Some(&view));
        panel.orderFrontRegardless();
        panel.displayIfNeeded();
        panel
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
        let controller = Controller::alloc(mtm).set_ivars(State {
            target,
            return_to,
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
