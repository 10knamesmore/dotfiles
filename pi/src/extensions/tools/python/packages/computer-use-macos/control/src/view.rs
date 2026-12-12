use objc2::rc::Retained;
use objc2::runtime::Sel;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, sel};
use objc2_app_kit::{
    NSApplicationActivationPolicy, NSButton, NSColor, NSFont, NSFontWeightSemibold, NSImage,
    NSImageScaling, NSImageSymbolConfiguration, NSImageView, NSLineBreakMode, NSTextField, NSView,
    NSWorkspace,
};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString, ns_string};
use objc2_quartz_core::{CAGradientLayer, CALayer};

use super::Controller;

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn rgb(value: u32) -> Retained<NSColor> {
    let [_, r, g, b] = value.to_be_bytes();
    NSColor::colorWithSRGBRed_green_blue_alpha(
        f64::from(r) / 255.,
        f64::from(g) / 255.,
        f64::from(b) / 255.,
        1.,
    )
}

fn semibold(size: f64) -> Retained<NSFont> {
    // SAFETY: AppKit exports a constant font weight.
    NSFont::systemFontOfSize_weight(size, unsafe { NSFontWeightSemibold })
}

fn pill(view: &NSView, background: u32) -> Retained<CALayer> {
    view.setWantsLayer(true);
    let layer = view.layer().expect("layer-backed view");
    layer.setCornerRadius(view.bounds().size.height / 2.);
    layer.setBackgroundColor(Some(&rgb(background).CGColor()));
    layer
}

fn request_border(view: &NSView) {
    view.setWantsLayer(true);
    let bounds = view.bounds();
    let gradient = CAGradientLayer::layer();
    gradient.setFrame(bounds);
    gradient.setCornerRadius(bounds.size.height / 2.);
    gradient.setStartPoint(NSPoint::new(0., 0.7));
    gradient.setEndPoint(NSPoint::new(1., 0.3));
    let colors = [0x83c9ff, 0x5082ff, 0x9c89fa, 0xec9fde].map(|c| rgb(c).CGColor());
    let colors = NSArray::from_retained_slice(&colors);
    // SAFETY: CAGradientLayer expects an untyped array containing only CGColor objects.
    unsafe { gradient.setColors(Some(colors.cast_unchecked())) };
    let face = CALayer::layer();
    face.setFrame(rect(
        1.5,
        1.5,
        bounds.size.width - 3.,
        bounds.size.height - 3.,
    ));
    face.setCornerRadius(face.bounds().size.height / 2.);
    face.setBackgroundColor(Some(&rgb(0x111217).CGColor()));
    gradient.addSublayer(&face);
    view.layer()
        .expect("layer-backed view")
        .addSublayer(&gradient);
}

fn app_icon(view: &NSView, target: &str) {
    let apps = NSWorkspace::sharedWorkspace().runningApplications();
    let mut matches = apps.iter().filter(|app| {
        app.activationPolicy() == NSApplicationActivationPolicy::Regular
            && app
                .localizedName()
                .is_some_and(|name| name.to_string() == target)
    });
    let icon = NSImageView::initWithFrame(NSImageView::alloc(view.mtm()), rect(18., 15., 56., 56.));
    if let (Some(app), None) = (matches.next(), matches.next())
        && let Some(image) = app.icon()
    {
        icon.setImage(Some(&image));
        icon.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
    } else {
        let cursor = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            ns_string!("cursorarrow.rays"),
            None,
        );
        icon.setImage(cursor.as_deref());
        icon.setSymbolConfiguration(Some(
            &NSImageSymbolConfiguration::configurationWithPointSize_weight(28., 0.),
        ));
        icon.setContentTintColor(Some(&rgb(0xa1d1ff)));
    }
    view.addSubview(&icon);
}

fn label(mtm: MainThreadMarker, text: &str, font: &NSFont, ink: u32) -> Retained<NSTextField> {
    let text = NSString::from_str(text);
    let field = NSTextField::labelWithString(&text, mtm);
    field.setFont(Some(font));
    field.setTextColor(Some(&rgb(ink)));
    field.setUsesSingleLineMode(true);
    field.setLineBreakMode(NSLineBreakMode::ByTruncatingMiddle);
    field.setToolTip(Some(&text));
    field.sizeToFit();
    field
}

fn place_label(view: &NSView, field: &NSTextField, x: f64, center_y: f64, width: f64) {
    let height = field.frame().size.height;
    field.setFrame(rect(x, (center_y - height / 2.).round(), width, height));
    view.addSubview(field);
}

impl Controller {
    pub(super) fn request(&self, available: f64) -> Retained<NSView> {
        let mtm = self.mtm();
        let target = &self.ivars().target;
        let detail = match &self.ivars().return_to {
            Some(home) => format!("将{target}移到虚拟屏，切回 {home}"),
            None => format!("目标应用：{target}"),
        };
        let title = label(mtm, "Pi 请求接管前台", &semibold(18.), 0xffffff);
        let detail = label(mtm, &detail, &NSFont::systemFontOfSize(14.), 0xb7bac5);
        let width = (detail.frame().size.width + 296.)
            .ceil()
            .max(510.)
            .min(available);
        let view = NSView::initWithFrame(NSView::alloc(mtm), rect(0., 0., width, 86.));
        request_border(&view);
        app_icon(&view, target);
        place_label(&view, &title, 86., 56., width - 296.);
        place_label(&view, &detail, 86., 30., width - 296.);
        view.addSubview(&self.button(
            ns_string!("拒绝"),
            sel!(deny:),
            rect(width - 192., 22., 81., 42.),
            0x323339,
            0xffffff,
        ));
        view.addSubview(&self.button(
            ns_string!("允许"),
            sel!(allow:),
            rect(width - 101., 22., 81., 42.),
            0xa1d1ff,
            0x081e33,
        ));
        view
    }

    pub(super) fn active(&self, available: f64) -> Retained<NSView> {
        let mtm = self.mtm();
        let verb = if self.ivars().return_to.is_some() {
            "迁移"
        } else {
            "操作"
        };
        let message = format!("Pi 正在{verb}{}", self.ivars().target);
        let status = label(mtm, &message, &semibold(15.), 0xffffff);
        let width = (status.frame().size.width + 138.)
            .ceil()
            .max(314.)
            .min(available);
        let view = NSView::initWithFrame(NSView::alloc(mtm), rect(0., 0., width, 54.));
        let layer = pill(&view, 0x111217);
        layer.setBorderWidth(1.);
        layer.setBorderColor(Some(&rgb(0x414145).CGColor()));
        let dot = NSView::initWithFrame(NSView::alloc(mtm), rect(19., 22.5, 9., 9.));
        pill(&dot, 0xff5b5b);
        view.addSubview(&dot);
        place_label(&view, &status, 38., 27., width - 138.);
        view.addSubview(&self.button(
            ns_string!("断开"),
            sel!(revoke:),
            rect(width - 85., 9., 76., 36.),
            0x4a2125,
            0xff827e,
        ));
        view
    }

    fn button(
        &self,
        title: &NSString,
        action: Sel,
        frame: NSRect,
        background: u32,
        ink: u32,
    ) -> Retained<NSButton> {
        // SAFETY: Each selector takes the sending NSButton. The controller outlives all panels.
        let button = unsafe {
            NSButton::buttonWithTitle_target_action(title, Some(self), Some(action), self.mtm())
        };
        button.setRefusesFirstResponder(true);
        button.setFrame(frame);
        button.setBordered(false);
        button.setFont(Some(&semibold(15.)));
        button.setContentTintColor(Some(&rgb(ink)));
        pill(&button, background);
        button
    }
}
