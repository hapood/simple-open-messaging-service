//! Letter-tile fallback avatar policy, shared by every notification surface
//! (Android call tiles today; desktop notifications can consume it the same way).
//!
//! Rust owns this decision: the palette and the key hash mirror the web client's
//! `avatar-view.ts` verbatim so a notification tile paints the same color the
//! in-app avatar paints for the same person. The color keys off the identity
//! coordinate (`["u",[0,namespace],"account"]`, the web `avatarColorKey` canonical
//! home form), never off a display name — renames must not repaint a tile.

/// Material 700 family (deep orange 900): every entry is at least 4.5:1 against
/// the white initial every tile draws. Kept in lockstep with the web PALETTE.
const PALETTE: [&str; 12] = [
    "#D32F2F", "#C2185B", "#7B1FA2", "#4527A0", "#303F9F", "#1565C0", "#00838F", "#00796B",
    "#2E7D32", "#BF360C", "#5D4037", "#455A64",
];

/// The web `colorHash`: the djb2 recurrence over UTF-16 code units (charCodeAt),
/// then the murmur3 fmix32 avalanche finish so structured keys spread evenly.
/// `Math.imul`/`|0` are 32-bit wrapping ops, mapped to `wrapping_*` here.
fn color_hash(key: &str) -> u32 {
    let mut hash: u32 = 0;
    for unit in key.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(u32::from(unit));
    }
    hash ^= hash >> 16;
    hash = hash.wrapping_mul(0x85eb_ca6b);
    hash ^= hash >> 13;
    hash = hash.wrapping_mul(0xc2b2_ae35);
    hash ^= hash >> 16;
    hash
}

/// The canonical home-form user color key — byte-identical to the web
/// `JSON.stringify(['u',[0,namespace],'account'])` (compact JSON, no spaces).
fn user_color_key(namespace_id: i64, account: &str) -> String {
    format!("[\"u\",[0,{namespace_id}],\"{account}\"]")
}

/// The letter-tile background color for a user at the given home coordinate.
pub(crate) fn user_tile_color(namespace_id: i64, account: &str) -> &'static str {
    PALETTE[(color_hash(&user_color_key(namespace_id, account)) % PALETTE.len() as u32) as usize]
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values were produced by the web implementation (avatar-view.ts):
    // colorHash over JSON.stringify(['u',[0,ns],'account']) then % 12.
    #[test]
    fn matches_the_web_palette_selection() {
        assert_eq!(user_tile_color(5, "bob"), "#303F9F");
        assert_eq!(user_tile_color(0, "alice"), "#4527A0");
        assert_eq!(user_tile_color(3, "carol.x"), "#4527A0");
        // Non-ASCII account: UTF-16 code units must match the web charCodeAt walk.
        assert_eq!(user_tile_color(0, "张伟"), "#303F9F");
    }

    #[test]
    fn color_key_is_the_compact_json_form() {
        assert_eq!(user_color_key(5, "bob"), "[\"u\",[0,5],\"bob\"]");
    }

    #[test]
    fn every_entry_covers_a_white_initial() {
        for color in PALETTE {
            let hex = &color[1..];
            let value = u32::from_str_radix(hex, 16).expect("palette hex");
            let channel = |shift: u32| {
                let raw = ((value >> shift) & 0xff) as f64 / 255.0;
                if raw <= 0.039_28 {
                    raw / 12.92
                } else {
                    ((raw + 0.055) / 1.055).powi(2)
                }
            };
            let luminance =
                0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
            let contrast = 1.05 / (luminance + 0.05);
            assert!(
                contrast >= 4.5,
                "{color} is only {contrast:.2}:1 against white"
            );
        }
    }
}
