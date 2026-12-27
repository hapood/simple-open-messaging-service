//! GTK launch surface. All calls run on the GTK UI thread; no startup policy lives here.
use gtk::prelude::*;
use super::Stage;

const SURFACE: &str = "soms-launch-surface";

pub(crate) fn install(window: &tauri::Window, dark: bool) -> tauri::Result<()> {
    let native = window.gtk_window()?;
    let content = window.default_vbox()?;
    native.remove(&content);
    let overlay = gtk::Overlay::new();
    overlay.add(&content);
    let cover = gtk::EventBox::new();
    cover.set_widget_name(SURFACE);
    cover.set_hexpand(true);
    cover.set_vexpand(true);
    let layout = gtk::Box::new(gtk::Orientation::Vertical, 0);
    layout.set_halign(gtk::Align::Center);
    layout.set_valign(gtk::Align::Center);
    let logo = gtk::DrawingArea::new();
    logo.set_size_request(96, 96);
    logo.connect_draw(|_, context| {
        context.translate(48.0, 48.0);
        context.scale(96.0 / 108.0 * 1.14, 96.0 / 108.0 * 1.14);
        context.translate(-54.0, -54.0);
        context.new_path();
        context.move_to(54.0, 17.0);
        context.curve_to(76.0, 17.0, 93.0, 32.0, 93.0, 52.0);
        context.curve_to(93.0, 72.0, 76.0, 86.0, 55.0, 86.0);
        context.curve_to(48.0, 86.0, 41.0, 85.0, 35.0, 82.0);
        context.line_to(25.0, 87.0); context.line_to(28.0, 76.0);
        context.curve_to(20.0, 68.0, 15.0, 61.0, 15.0, 52.0);
        context.curve_to(15.0, 32.0, 32.0, 17.0, 54.0, 17.0);
        context.close_path();
        context.set_source_rgb(0.9725, 0.9569, 0.9255); context.fill_preserve().ok();
        context.set_source_rgb(0.7333, 0.6863, 0.6235); context.set_line_width(1.5); context.stroke().ok();
        context.new_path();
        context.move_to(35.0, 66.0); context.line_to(35.0, 38.0); context.line_to(55.0, 55.0); context.line_to(75.0, 38.0); context.line_to(75.0, 66.0);
        context.set_source_rgb(0.0980, 0.1294, 0.1647);
        context.set_line_width(8.0);
        context.set_line_cap(gtk::cairo::LineCap::Round);
        context.set_line_join(gtk::cairo::LineJoin::Round);
        context.stroke().ok();
        for x in [35.0, 75.0] {
            for y in [38.0, 66.0] {
                context.new_sub_path();
                context.arc(x, y, 6.5, 0.0, std::f64::consts::TAU);
                context.fill().ok();
            }
        }
        context.set_source_rgb(0.9412, 0.2941, 0.2275);
        context.new_sub_path();
        context.arc(55.0, 55.0, 7.0, 0.0, std::f64::consts::TAU);
        context.fill().ok();
        false.into()
    });
    layout.pack_start(&logo, false, false, 0);
    cover.add(&layout);
    overlay.add_overlay(&cover);
    native.add(&overlay);
    overlay.show_all();
    present(window, Stage::Preparing, dark, false)
}

pub(crate) fn present(window: &tauri::Window, _stage: Stage, dark: bool, ready: bool) -> tauri::Result<()> {
    let native = window.gtk_window()?;
    let Some(overlay) = native.child().and_then(|child| child.downcast::<gtk::Overlay>().ok()) else { return Ok(()) };
    let Some(cover) = overlay.children().into_iter().find(|child| child.widget_name() == SURFACE) else { return Ok(()) };
    if ready {
        overlay.remove(&cover);
        return Ok(());
    }
    let provider = gtk::CssProvider::new();
    let (background, foreground) = if dark { ("#11161b", "#f0f1f2") } else { ("#f3f3f1", "#19212a") };
    let css = format!("#{SURFACE} {{ background-color: {background}; color: {foreground}; }}");
    let _ = provider.load_from_data(css.as_bytes());
    cover.style_context().add_provider(&provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    Ok(())
}

pub(crate) fn raise(_window: &tauri::Window) -> tauri::Result<()> {
    // GtkOverlay keeps the launch surface above the runtime's content box.
    Ok(())
}
