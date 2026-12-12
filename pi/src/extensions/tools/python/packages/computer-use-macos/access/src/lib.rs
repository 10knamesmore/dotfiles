mod apps;
mod ax;
mod windows;

pub use apps::started;
use pyo3::prelude::*;

/// Install the native desktop primitives without connecting to the desktop.
pub fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(apps::apps, m)?)?;
    m.add_function(wrap_pyfunction!(apps::started, m)?)?;
    m.add_function(wrap_pyfunction!(apps::frontmost, m)?)?;
    m.add_function(wrap_pyfunction!(apps::launch, m)?)?;
    m.add_function(wrap_pyfunction!(apps::activate, m)?)?;
    m.add_function(wrap_pyfunction!(windows::windows, m)?)?;
    m.add_class::<ax::AxElement>()?;
    m.add_class::<ax::AxObserver>()?;
    m.add_function(wrap_pyfunction!(ax::ax_app, m)?)?;
    m.add_function(wrap_pyfunction!(ax::ax_window, m)?)?;
    m.add_function(wrap_pyfunction!(ax::ax_at, m)?)?;
    Ok(())
}
