use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{AnyThread, DefinedClass, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSCursor, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession,
    NSDraggingSource, NSEvent, NSImageScaling, NSImageView, NSTextField,
};
use objc2_foundation::{NSArray, NSObjectProtocol, NSRect, NSURL, ns_string};

define_class!(
    // SAFETY: 使用 NSImageView 的指定初始化方法，所有事件均由 AppKit 在主线程分派。
    #[unsafe(super = NSImageView)]
    #[ivars = Retained<NSTextField>]
    pub struct AppIcon;

    unsafe impl NSObjectProtocol for AppIcon {}

    unsafe impl NSDraggingSource for AppIcon {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operations(&self, _: &NSDraggingSession, _: NSDraggingContext) -> NSDragOperation {
            NSDragOperation::Copy | NSDragOperation::Link | NSDragOperation::Generic
        }
    }

    impl AppIcon {
        #[unsafe(method(acceptsFirstMouse:))]
        fn first_mouse(&self, _: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(resetCursorRects))]
        fn reset_cursor(&self) {
            self.addCursorRect_cursor(self.bounds(), &NSCursor::openHandCursor());
        }

        // 让 AppKit 继续分发 mouseDragged:，避免 NSControl 在按下时接管整个手势。
        #[unsafe(method(mouseDown:))]
        fn pressed(&self, _: &NSEvent) {}

        #[unsafe(method(mouseDragged:))]
        fn drag(&self, event: &NSEvent) {
            let Some(image) = self.image() else { return };
            let url = NSURL::fileURLWithPath(&self.ivars().stringValue());
            let item = NSDraggingItem::initWithPasteboardWriter(
                NSDraggingItem::alloc(), ProtocolObject::from_ref(&*url),
            );
            // SAFETY: 拖动预览接受 NSImage；拖放的数据由文件 URL 提供。
            unsafe { item.setDraggingFrame_contents(self.bounds(), Some(&image)) };
            self.beginDraggingSessionWithItems_event_source(
                &NSArray::from_retained_slice(&[item]), event, ProtocolObject::from_ref(self),
            );
        }
    }
);

impl AppIcon {
    pub fn new(path: &Retained<NSTextField>, frame: NSRect) -> Retained<Self> {
        let icon = Self::alloc(path.mtm()).set_ivars(path.clone());
        // SAFETY: NSImageView 的 initWithFrame: 接收一个 NSRect。
        let icon: Retained<Self> = unsafe { msg_send![super(icon), initWithFrame: frame] };
        icon.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
        icon.setToolTip(Some(ns_string!(
            "拖动 PiPython.app 到权限列表或文件选择窗口"
        )));
        icon
    }
}
