use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use dispatch2::DispatchQueue;
use nsh_engine::{AppError, Bundle, CacheOptions, StorageBackend, StorageChange, Trial};
use nsh_platform_macos::{AppOptions, AppView};
use objc2::{MainThreadMarker, rc::autoreleasepool};
use objc2_app_kit::NSApplication;
use serde_json::Value;
use tokio::{
    runtime::{Handle, Runtime},
    sync::oneshot,
    task::JoinHandle,
};

use crate::{
    appkit::{self, Shell},
    compiler,
    rpc::{Connection, Snapshot},
    transport::{self, Target},
};

thread_local! {
    static WINDOW: RefCell<Option<Window>> = const { RefCell::new(None) };
}

pub fn post(action: impl FnOnce(&mut Window) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        WINDOW.with_borrow_mut(|slot| {
            if let Some(ui) = slot {
                action(ui);
            }
        });
    });
}

/// Apply backpressure to the socket when the main queue is busy.
pub async fn deliver(action: impl FnOnce(&mut Window) + Send + 'static) {
    let (done, wait) = oneshot::channel();
    post(move |ui| {
        action(ui);
        let _ = done.send(());
    });
    let _ = wait.await;
}

pub enum Launch {
    Session(Target),
    Check(String),
}

pub fn run(launch: Launch, runtime: &Runtime) -> anyhow::Result<()> {
    let mtm = MainThreadMarker::new().expect("AppKit main thread");
    log::set_logger(&JsErrors).map_err(|e| anyhow::anyhow!("{e}"))?;
    log::set_max_level(log::LevelFilter::Error);
    autoreleasepool(|_| {
        nsh_platform_macos::set_ui_sets(vec![nsh_base::registry()]);
        let target = match &launch {
            Launch::Session(target) => Some(target),
            Launch::Check(_) => None,
        };
        let shell = Shell::new(mtm, target);
        shell.status("正在连接", "等待 Pi 会话响应…", false);
        WINDOW.set(Some(Window {
            mtm,
            check: target.is_none(),
            shown: false,
            runtime: runtime.handle().clone(),
            shell,
            connection: None,
            offline: None,
            active: None,
            pending: None,
            failure: None,
        }));
        let (stop, quit) = oneshot::channel();
        let worker = match launch {
            Launch::Session(target) => Some(runtime.spawn(transport::run(target, quit))),
            Launch::Check(source) => {
                post(move |ui| {
                    ui.update(Snapshot {
                        revision: 1,
                        source,
                        title: "App.tsx".to_owned(),
                        location: Value::Null,
                    })
                });
                None
            }
        };
        NSApplication::sharedApplication(mtm).run();
        let _ = stop.send(());
        let ui = WINDOW.take().unwrap();
        if let Some(worker) = worker {
            drop(ui);
            runtime.block_on(worker)?;
        } else {
            if let Some((_, message)) = ui.failure {
                anyhow::bail!("{message}");
            }
            anyhow::ensure!(ui.active.is_some(), "App.tsx did not mount");
        }
        Ok(())
    })
}

struct TransientStorage;

impl StorageBackend for TransientStorage {
    fn load(&self) -> Result<BTreeMap<String, String>, String> {
        Ok(BTreeMap::new())
    }
    fn write(&self, _: StorageChange) -> Result<(), String> {
        Ok(())
    }
}

#[derive(Debug)]
struct Monitor(u64);

impl Trial for Monitor {
    fn healthy(&self) {}
    fn failed(&self, error: &AppError) {
        let revision = self.0;
        let message = error.to_string();
        post(move |ui| ui.failed(revision, message));
    }
}

// Trial reports fatal failures with a revision. NSH 0.9 emits callback
// exceptions and unhandled rejections through the engine's JS log instead.
struct JsErrors;

