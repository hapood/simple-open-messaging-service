use serde::Deserialize;
use soms_client_lib::composer_codec::{
    composer_canonical_to_display_text, derive_composer_quote_preview, parse_composer_segments,
    serialize_composer_segments, trim_composer_segments, voice_hold_threshold_ms, ComposerPolicy,
    ComposerSegment, MessagePreviewPresentation, COMPOSER_POLICY,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureFile {
    policy: ComposerPolicy,
    segment_round_trips: Vec<SegmentRoundTrip>,
    malformed_canonical_to_text: Vec<String>,
    previews: Vec<PreviewCase>,
    voice_decisions: Vec<VoiceDecisionCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SegmentRoundTrip {
    name: String,
    segments: Vec<ComposerSegment>,
    canonical: String,
    display: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewCase {
    name: String,
    content_type: String,
    content: String,
    expected: MessagePreviewPresentation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoiceDecisionCase {
    has_draft: bool,
    hold_threshold_ms: u64,
}

#[test]
fn matches_shared_composer_fixtures() {
    let raw = include_str!("../../shared/fixtures/composer-session.json");
    let fixtures: FixtureFile = serde_json::from_str(raw).expect("parse composer fixtures");

    assert_eq!(COMPOSER_POLICY, fixtures.policy);
    for item in &fixtures.voice_decisions {
        assert_eq!(
            voice_hold_threshold_ms(item.has_draft),
            item.hold_threshold_ms
        );
    }

    for case in &fixtures.segment_round_trips {
        assert_eq!(
            serialize_composer_segments(&case.segments),
            case.canonical,
            "serialize failed for {}",
            case.name
        );
        assert_eq!(
            parse_composer_segments(&case.canonical),
            case.segments,
            "parse failed for {}",
            case.name
        );
        assert_eq!(
            composer_canonical_to_display_text(&case.canonical),
            case.display,
            "display failed for {}",
            case.name
        );
    }

    for malformed in &fixtures.malformed_canonical_to_text {
        assert_eq!(
            parse_composer_segments(malformed),
            vec![ComposerSegment::Text {
                text: malformed.clone()
            }],
            "malformed should degrade to text: {malformed}"
        );
    }

    for case in &fixtures.previews {
        assert_eq!(
            derive_composer_quote_preview(&case.content_type, &case.content),
            case.expected,
            "preview failed for {}",
            case.name
        );
    }
}

#[test]
fn trims_surrounding_whitespace_preserving_boundary_mentions() {
    let input = vec![
        ComposerSegment::Text {
            text: "  \n ".into(),
        },
        ComposerSegment::Mention {
            id: "0/alice".into(),
            label: "Alice".into(),
        },
        ComposerSegment::Text {
            text: "  hi  ".into(),
        },
    ];
    assert_eq!(
        trim_composer_segments(&input),
        vec![
            ComposerSegment::Mention {
                id: "0/alice".into(),
                label: "Alice".into(),
            },
            ComposerSegment::Text {
                text: "  hi".into(),
            },
        ]
    );
    assert!(trim_composer_segments(&[ComposerSegment::Text {
        text: "  \t\n ".into()
    }])
    .is_empty());
}
