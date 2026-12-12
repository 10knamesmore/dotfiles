mod app_icon;
mod permissions;
mod view;

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationDelegate, NSButton, NSPasteboard, NSPasteboardTypeString,
    NSWorkspace,
};
use objc2_foundation::{
    NSBundle, NSNotification, NSObject, NSObjectNSDelayedPerforming, NSObjectProtocol, ns_string,
};
use permissions::{Job, Operation, Permission, Permissions};
use view::View;

struct State {
    view: View,
    permissions: RefCell<Option<Permissions>>,
    job: RefCell<Option<Job>>,
    queued: Cell<Option<Operation>>,
    watching: Cell<Option<(Permission, Instant)>>,
}

define_class!(
    // SAFETY: NSObject 无额外子类约束；窗口和委托只在 AppKit 主线程使用。
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = State]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSApplicationDelegate for Delegate {
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn launched(&self, _: &NSNotification) {
            self.ivars().view.window.makeKeyAndOrderFront(None);
            self.start(Operation::Check);
        }

        #[unsafe(method(applicationDidBecomeActive:))]
        fn activated(&self, _: &NSNotification) {
            self.start(Operation::Check);
        }

        #[unsafe(method(applicationShouldTerminateAfterLastWindowClosed:))]
        fn quit_on_close(&self, _: &NSApplication) -> bool {
            true
        }

        #[unsafe(method(applicationWillTerminate:))]
        fn terminating(&self, _: &NSNotification) {
            if let Some(job) = self.ivars().job.take() {
                job.cancel();
            }
        }
    }

    impl Delegate {
        #[unsafe(method(setupControl:))]
        fn control(&self, _: &NSButton) {
            self.user_action(Operation::Request(Permission::Control));
        }

        #[unsafe(method(setupScreen:))]
        fn screen(&self, _: &NSButton) {
            self.user_action(Operation::Request(Permission::Screen));
        }

        #[unsafe(method(refresh:))]
        fn refresh(&self, _: &NSButton) {
            self.user_action(Operation::Check);
        }

        #[unsafe(method(reveal:))]
        fn reveal(&self, _: &NSButton) {
            let view = &self.ivars().view;
            let path = view.path.stringValue();
            if !NSWorkspace::sharedWorkspace().selectFile_inFileViewerRootedAtPath(
                Some(&path), ns_string!("")
            ) {
                view.error("无法在 Finder 中显示 PiPython.app，请检查安装路径。");
            }
        }

        #[unsafe(method(copyPath:))]
        fn copy_path(&self, _: &NSButton) {
            let view = &self.ivars().view;
            let clipboard = NSPasteboard::generalPasteboard();
            clipboard.clearContents();
            // SAFETY: NSPasteboardTypeString 是 AppKit 定义的只读字符串常量。
            if !clipboard.setString_forType(&view.path.stringValue(), unsafe { NSPasteboardTypeString }) {
                view.error("无法复制路径。请选择路径后按 ⌘C。");
            }
        }

        #[unsafe(method(done:))]
        fn done(&self, _: &NSButton) {
            self.ivars().view.window.close();
        }

        #[unsafe(method(tick:))]
        fn tick(&self, _: Option<&AnyObject>) {
            let state = self.ivars();
            let Some(job) = state.job.take() else {
                self.start(Operation::Check);
                return;
            };
            if !job.finished() {
                state.job.replace(Some(job));
                self.schedule(0.15);
                return;
            }
            let queued = state.queued.take();
            let operation = job.operation;
            match (job.finish(), queued) {
                (Err(_), Some(next)) => self.start(next),
                (Err(error), None) => self.fail(&error),
                (Ok(status), queued) => self.checked(status, operation, queued),
            }
        }
    }
);

impl Delegate {
    fn user_action(&self, op: Operation) {
        let state = self.ivars();
        let running = state.job.borrow().as_ref().map(|job| job.operation);
        match (running, state.queued.get()) {
            (None, _) => self.start(op),
            (Some(Operation::Check), None | Some(Operation::Check)) => {
                // 激活窗口时可能已在复查。保留用户的点击，设置请求优先于再次复查。
                state.queued.set(Some(op));
                if matches!(op, Operation::Request(_)) {
                    state
                        .view
                        .show_status(state.permissions.borrow().as_ref(), Some(op));
                }
            }
            _ => {}
        }
    }

    fn checked(&self, status: Permissions, operation: Operation, queued: Option<Operation>) {
        let state = self.ivars();
        if let Operation::Request(permission) = operation {
            let deadline = Instant::now() + Duration::from_secs(90);
            state.watching.set(Some((permission, deadline)));
        }
        if let Some(next) = queued
            && !matches!(next, Operation::Request(p) if p.granted(&status))
        {
            state.permissions.replace(Some(status));
            self.start(next);
            return;
        }
        if let Some((permission, deadline)) = state.watching.get() {
            if permission.granted(&status) || Instant::now() >= deadline {
                state.watching.set(None);
            } else {
                self.schedule(3.0);
            }
        }
        state.view.show_status(Some(&status), None);
        state.permissions.replace(Some(status));
    }

    fn start(&self, op: Operation) {
        let state = self.ivars();
        if state.job.borrow().is_some() {
            return;
        }
        if let Operation::Request(permission) = op {
            let current = state.permissions.borrow();
            if current.as_ref().is_none_or(|p| permission.granted(p)) {
                return;
            }
        }
        // SAFETY: 本委托只为 tick: 安排延迟调用。立即复查取代尚未触发的定时复查。
        unsafe { NSObject::cancelPreviousPerformRequestsWithTarget(self) };
        let Some(resources) = NSBundle::mainBundle().resourcePath() else {
            self.fail("找不到应用资源，请重新安装 PiPython Setup。");
            return;
        };
        match Job::start(op, PathBuf::from(resources.to_string())) {
            Ok(job) => {
                state.job.replace(Some(job));
                let current = state.permissions.borrow();
                if current.is_none() || matches!(op, Operation::Request(_)) {
                    state.view.show_status(current.as_ref(), Some(op));
                }
                self.schedule(0.15);
            }
            Err(error) => self.fail(&error),
        }
    }

    fn fail(&self, error: &str) {
        let state = self.ivars();
        state.watching.set(None);
        state
            .view
            .show_status(state.permissions.borrow().as_ref(), None);
        state.view.error(error);
    }

    fn schedule(&self, seconds: f64) {
        // SAFETY: tick: 在当前主线程接收可为空的对象参数。
        unsafe { self.performSelector_withObject_afterDelay(sel!(tick:), None, seconds) };
    }
}

fn main() {
    let mtm = MainThreadMarker::new().unwrap();
    autoreleasepool(|_| {
        let app = NSApplication::sharedApplication(mtm);
        let delegate = Delegate::alloc(mtm).set_ivars(State {
            view: View::new(&app, mtm),
            permissions: RefCell::default(),
            job: RefCell::default(),
            queued: Cell::default(),
            watching: Cell::default(),
        });
        // SAFETY: 已初始化委托的全部字段，调用 NSObject 的 init。
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        delegate.ivars().view.connect(&delegate);
        app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        app.run();
    });
}
