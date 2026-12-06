//! One application's startup initialization, not its ongoing runtime lifetime.
//! Captured work stays bound to this instance; completion or closure cannot
//! authorize a callback to operate on a replacement initialization.

use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

use super::{Stage, ThemeMode, Update};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Presentation {
    pub stage: Stage,
    pub dark: bool,
    pub ready: bool,
}

struct State {
    presentation: Presentation,
    system_dark: bool,
    closed: bool,
}

pub(super) struct AppInitialization {
    state: Mutex<State>,
    lifetime: CancellationToken,
    pending: CancellationToken,
}

impl AppInitialization {
    pub fn new(system_dark: bool) -> Arc<Self> {
        let lifetime = CancellationToken::new();
        Arc::new(Self {
            state: Mutex::new(State {
                presentation: Presentation {
                    stage: Stage::Preparing,
                    dark: system_dark,
                    ready: false,
                },
                system_dark,
                closed: false,
            }),
            pending: lifetime.child_token(),
            lifetime,
        })
    }

    pub fn pending(&self) -> CancellationToken {
        self.pending.clone()
    }

    pub fn is_open(&self) -> bool {
        !self.state.lock().expect("launch initialization").closed
    }

    pub fn close(&self) {
        self.state.lock().expect("launch initialization").closed = true;
        self.lifetime.cancel();
    }

    /// Invoke on the host's UI lane, then render without holding this lock.
    /// Cancellation wakes pending work; this check also rejects already queued results.
    pub fn apply(&self, update: Update) -> Option<Presentation> {
        let mut state = self.state.lock().expect("launch initialization");
        if state.closed || state.presentation.ready {
            return None;
        }
        match update {
            Update::Theme { mode } => {
                state.presentation.dark = match mode {
                    ThemeMode::Dark => true,
                    ThemeMode::Light => false,
                    ThemeMode::System => state.system_dark,
                };
            }
            Update::Stage { stage } if state.presentation.stage != Stage::Failed => {
                state.presentation.stage = stage;
            }
            Update::Ready if state.presentation.stage != Stage::Failed => {
                state.presentation.ready = true;
                self.pending.cancel();
            }
            Update::Failed => {
                state.presentation.stage = Stage::Failed;
                self.pending.cancel();
            }
            _ => return None,
        }
        Some(state.presentation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_cancels_work_and_rejects_queued_results() {
        let initialization = AppInitialization::new(false);
        let pending = initialization.pending();
        initialization.close();
        assert!(pending.is_cancelled());
        assert!(initialization.apply(Update::Ready).is_none());
        assert!(initialization.apply(Update::Failed).is_none());
    }

    #[test]
    fn replacement_does_not_revive_old_owner() {
        let old = AppInitialization::new(false);
        old.close();
        let replacement = AppInitialization::new(true);
        assert!(old.apply(Update::Ready).is_none());
        assert!(!replacement.pending().is_cancelled());
        assert!(replacement.apply(Update::Ready).unwrap().ready);
    }

    #[test]
    fn failure_blocks_late_ready_and_slow_updates() {
        let initialization = AppInitialization::new(false);
        initialization.apply(Update::Failed).unwrap();
        assert!(initialization.pending().is_cancelled());
        assert!(initialization.apply(Update::Ready).is_none());
        assert!(initialization.apply(Update::Stage { stage: Stage::Slow }).is_none());
    }

    #[test]
    fn slow_status_never_implies_readiness() {
        let initialization = AppInitialization::new(false);
        let presentation = initialization.apply(Update::Stage { stage: Stage::Slow }).unwrap();
        assert!(!presentation.ready);
        assert!(!initialization.pending().is_cancelled());
        assert!(initialization.apply(Update::Ready).unwrap().ready);
    }

    #[test]
    fn failed_surface_can_change_theme_without_resuming_work() {
        let initialization = AppInitialization::new(false);
        initialization.apply(Update::Failed).unwrap();
        let dark = initialization.apply(Update::Theme { mode: ThemeMode::Dark }).unwrap();
        assert!(dark.dark);
        assert_eq!(dark.stage, Stage::Failed);
        assert!(!dark.ready);
        let system = initialization.apply(Update::Theme { mode: ThemeMode::System }).unwrap();
        assert!(!system.dark);
        assert!(initialization.pending().is_cancelled());
    }

    #[test]
    fn ready_is_terminal() {
        let initialization = AppInitialization::new(false);
        assert!(initialization.apply(Update::Ready).unwrap().ready);
        assert!(initialization.pending().is_cancelled());
        assert!(initialization.apply(Update::Ready).is_none());
        assert!(initialization.apply(Update::Failed).is_none());
    }
}
