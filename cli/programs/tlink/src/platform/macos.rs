use anyhow::Context;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::ProtocolObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationDelegate, NSEvent, NSEventModifierFlags, NSEventType,
};
use objc2_foundation::{
    NSArray, NSObject, NSObjectNSDelayedPerforming, NSObjectProtocol, NSPoint, NSURL,
};

const IDLE_SECONDS: f64 = 5.0 * 60.0;

struct DelegateIvars {
    dispatch: Box<dyn Fn(String)>,
    wakeup: Retained<NSEvent>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements and Delegate has no custom Drop.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSApplicationDelegate for Delegate {
        #[unsafe(method(application:openURLs:))]
        fn open_urls(&self, app: &NSApplication, urls: &NSArray<NSURL>) {
            self.reset_idle_timeout(app);
            for url in urls {
                if let Some(value) = url.absoluteString() {
                    (self.ivars().dispatch)(value.to_string());
                }
            }
        }
    }

    impl Delegate {
        #[unsafe(method(tlinkIdleTimeout:))]
        fn idle_timeout(&self, app: &NSApplication) {
            // A timer can fire while AppKit is waiting for the next event.
            // stop: takes effect only after that wait returns.
            app.stop(None);
            app.postEvent_atStart(&self.ivars().wakeup, true);
        }
    }
);

impl Delegate {
    fn cancel_idle_timeout(&self) {
        // SAFETY: This delegate schedules only tlinkIdleTimeout: on the main run loop.
        unsafe { NSObject::cancelPreviousPerformRequestsWithTarget(self) };
    }

    fn reset_idle_timeout(&self, app: &NSApplication) {
        self.cancel_idle_timeout();
        // SAFETY: tlinkIdleTimeout: takes the application as its sole argument.
        unsafe {
            self.performSelector_withObject_afterDelay(
                sel!(tlinkIdleTimeout:),
                Some(app),
                IDLE_SECONDS,
            );
        }
    }
}

fn wakeup_event() -> anyhow::Result<Retained<NSEvent>> {
    NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
        NSEventType::ApplicationDefined,
        NSPoint::ZERO,
        NSEventModifierFlags::empty(),
        0.0,
        0,
        None,
        0,
        0,
        0,
    )
    .context("could not create the AppKit wakeup event")
}

/// Runs AppKit on the main thread until five minutes pass without a URL.
/// `dispatch` runs on that thread and should enqueue work without blocking.
pub fn run(dispatch: impl Fn(String) + 'static) -> anyhow::Result<()> {
    let mtm = MainThreadMarker::new().context("tlink must run AppKit on the main thread")?;
    autoreleasepool(|_| {
        let app = NSApplication::sharedApplication(mtm);
        let delegate = Delegate::alloc(mtm).set_ivars(DelegateIvars {
            dispatch: Box::new(dispatch),
            wakeup: wakeup_event()?,
        });
        // SAFETY: The ivars are initialized before calling NSObject's init.
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };

        // AppKit holds a weak delegate and can deliver URLs during launch.
        app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        delegate.reset_idle_timeout(&app);
        app.run();
        delegate.cancel_idle_timeout();
        app.setDelegate(None);
        Ok(())
    })
}
