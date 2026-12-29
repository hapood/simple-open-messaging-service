use soms_client_lib::composer_codec::ComposerSegment;
use soms_client_lib::composer_session::{
    detect_first_composer_url, runtime, ComposerBounds, ComposerNativePresentationOptions,
    ComposerSessionEvent, ComposerSnapshot, NativePresenterSink,
};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct RecordingPresenter {
    attached: Mutex<Vec<ComposerSnapshot>>,
    events: Mutex<Vec<ComposerSessionEvent>>,
    bounds: Mutex<Vec<(String, ComposerBounds)>>,
    hidden: Mutex<Vec<String>>,
    live_segments: Mutex<Option<Vec<ComposerSegment>>>,
}

impl NativePresenterSink for RecordingPresenter {
    fn on_attach(
        &self,
        snapshot: &ComposerSnapshot,
        _presentation: Option<&ComposerNativePresentationOptions>,
    ) {
        self.attached.lock().unwrap().push(snapshot.clone());
    }

    fn on_session_event(&self, event: &ComposerSessionEvent) {
        self.events.lock().unwrap().push(event.clone());
    }

    fn on_presentation_patch(&self, _context_id: &str, _patch: &serde_json::Value) {}

    fn on_bounds(&self, context_id: &str, bounds: &ComposerBounds) {
        self.bounds
            .lock()
            .unwrap()
            .push((context_id.to_owned(), *bounds));
    }

    fn on_hide(&self, context_id: &str) {
        self.hidden.lock().unwrap().push(context_id.to_owned());
    }

    fn read_live_segments(&self, _context_id: &str) -> Option<Vec<ComposerSegment>> {
        self.live_segments.lock().unwrap().clone()
    }
}

#[test]
fn detects_first_http_url_across_text_segments_ignoring_mentions() {
    let segments = vec![
        ComposerSegment::Mention {
            id: "0/http://not-a-text-segment".into(),
            label: "https://ignored.example".into(),
        },
        ComposerSegment::Text {
            text: "prefix https://soms.example/docs?x=1 trailing".into(),
        },
    ];
    assert_eq!(
        detect_first_composer_url(&segments),
        Some("https://soms.example/docs?x=1".into())
    );
    assert_eq!(
        detect_first_composer_url(&[ComposerSegment::Text {
            text: "no link here".into()
        }]),
        None
    );
}

#[tokio::test]
async fn presenter_sink_receives_hide_and_ignores_unattached_context_commands() {
    let sink = Arc::new(RecordingPresenter::default());
    let session = runtime();
    session.set_presenter(Some(sink.clone()));

    // Commands targeting an inactive contextId are safely ignored.
    session.set_bounds(
        "unattached-ctx",
        &ComposerBounds {
            left: 0.0,
            top: 0.0,
            width: 300.0,
            height: 60.0,
        },
    );
    assert!(sink.bounds.lock().unwrap().is_empty());

    session.hide_surface("ctx-hide");
    assert_eq!(*sink.hidden.lock().unwrap(), vec!["ctx-hide".to_owned()]);

    let outcome = session
        .send(
            None,
            "unattached-ctx",
            vec![ComposerSegment::Text { text: "hi".into() }],
        )
        .await
        .unwrap();
    assert_eq!(outcome, "empty");

    let detached = session.detach(None, "unattached-ctx", None).await.unwrap();
    assert!(!detached);

    session.set_presenter(None);
}