impl log::Log for JsErrors {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        metadata.level() == log::Level::Error && metadata.target() == "js"
    }

    fn log(&self, record: &log::Record<'_>) {
        static QUEUED: AtomicBool = AtomicBool::new(false);
        if !self.enabled(record.metadata())
            || !record
                .module_path()
                .is_some_and(|p| p.starts_with("nsh_engine::script"))
        {
            return;
        }
        let message = record.args().to_string();
        if !(message.starts_with("uncaught exception:")
            || message.starts_with("unhandled rejection:"))
            || QUEUED.swap(true, Ordering::Relaxed)
        {
            return;
        }
        post(move |ui| {
            QUEUED.store(false, Ordering::Relaxed);
            // A log contains no engine identifier. When both revisions are
            // running, avoid attributing an old callback to the new one.
            if ui.failure.is_some() {
                return;
            }
            let revision = match (&ui.active, &ui.pending) {
                (Some(app), None) => app.revision,
                (None, Some(pending)) => pending.revision,
                _ => return,
            };
            ui.failed(revision, message);
        });
    }

    fn flush(&self) {}
}

struct Running {
    revision: u64,
    view: Rc<AppView>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.view.stop();
        self.view.view().removeFromSuperview();
    }
}

enum Loading {
    Compiling(JoinHandle<()>),
    Mounting { app: Rc<Running>, started: Instant },
}

struct Pending {
    revision: u64,
    title: String,
    location: Value,
    loading: Loading,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if let Loading::Compiling(task) = &self.loading {
            task.abort();
        }
    }
}

pub struct Window {
    mtm: MainThreadMarker,
    check: bool,
    shown: bool,
    runtime: Handle,
    shell: Shell,
    connection: Option<Connection>,
    offline: Option<String>,
    active: Option<Rc<Running>>,
    pending: Option<Pending>,
    failure: Option<(u64, String)>,
}

impl Window {
    pub fn activate(&mut self) {
        if !self.check {
            self.shell.activate();
            self.shown = true;
        }
    }

    pub fn claimed(&mut self, key: uuid::Uuid) {
        self.shell.restore_frame(key);
        if !self.shown {
            self.activate();
        }
    }

    pub fn close(&self) {
        appkit::stop(&NSApplication::sharedApplication(self.mtm));
    }

    pub fn connected(&mut self, connection: Connection, snapshot: Snapshot) {
        if let Some(app) = &self.active {
            connection.bind(&app.view.host());
        }
        if let Some(Pending {
            loading: Loading::Mounting { app, .. },
            ..
        }) = &self.pending
        {
            connection.bind(&app.view.host());
        }
        self.connection = Some(connection);
        self.offline = None;
        self.update(snapshot);
    }

    pub fn disconnected(&mut self, error: String) {
        if !self.shown {
            self.activate();
        }
        self.connection = None;
        self.offline = Some(error);
        self.refresh();
    }

    fn refresh(&self) {
        if let Some(error) = &self.offline {
            self.shell.status("连接断开，正在重试", error, true);
        } else if let Some((revision, message)) = &self.failure {
            let label = match &self.active {
                Some(app) if app.revision != *revision => {
                    format!("已连接 · 保留版本 {}", app.revision)
                }
                _ => "已连接".to_owned(),
            };
            self.shell
                .status(&label, &format!("版本 {revision} 出错：{message}"), true);
        } else if let Some(pending) = &self.pending {
            self.shell.status(
                "已连接",
                &format!("正在加载版本 {}…", pending.revision),
                false,
            );
        } else if let Some(app) = &self.active {
            self.shell
                .status("已连接", &format!("版本 {} · 运行中", app.revision), false);
        }
    }

    pub fn location(&mut self, location: Value) {
        if let Some(app) = &self.active {
            let _ = app.view.host().send("nvim.location", location.clone());
        }
        if let Some(pending) = &mut self.pending {
            match &pending.loading {
                Loading::Compiling(_) => pending.location = location,
                Loading::Mounting { app, .. } => {
                    let _ = app.view.host().send("nvim.location", location);
                }
            }
        }
    }

