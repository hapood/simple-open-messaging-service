//! Bind launch initialization to a WebView's resource table, not its reusable label.

use std::sync::Arc;
use tauri::{Manager, Resource, ResourceTable};

use super::initialization::AppInitialization;

struct LaunchBinding(Arc<AppInitialization>);

impl Resource for LaunchBinding {
    fn close(self: Arc<Self>) {
        self.0.close();
    }
}

impl Drop for LaunchBinding {
    fn drop(&mut self) {
        self.0.close();
    }
}

fn find(table: &ResourceTable) -> Option<Arc<AppInitialization>> {
    table.names().find_map(|(id, _)| {
        table.get::<LaunchBinding>(id).ok().map(|binding| binding.0.clone())
    })
}

/// Install before accepting launch reports. Never replace a binding in place:
/// an old WebView must retain its ended initialization rather than adopt a new launch.
pub(super) fn install(webview: &tauri::Webview, initialization: Arc<AppInitialization>) -> Result<(), String> {
    let mut table = webview.resources_table();
    if find(&table).is_some() {
        return Err("WebView already has a launch initialization".into());
    }
    table.add(LaunchBinding(initialization));
    Ok(())
}

pub(super) fn capture(webview: &tauri::Webview) -> Result<Arc<AppInitialization>, String> {
    find(&webview.resources_table()).ok_or_else(|| "WebView has no launch initialization".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::Update;

    #[test]
    fn separate_webview_tables_never_share_initialization() {
        let mut old_table = ResourceTable::default();
        let old = AppInitialization::new(false);
        let old_resource = old_table.add(LaunchBinding(old.clone()));
        let captured = find(&old_table).unwrap();
        let mut new_table = ResourceTable::default();
        let new = AppInitialization::new(false);
        new_table.add(LaunchBinding(new.clone()));
        old_table.close(old_resource).unwrap();
        assert!(captured.apply(Update::Ready).is_none());
        assert!(!new.pending().is_cancelled());
        assert!(Arc::ptr_eq(&find(&new_table).unwrap(), &new));
    }

    #[test]
    fn dropping_a_webview_table_ends_captured_work() {
        let mut table = ResourceTable::default();
        let initialization = AppInitialization::new(false);
        table.add(LaunchBinding(initialization.clone()));
        let captured = find(&table).unwrap();
        drop(table);
        assert!(captured.pending().is_cancelled());
        assert!(captured.apply(Update::Ready).is_none());
    }
}