    pub fn update(&mut self, snapshot: Snapshot) {
        let Snapshot {
            revision,
            title,
            source,
            location,
        } = snapshot;
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.revision == revision)
        {
            self.location(location);
            self.refresh();
            return;
        }
        self.pending = None;
        if let Some((failed, message)) = &self.failure
            && *failed == revision
        {
            if let Some(connection) = &self.connection {
                connection.report(revision, Some(message));
            }
            self.location(location);
            self.refresh();
            return;
        }
        self.failure = None;
        if self
            .active
            .as_ref()
            .is_some_and(|app| app.revision == revision)
        {
            self.location(location);
            self.ready(revision);
            return;
        }
        if let Some(app) = &self.active {
            let _ = app.view.host().send("nvim.location", location.clone());
        }
        let task = self.runtime.spawn(async move {
            let compiled = compiler::compile(source).await;
            post(move |ui| match compiled {
                Ok(bundle) => ui.mount(revision, bundle),
                Err(error) => ui.failed(revision, format!("{error:#}")),
            });
        });
        self.pending = Some(Pending {
            revision,
            title,
            location,
            loading: Loading::Compiling(task),
        });
        self.refresh();
    }

    fn mount(&mut self, revision: u64, mut bundle: Bundle) {
        let Some(pending) = self.pending.as_mut().filter(|p| p.revision == revision) else {
            return;
        };
        let view = AppView::new(
            self.mtm,
            AppOptions {
                limits: compiler::limits(),
                cache: CacheOptions::off(),
                storage: Some(Arc::new(TransientStorage)),
                ..AppOptions::default()
            },
        );
        let host = view.host();
        host.set_params(
            [
                ("title".to_owned(), Value::String(pending.title.clone())),
                ("location".to_owned(), pending.location.take()),
            ]
            .into_iter()
            .collect(),
        );
        if let Some(connection) = &self.connection {
            connection.bind(&host);
        } else {
            for name in compiler::ACTIONS {
                host.handle(name, |call| {
                    call.reject("Pi disconnected; request not sent")
                });
            }
        }
        bundle.trial = Some(Arc::new(Monitor(revision)));
        self.shell.stage(&view);
        view.load(bundle.into());
        pending.loading = Loading::Mounting {
            app: Rc::new(Running { revision, view }),
            started: Instant::now(),
        };
        self.check_mount(revision);
    }

    fn check_mount(&mut self, revision: u64) {
        let Some(pending) = self.pending.as_ref().filter(|p| p.revision == revision) else {
            return;
        };
        let Loading::Mounting { app, started } = &pending.loading else {
            return;
        };
        if appkit::mounted(&app.view) {
            self.shell.reveal(&app.view, &pending.title);
            self.active = Some(app.clone());
            self.pending = None;
            self.failure = None;
            self.ready(revision);
        } else if started.elapsed() >= Duration::from_secs(5) {
            self.failed(
                revision,
                "App.tsx 没有显示内容，请检查 mount(App) 和根组件。".to_owned(),
            );
        } else {
            let next = Duration::from_millis(25).try_into().unwrap();
            let _ = DispatchQueue::main().after(next, move || {
                post(move |ui| ui.check_mount(revision));
            });
        }
    }

    fn ready(&self, revision: u64) {
        if self.check {
            self.close();
        }
        if let Some(connection) = &self.connection {
            connection.report(revision, None);
        }
        self.refresh();
    }

    fn failed(&mut self, revision: u64, mut message: String) {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.revision == revision)
        {
            self.pending = None;
        } else if !self
            .active
            .as_ref()
            .is_some_and(|app| app.revision == revision)
        {
            return;
        }
        message.truncate(message.floor_char_boundary(16 * 1024));
        if let Some(connection) = &self.connection {
            connection.report(revision, Some(&message));
        }
        self.failure = Some((revision, message));
        self.refresh();
        if self.check {
            self.close();
        }
    }
}
